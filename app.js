/**
 * ACT Global — Freight Reminder Controller
 * PIN isolation + persistent login + instant-load cache.
 *
 * Load strategy (stale-while-revalidate):
 *  1. Paint the saved snapshot immediately — no network wait.
 *  2. Revalidate in the background. The server answers { notModified: true }
 *     when nothing changed, so there is no re-download and no re-render.
 *  3. Dev "All" already contains every sheet, so switching sheets is a
 *     client-side filter on sourceSheet — zero network, zero waiting.
 *
 * Business logic (BL merge, totals, PPh, CAF, views) is untouched.
 */
const AppState = {
  rawRecords: [], // every BL group this PIN may see (dev: all sheets)
  sheetIndex: new Map(), // sourceSheet -> BL groups (built once per data load)
  dataVersion: 0, // bumps whenever rawRecords is replaced
  version: null, // server digest of the data we are holding
  viewMode: "bl",
  statusFilter: "all",
  activePairs: {}, // { send: "pending", pph: "pph", warning: null }
  searchQuery: "",
  pin: null,
  access: null, // { isDev, sheetTab, canManualSend, availableSheets, ... }
  selectedSheet: "All",
  fullSheetList: null, // dev dropdown list
  lastSync: 0, // last time the server confirmed our data (ms)
  syncState: "idle", // idle | loading | ok | error
};

const DOM = {};
const PIN_STORAGE_KEY = "act_reminder_pin";
const CACHE_KEY = "act_reminder_cache_v2"; // ONE snapshot (no per-sheet copies)
const SYNC_KEY = "act_reminder_synced_at"; // tiny key: last server confirmation
const PREFS_KEY = "act_reminder_prefs_v1"; // view / filter / sheet
const LEGACY_CACHE_PREFIX = "act_reminder_data_";
const CACHE_SCHEMA = 2;

// Overridable from config.js -> cache: { freshMs, revalidateOnFocusMs, maxAgeMs }
const CACHE_DEFAULTS = {
  freshMs: 30000, // newer than this on load -> skip the network entirely
  revalidateOnFocusMs: 60000, // refresh when the tab/app comes back to front
  maxAgeMs: 7 * 24 * 60 * 60 * 1000, // discard snapshots older than this
};

const FIRST_CHUNK = 24; // cards painted synchronously
const NEXT_CHUNK = 40; // cards appended per idle slice

let sessionId = 0; // bumps on logout / invalid PIN; discards late responses
let inflight = null; // { session, promise } — one request at a time
let persistTimer = null;
let searchTimer = null;
let renderToken = 0; // cancels an older chunked paint
let lastSignature = ""; // skip renders that would produce identical output

document.addEventListener("DOMContentLoaded", initApp);

async function initApp() {
  const cfg = window.ACT_REMINDER_CONFIG;
  cacheDom();

  if (!cfg || !cfg.webAppUrl) {
    renderStateMessage(
      "Missing Configuration",
      "Make sure <code>config.js</code> is loaded properly and contains your Web App URL.",
      "warning",
    );
    return;
  }

  purgeLegacyCache();
  applyPrefs(cfg);

  if (DOM.appTitle && cfg.appName) DOM.appTitle.textContent = cfg.appName;

  // Static UI only depends on config + prefs: draw it right away,
  // and bind events BEFORE any await so filters work while data refreshes.
  populateViewSelector(cfg);
  renderFilterPills(cfg);
  applyNoPrintStyles();
  bindEvents();

  const storedPin = store.get(PIN_STORAGE_KEY);
  if (!storedPin) {
    showLogin();
    return;
  }
  AppState.pin = storedPin;

  const snap = readSnapshot(storedPin);
  if (snap) adoptSnapshot(snap);

  // Start the request first so network and first paint overlap
  const refreshing = !snap || !isFresh() ? loadData() : null;

  if (snap) {
    updateSheetUI();
    hideLogin();
    renderDashboard();
  }
  renderSyncStatus();

  if (refreshing) await refreshing;
  prefetchShareLib();
}

function cacheDom() {
  DOM.appTitle = document.getElementById("app-title");
  DOM.container = document.getElementById("dashboard-container");
  DOM.viewSelect = document.getElementById("view-mode-select");
  DOM.searchInput = document.getElementById("search-input");
  DOM.clearSearchBtn = document.getElementById("clear-search-btn");
  DOM.statusFilterBar = document.getElementById("status-filter-bar");
  DOM.recordCount = document.getElementById("record-count");
  DOM.kpiGross = document.getElementById("kpi-gross");
  DOM.kpiPph = document.getElementById("kpi-pph");
  DOM.kpiOutstanding = document.getElementById("kpi-outstanding");
  DOM.sheetLabel = document.getElementById("sheet-label");
  DOM.sheetSelect = document.getElementById("sheet-select");
  DOM.logoutBtn = document.getElementById("logout-btn");
  DOM.loginOverlay = document.getElementById("login-overlay");
  DOM.pinInput = document.getElementById("pin-input");
  DOM.pinSubmit = document.getElementById("pin-submit");
  DOM.pinError = document.getElementById("pin-error");
  DOM.syncStatus = document.getElementById("sync-status"); // optional
}

function showLogin() {
  if (DOM.loginOverlay) DOM.loginOverlay.hidden = false;
  if (DOM.pinInput) DOM.pinInput.focus();
}

function hideLogin() {
  if (DOM.loginOverlay) DOM.loginOverlay.hidden = true;
}

function isLoginVisible() {
  return !!DOM.loginOverlay && !DOM.loginOverlay.hidden;
}

/* ------------------------------ storage layer ------------------------------ */

// localStorage can throw (private mode, quota, disabled) — never let it break the app
const store = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

function cacheCfg() {
  return { ...CACHE_DEFAULTS, ...(window.ACT_REMINDER_CONFIG?.cache || {}) };
}

// Not a secret — only guarantees a snapshot is never shown to a different PIN
function pinTag(pin) {
  let h = 5381;
  for (const ch of String(pin)) h = ((h << 5) + h + ch.charCodeAt(0)) | 0;
  return String(h >>> 0);
}

function purgeLegacyCache() {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(LEGACY_CACHE_PREFIX))
      .forEach((k) => localStorage.removeItem(k));
  } catch {
    /* ignore */
  }
}

function readSnapshot(pin) {
  const raw = store.get(CACHE_KEY);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    if (
      !s ||
      s.schema !== CACHE_SCHEMA ||
      s.pinTag !== pinTag(pin) ||
      !Array.isArray(s.data)
    ) {
      return null;
    }
    const syncedAt = Number(store.get(SYNC_KEY)) || s.timestamp || 0;
    if (Date.now() - syncedAt > cacheCfg().maxAgeMs) return null;
    return s;
  } catch {
    return null;
  }
}

function adoptSnapshot(snap) {
  AppState.access = snap.access || null;
  AppState.fullSheetList = snap.fullSheetList || null;
  AppState.version = snap.version || null;
  AppState.lastSync = Number(store.get(SYNC_KEY)) || snap.timestamp || 0;
  setRecords(snap.data);
  normalizeSelectedSheet();
}

// Serialising a big payload blocks the main thread, so do it off the hot path
// and only when the data actually changed.
function persistSnapshot() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    if (!AppState.pin) return; // logged out meanwhile
    const json = JSON.stringify({
      schema: CACHE_SCHEMA,
      pinTag: pinTag(AppState.pin),
      timestamp: AppState.lastSync || Date.now(),
      version: AppState.version,
      access: AppState.access,
      fullSheetList: AppState.fullSheetList,
      data: AppState.rawRecords,
    });
    if (!store.set(CACHE_KEY, json)) {
      // Quota exceeded: drop the stale copy and keep running from memory
      store.remove(CACHE_KEY);
    }
  }, 100);
}

function markSynced() {
  AppState.lastSync = Date.now();
  store.set(SYNC_KEY, String(AppState.lastSync));
}

function isFresh() {
  return Date.now() - AppState.lastSync < cacheCfg().freshMs;
}

function refreshIfStale(maxAgeMs = cacheCfg().freshMs) {
  if (!AppState.pin || isLoginVisible()) return;
  if (Date.now() - AppState.lastSync < maxAgeMs) return;
  loadData();
}

function loadPrefs() {
  try {
    return JSON.parse(store.get(PREFS_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function savePrefs() {
  store.set(
    PREFS_KEY,
    JSON.stringify({
      viewMode: AppState.viewMode,
      statusFilter: AppState.statusFilter,
      activePairs: AppState.activePairs,
      sheet: AppState.selectedSheet,
    }),
  );
}

function applyPrefs(cfg) {
  const prefs = loadPrefs();
  const modes = (cfg.ui?.viewModes || []).map((m) => m.id);
  const filters = (cfg.ui?.statusFilters || []).map((f) => f.id);

  AppState.viewMode = modes.includes(prefs.viewMode)
    ? prefs.viewMode
    : cfg.ui?.defaultViewMode || "bl";
  AppState.statusFilter = filters.includes(prefs.statusFilter)
    ? prefs.statusFilter
    : cfg.ui?.defaultStatusFilter || "all";
  AppState.activePairs =
    prefs.activePairs && typeof prefs.activePairs === "object"
      ? prefs.activePairs
      : {};
  AppState.selectedSheet =
    typeof prefs.sheet === "string" && prefs.sheet ? prefs.sheet : "All";
}

/* ------------------------------ data layer ------------------------------ */

function setRecords(records) {
  AppState.rawRecords = records;
  const index = new Map();
  records.forEach((g) => {
    const key = g.sourceSheet || "";
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(g);
  });
  AppState.sheetIndex = index;
  AppState.dataVersion += 1;
}

function normalizeSelectedSheet() {
  if (!AppState.access?.isDev) {
    AppState.selectedSheet = "All";
    return;
  }
  const list = AppState.fullSheetList ||
    AppState.access.availableSheets || ["All"];
  if (!list.includes(AppState.selectedSheet)) AppState.selectedSheet = "All";
}

// Records for the current sheet selection — pure in-memory, no fetch
function getBaseRecords() {
  const { access, selectedSheet, rawRecords, sheetIndex } = AppState;
  if (access?.isDev && selectedSheet && selectedSheet !== "All") {
    return sheetIndex.get(selectedSheet) || [];
  }
  return rawRecords;
}

function loadData() {
  if (!AppState.pin) {
    showLogin();
    return Promise.resolve();
  }
  if (inflight && inflight.session === sessionId) return inflight.promise;

  const session = sessionId;
  const promise = fetchAndApply(session).finally(() => {
    if (inflight && inflight.promise === promise) inflight = null;
  });
  inflight = { session, promise };
  return promise;
}

async function fetchAndApply(session) {
  const cfg = window.ACT_REMINDER_CONFIG;
  const pin = AppState.pin;
  setSync("loading");

  try {
    const url = new URL(cfg.webAppUrl);
    url.searchParams.set("pin", pin);
    // Cheap revalidation: server replies { notModified: true } if unchanged.
    // Always the full scope (dev: all sheets) so one snapshot serves every filter.
    if (AppState.version && AppState.rawRecords.length) {
      url.searchParams.set("v", AppState.version);
    }

    const response = await fetch(url.toString(), { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    if (json.error) throw new Error(json.error);
    if (session !== sessionId) return; // logged out while waiting

    store.set(PIN_STORAGE_KEY, pin);
    markSynced();
    hideLogin();

    if (json.notModified) {
      setSync("ok");
      return;
    }

    const changed = !json.version || json.version !== AppState.version;

    AppState.access = json.access || null;
    AppState.fullSheetList =
      AppState.access?.isDev && Array.isArray(AppState.access.availableSheets)
        ? AppState.access.availableSheets
        : null;
    if (changed) setRecords(Array.isArray(json.data) ? json.data : []);
    AppState.version = json.version || null;

    normalizeSelectedSheet();
    updateSheetUI();
    setSync("ok");

    if (changed) {
      persistSnapshot();
      renderDashboard();
    }
  } catch (err) {
    console.error(err);
    if (session !== sessionId) return;

    if (err.message === "Invalid PIN") {
      resetSession();
      if (DOM.pinError) DOM.pinError.textContent = "Invalid PIN";
      showLogin();
      return;
    }

    setSync("error");
    if (isLoginVisible()) {
      if (DOM.pinError) {
        DOM.pinError.textContent = `Connection failed: ${err.message}`;
      }
    } else if (!AppState.rawRecords.length) {
      // Nothing cached to show — only then surface the error card
      renderStateMessage("Connection Failed", escapeHtml(err.message), "error");
    }
  }
}

function resetSession() {
  sessionId += 1;
  inflight = null;
  clearTimeout(persistTimer);
  store.remove(PIN_STORAGE_KEY);
  store.remove(CACHE_KEY);
  store.remove(SYNC_KEY);
  purgeLegacyCache();

  AppState.pin = null;
  AppState.access = null;
  AppState.fullSheetList = null;
  AppState.version = null;
  AppState.lastSync = 0;
  AppState.syncState = "idle";
  setRecords([]);

  lastSignature = "";
  renderToken += 1;
  if (DOM.container) DOM.container.innerHTML = "";
  resetKpis();
  renderSyncStatus();
}

function resetKpis() {
  if (DOM.recordCount) DOM.recordCount.textContent = "Loading...";
  if (DOM.kpiGross) DOM.kpiGross.textContent = "-";
  if (DOM.kpiPph) DOM.kpiPph.textContent = "-";
  if (DOM.kpiOutstanding) DOM.kpiOutstanding.textContent = "-";
}

/* ------------------------------ sync status ------------------------------ */

function setSync(state) {
  AppState.syncState = state;
  renderSyncStatus();
}

function timeAgo(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

function renderSyncStatus() {
  if (!DOM.syncStatus) return;
  const { syncState, lastSync } = AppState;

  let text = "";
  if (syncState === "loading") {
    text = lastSync ? "Updating…" : "Loading…";
  } else if (lastSync && syncState === "error") {
    text = `Offline · showing data from ${timeAgo(lastSync)} · tap to retry`;
  } else if (lastSync) {
    text = `Updated ${timeAgo(lastSync)} · tap to refresh`;
  }

  DOM.syncStatus.dataset.state = syncState;
  DOM.syncStatus.textContent = text;
  DOM.syncStatus.hidden = !text;
}

function updateSheetUI() {
  const access = AppState.access;
  if (!access) return;

  if (access.isDev && DOM.sheetSelect) {
    DOM.sheetSelect.hidden = false;
    // Always use the cached full list so other sheets stay visible
    const sheets = AppState.fullSheetList || access.availableSheets || ["All"];
    DOM.sheetSelect.innerHTML = sheets
      .map(
        (s) =>
          `<option value="${escapeHtml(s)}" ${s === AppState.selectedSheet ? "selected" : ""}>${escapeHtml(s)}</option>`,
      )
      .join("");
    if (DOM.sheetLabel) DOM.sheetLabel.hidden = true;
  } else {
    if (DOM.sheetSelect) DOM.sheetSelect.hidden = true;
    if (DOM.sheetLabel) {
      DOM.sheetLabel.hidden = false;
      DOM.sheetLabel.textContent = access.sheetTab || "";
    }
  }
}

function populateViewSelector(cfg) {
  const modes = cfg.ui?.viewModes;
  if (!DOM.viewSelect || !Array.isArray(modes)) return;

  DOM.viewSelect.innerHTML = modes
    .map(
      (m) =>
        `<option value="${escapeHtml(m.id)}" ${m.id === AppState.viewMode ? "selected" : ""}>${escapeHtml(m.label)}</option>`,
    )
    .join("");
}

function renderFilterPills(cfg) {
  const allBtn = (cfg.ui?.statusFilters || []).find((f) => f.id === "all");
  const pairs = cfg.ui?.statusFilterPairs || [];
  if (!DOM.statusFilterBar) return;

  const allHtml = allBtn
    ? `<button type="button" class="filter-pill ${isAllActive() ? "is-active" : ""}" data-filter="all">${escapeHtml(allBtn.label)}</button>`
    : "";

  const pairsHtml = pairs
    .map((pair) => {
      const opts = (pair.options || [])
        .map((opt) => {
          const active = AppState.activePairs[pair.id] === opt.id;
          return `<button type="button" class="filter-pill ${active ? "is-active" : ""}" data-pair="${escapeHtml(pair.id)}" data-value="${escapeHtml(opt.id)}">${escapeHtml(opt.label)}</button>`;
        })
        .join("");
      return `<span class="filter-pair">${opts}</span>`;
    })
    .join("");

  DOM.statusFilterBar.innerHTML = allHtml + pairsHtml;
}

function isAllActive() {
  return Object.values(AppState.activePairs).every((v) => !v);
}

function bindEvents() {
  DOM.viewSelect?.addEventListener("change", (e) => {
    AppState.viewMode = e.target.value;
    savePrefs();
    renderDashboard();
  });

  // Debounced: no need to rebuild the list on every keystroke
  DOM.searchInput?.addEventListener("input", (e) => {
    AppState.searchQuery = e.target.value;
    if (DOM.clearSearchBtn) DOM.clearSearchBtn.hidden = !AppState.searchQuery;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderDashboard, 120);
  });

  DOM.clearSearchBtn?.addEventListener("click", () => {
    clearTimeout(searchTimer);
    DOM.searchInput.value = "";
    AppState.searchQuery = "";
    DOM.clearSearchBtn.hidden = true;
    DOM.searchInput.focus();
    renderDashboard();
  });

  DOM.statusFilterBar?.addEventListener("click", (e) => {
    const allBtn = e.target.closest("[data-filter='all']");
    const pairBtn = e.target.closest("[data-pair]");
    if (allBtn) {
      AppState.activePairs = {};
      AppState.statusFilter = "all";
    } else if (pairBtn) {
      const pair = pairBtn.dataset.pair;
      const value = pairBtn.dataset.value;
      // Toggle off if already active, otherwise set (mutually exclusive inside pair)
      AppState.activePairs[pair] =
        AppState.activePairs[pair] === value ? null : value;
      AppState.statusFilter = isAllActive() ? "all" : "custom";
    } else {
      return;
    }
    renderFilterPills(window.ACT_REMINDER_CONFIG);
    savePrefs();
    renderDashboard();
  });

  // Sheet switch = instant in-memory filter (dev "All" already holds every sheet)
  DOM.sheetSelect?.addEventListener("change", (e) => {
    AppState.selectedSheet = e.target.value;
    savePrefs();
    renderDashboard();
    refreshIfStale();
  });

  DOM.syncStatus?.addEventListener("click", () => loadData());

  // One delegated listener serves every card (cards are re-rendered often)
  DOM.container?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-share]");
    if (!btn) return;
    const card = btn.closest(".group-card");
    if (!card || btn.disabled) return;
    if (btn.dataset.share === "copy") copyCard(card, btn);
    else if (btn.dataset.share === "email") emailCard(card, btn);
    else if (btn.dataset.share === "telegram") telegramCard(card, btn, false);
    else if (btn.dataset.share === "send-owner") telegramCard(card, btn, true);
    else downloadCard(card, findFormat(btn.dataset.format), btn);
  });

  DOM.logoutBtn?.addEventListener("click", () => {
    resetSession();
    if (DOM.pinInput) DOM.pinInput.value = "";
    if (DOM.pinError) DOM.pinError.textContent = "";
    showLogin();
  });

  DOM.pinSubmit?.addEventListener("click", async () => {
    const pin = DOM.pinInput?.value.trim();
    if (!pin || DOM.pinSubmit.disabled) return;
    DOM.pinSubmit.disabled = true;
    AppState.pin = pin;
    if (DOM.pinError) DOM.pinError.textContent = "";
    try {
      await loadData();
    } finally {
      DOM.pinSubmit.disabled = false;
    }
  });

  DOM.pinInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") DOM.pinSubmit?.click();
  });

  // Keep data fresh without a manual reload
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    renderSyncStatus();
    refreshIfStale(cacheCfg().revalidateOnFocusMs);
  });
  window.addEventListener("online", () => refreshIfStale(0));
  setInterval(() => {
    if (!document.hidden) renderSyncStatus();
  }, 30000);
}

/* ------------------------------ formatting ------------------------------ */

function getLocale() {
  return window.ACT_REMINDER_CONFIG?.ui?.locale || "id-ID";
}

// One cached Intl.NumberFormat — far faster than toLocaleString() per number
let numberFormatter = null;
let numberFormatterLocale = null;
function formatNumber(num) {
  const locale = getLocale();
  if (!numberFormatter || numberFormatterLocale !== locale) {
    numberFormatter = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    numberFormatterLocale = locale;
  }
  return numberFormatter.format(Number(num) || 0);
}

function formatDate(val) {
  if (!val) return "-";
  const s = String(val);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  let d, year, month, day;
  if (m) {
    year = parseInt(m[1], 10);
    month = parseInt(m[2], 10);
    day = parseInt(m[3], 10);
    d = new Date(year, month - 1, day);
  } else {
    d = new Date(s);
    if (isNaN(d.getTime())) return s;
    year = d.getFullYear();
    month = d.getMonth() + 1;
    day = d.getDate();
  }

  const pattern = window.ACT_REMINDER_CONFIG?.ui?.dateFormat || "DD/MM/YYYY";
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const pad = (n) => String(n).padStart(2, "0");

  // ONE pass over the pattern. Chained .replace() calls re-scanned the text they had
  // just inserted, so the "M" in "Mar"/"May" and the "D" in "Dec" were turned into
  // numbers ("3ar", "5ay", "12ec").
  const tokens = {
    YYYY: () => String(year),
    YY: () => String(year).slice(-2),
    MMM: () => months[month - 1] || "",
    MM: () => pad(month),
    M: () => String(month),
    DD: () => pad(day),
    D: () => String(day),
  };
  return pattern.replace(/YYYY|YY|MMM|MM|M|DD|D/g, (t) => tokens[t]());
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/\u0026/g, "\u0026amp;")
    .replace(/\u003c/g, "\u0026lt;")
    .replace(/\u003e/g, "\u0026gt;")
    .replace(/\u0022/g, "\u0026quot;")
    .replace(/\u0027/g, "\u0026#039;");
}

/* ------------------------------ filtering ------------------------------ */

// Search text is built once per group, not on every keystroke
const HAYSTACKS = new WeakMap();
function haystackOf(group) {
  let h = HAYSTACKS.get(group);
  if (h === undefined) {
    const parts = [group.bl, group.cnee, group.jasper, group.sourceSheet];
    (group.items || []).forEach((i) => parts.push(i.invoiceNo, i.vesVoy));
    h = parts.join(" ").toLowerCase();
    HAYSTACKS.set(group, h);
  }
  return h;
}

function matchesSearch(group, query) {
  if (!query) return true;
  return haystackOf(group).includes(query);
}

function matchesStatusFilter(group, _statusFilter) {
  const pairs = AppState.activePairs || {};
  // AND across active pairs
  if (pairs.send === "pending" && group.sendRaw) return false;
  if (pairs.send === "sent" && !group.sendRaw) return false;
  if (pairs.pph === "pph" && !(group.pph23 > 0)) return false;
  if (pairs.pph === "no-pph" && group.pph23 > 0) return false;
  if (pairs.warning === "warnings" && !group.hasWarnings) return false;
  if (pairs.warning === "no-warning" && group.hasWarnings) return false;
  return true;
}

/* ------------------------------ view building ------------------------------ */

const uniq = (arr) => [...new Set(arr.filter(Boolean))];
const normKey = (v) =>
  String(v ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();

function sendStateOf(groups) {
  const sent = groups.filter((g) => g.sendRaw).length;
  if (sent === 0) return "pending";
  return sent === groups.length ? "sent" : "mixed";
}

function earliestDate(items) {
  const dates = items
    .map((i) => i.date)
    .filter(Boolean)
    .sort();
  return dates[0] || "";
}

function viewsByBL(groups) {
  return groups.map((g) => ({
    kind: "bl",
    badge: `BL: ${g.bl}`,
    title: g.cnee || "No Consignee",
    date: earliestDate(g.items || []),
    vessels: uniq((g.items || []).map((i) => i.vesVoy)),
    sendState: g.sendRaw ? "sent" : "pending",
    sendText: g.sendDate ? formatDate(g.sendDate) : g.sendRaw,
    caf: g.caf,
    jasper: g.jasper,
    warnings: g.warnings || [],
    hasWarnings: g.hasWarnings,
    totalGross: g.totalGross,
    pph23: g.pph23,
    finalOutstanding: g.finalOutstanding,
    sourceSheet: g.sourceSheet,
    sections: [{ items: g.items || [] }],
  }));
}

function viewsByCnee(groups) {
  const map = new Map();
  groups.forEach((g) => {
    const key = normKey(g.cnee) || "(NO CONSIGNEE)";
    if (!map.has(key))
      map.set(key, { name: g.cnee || "No Consignee", list: [] });
    map.get(key).list.push(g);
  });

  return [...map.values()].map(({ name, list }) => {
    const allItems = list.flatMap((g) => g.items || []);
    const warnings = uniq(
      list.flatMap((g) => (g.warnings || []).map((w) => `BL ${g.bl}: ${w}`)),
    );
    return {
      kind: "cnee",
      badge: `${list.length} BL`,
      title: name,
      date: earliestDate(allItems),
      vessels: uniq(allItems.map((i) => i.vesVoy)),
      sendState: sendStateOf(list),
      sendText: `${list.filter((g) => g.sendRaw).length}/${list.length} sent`,
      caf: list.find((g) => g.caf != null)?.caf ?? null,
      jasper: null,
      warnings,
      hasWarnings: warnings.length > 0,
      totalGross: list.reduce((s, g) => s + (g.totalGross || 0), 0),
      pph23: list.reduce((s, g) => s + (g.pph23 || 0), 0),
      finalOutstanding: list.reduce((s, g) => s + (g.finalOutstanding || 0), 0),
      sourceSheet: list[0]?.sourceSheet,
      sections: list.map((g) => ({
        label: `BL ${g.bl}`,
        pphText: g.pph23 > 0 ? `PPh -${formatNumber(g.pph23)}` : "",
        netText: `Net ${formatNumber(g.finalOutstanding)}`,
        sendState: g.sendRaw ? "sent" : "pending",
        sendText: g.sendDate ? formatDate(g.sendDate) : g.sendRaw || "",
        items: g.items || [],
      })),
    };
  });
}

function viewsByInvoice(groups) {
  const map = new Map();
  groups.forEach((g) => {
    (g.items || []).forEach((item) => {
      const key = normKey(item.invoiceNo) || "-";
      if (!map.has(key)) map.set(key, { no: item.invoiceNo || "-", rows: [] });
      map.get(key).rows.push({ item, group: g });
    });
  });

  return [...map.values()].map(({ no, rows }) => {
    const bls = uniq(rows.map((r) => r.group.bl));
    const cnees = uniq(rows.map((r) => r.group.cnee));
    const owners = [
      ...new Map(rows.map((r) => [r.group.bl, r.group])).values(),
    ];
    const warnings = uniq(
      owners.flatMap((g) => (g.warnings || []).map((w) => `BL ${g.bl}: ${w}`)),
    );
    return {
      kind: "invoice",
      badge: `INV: ${no}`,
      title: cnees.join(" / ") || "No Consignee",
      date: earliestDate(rows.map((r) => r.item)),
      vessels: uniq(rows.map((r) => r.item.vesVoy)),
      sendState: sendStateOf(owners),
      sendText: `BL ${bls.join(", ")}`,
      caf: null,
      jasper: null,
      warnings,
      hasWarnings: warnings.length > 0,
      totalGross: rows.reduce((s, r) => s + (r.item.amount || 0), 0),
      pph23: null,
      finalOutstanding: null,
      sourceSheet: rows[0]?.group.sourceSheet,
      sections: [{ items: rows.map((r) => r.item) }],
    };
  });
}

function buildViews(groups, mode) {
  if (mode === "cnee") return viewsByCnee(groups);
  if (mode === "invoice") return viewsByInvoice(groups);
  return viewsByBL(groups);
}

/* ------------------------------ rendering ------------------------------ */

function renderDashboard() {
  const cfg = window.ACT_REMINDER_CONFIG;
  const symbol = cfg.ui?.currencySymbol || "Rp ";
  const query = AppState.searchQuery.toLowerCase().trim();

  // Nothing visible would change (e.g. same pill clicked twice, or a
  // background refresh that brought identical data) -> don't touch the DOM.
  const signature = [
    AppState.dataVersion,
    AppState.access?.isDev ? AppState.selectedSheet : "-",
    AppState.viewMode,
    JSON.stringify(AppState.activePairs),
    query,
  ].join("|");
  if (signature === lastSignature) return;

  const token = ++renderToken;

  const filtered = getBaseRecords()
    .filter((g) => matchesSearch(g, query))
    .filter((g) => matchesStatusFilter(g, AppState.statusFilter));

  const views = buildViews(filtered, AppState.viewMode);
  updateKpiStrip(filtered, views.length, cfg);

  if (views.length === 0) {
    renderStateMessage(
      "No Matching Records",
      "Try clearing your search term or switching the status filter.",
    );
    lastSignature = signature;
    return;
  }

  lastSignature = signature;
  paintViews(views, symbol, token);
}

const scheduleIdle = (fn) =>
  window.requestIdleCallback
    ? window.requestIdleCallback(fn, { timeout: 120 })
    : setTimeout(fn, 16);

// First screenful is painted synchronously; the rest streams in during idle
// time, and is abandoned if the user changes filter before it finishes.
function paintViews(views, symbol, token) {
  const first = window.ACT_REMINDER_CONFIG?.render?.firstChunk ?? FIRST_CHUNK;
  const more = window.ACT_REMINDER_CONFIG?.render?.nextChunk ?? NEXT_CHUNK;

  DOM.container.innerHTML = views
    .slice(0, first)
    .map((v) => renderCard(v, symbol))
    .join("");

  let next = first;
  const step = () => {
    if (token !== renderToken || next >= views.length) return;
    const html = views
      .slice(next, next + more)
      .map((v) => renderCard(v, symbol))
      .join("");
    DOM.container.insertAdjacentHTML("beforeend", html);
    next += more;
    scheduleIdle(step);
  };
  if (next < views.length) scheduleIdle(step);
}

function updateKpiStrip(blGroups, viewCount, cfg) {
  const symbol = cfg.ui?.currencySymbol || "Rp ";
  const modeObj = (cfg.ui?.viewModes || []).find(
    (m) => m.id === AppState.viewMode,
  );
  const countLabel = modeObj?.countLabel || "Group(s)";

  const totals = blGroups.reduce(
    (acc, g) => {
      acc.gross += g.totalGross || 0;
      acc.pph += g.pph23 || 0;
      acc.net += g.finalOutstanding || 0;
      return acc;
    },
    { gross: 0, pph: 0, net: 0 },
  );

  if (DOM.recordCount)
    DOM.recordCount.textContent = `${viewCount} ${countLabel}`;
  if (DOM.kpiGross)
    DOM.kpiGross.textContent = `${symbol}${formatNumber(totals.gross)}`;
  if (DOM.kpiPph)
    DOM.kpiPph.textContent = `${symbol}${formatNumber(totals.pph)}`;
  if (DOM.kpiOutstanding)
    DOM.kpiOutstanding.textContent = `${symbol}${formatNumber(totals.net)}`;
}

function renderWarnings(warnings) {
  if (!warnings || warnings.length === 0) return "";
  return `
    <div class="warnings-box">
      ${warnings.map((w) => `<div class="warning-text">⚠ ${escapeHtml(w)}</div>`).join("")}
    </div>`;
}

function renderSendPill(v) {
  if (v.sendState === "sent") {
    return `<span class="status-pill status-pill--sent">✓ ${escapeHtml(v.sendText)}</span>`;
  }
  if (v.sendState === "mixed") {
    return `<span class="status-pill status-pill--mixed">◐ ${escapeHtml(v.sendText)}</span>`;
  }
  return `<span class="status-pill status-pill--pending">⏳ Pending</span>`;
}

function renderRows(items, symbol) {
  return items
    .map(
      (item) => `
      <tr>
        <td class="col-type"><span class="type-tag">${escapeHtml(item.type)}</span></td>
        <td class="col-inv">${escapeHtml(item.invoiceNo)}</td>
        <td class="col-curr">${escapeHtml(symbol)}</td>
        <td class="col-amt">${formatNumber(item.amount)}</td>
      </tr>`,
    )
    .join("");
}

function renderFinance(v, symbol) {
  const hasPph = v.pph23 != null && v.pph23 > 0;
  const sym = escapeHtml(symbol);

  if (v.kind === "invoice") {
    return `
      <div class="finance-box">
        <div class="finance-row">
          <span class="finance-row__label">Invoice Total</span>
          <span class="finance-row__amount"><span>${sym}</span><span>${formatNumber(v.totalGross)}</span></span>
        </div>
      </div>`;
  }

  return `
    <div class="finance-box">
      <div class="finance-row">
        <span class="finance-row__label">${hasPph ? "Gross Total" : "Outstanding"}</span>
        <span class="finance-row__amount"><span>${sym}</span><span>${formatNumber(v.totalGross)}</span></span>
      </div>
      ${
        hasPph
          ? `
        <div class="finance-row finance-row--pph">
          <span class="finance-row__label">PPh 23</span>
          <span class="finance-row__amount"><span>-${sym}</span><span>${formatNumber(v.pph23)}</span></span>
        </div>
        <div class="finance-row finance-row--net">
          <span class="finance-row__label">Outstanding</span>
          <span class="finance-row__amount"><span>${sym}</span><span>${formatNumber(v.finalOutstanding)}</span></span>
        </div>`
          : ""
      }
    </div>`;
}

function getColumnLabel(key) {
  const cols = window.ACT_REMINDER_CONFIG?.columns || {};
  const labels = window.ACT_REMINDER_CONFIG?.labels || {};
  return labels[key] || cols[key] || key.toUpperCase();
}

function renderBlSummary(s) {
  const send = renderSendPill(s);
  return `<div class="bl-summary">
      <span class="bl-summary__bl">${escapeHtml(s.label)}</span>
      ${s.pphText ? `<span class="bl-summary__pph">${escapeHtml(s.pphText)}</span>` : ""}
      <span class="bl-summary__net">${escapeHtml(s.netText)}</span>
      <span class="bl-summary__send">${send}</span>
    </div>`;
}

function renderCard(v, symbol) {
  const body = v.sections
    .map(
      (s) =>
        (s.label
          ? `<tr class="bl-subhead" style="background: #e0e7ff;"><td colspan="4">${renderBlSummary(s)}</td></tr>`
          : "") + renderRows(s.items, symbol),
    )
    .join("");

  const sheetTag = v.sourceSheet
    ? `<span class="meta-item sheet-tag">${escapeHtml(v.sourceSheet)}</span>`
    : "";

  return `
    <article class="group-card ${v.hasWarnings ? "group-card--warning" : ""}">
      <header class="group-card__header">
        <div class="group-card__identity">
          <div class="group-card__title-row">
            <span class="group-badge">${escapeHtml(v.badge)}</span>
            <h2 class="group-card__title">${escapeHtml(v.title)}</h2>
          </div>

          <div class="group-card__meta">
            <span class="meta-item">📅 <strong>${escapeHtml(formatDate(v.date))}</strong></span>
            <span class="meta-item">🚢 ${escapeHtml(v.vessels.join(", ") || "-")}</span>
            ${renderSendPill(v)}
            ${v.caf != null ? `<span class="meta-item">${escapeHtml(getColumnLabel("caf"))}: ${escapeHtml(v.caf)}</span>` : ""}
            ${v.jasper ? `<span class="meta-item">📦 ${escapeHtml(v.jasper)}</span>` : ""}
            ${sheetTag}
          </div>
          ${renderWarnings(v.warnings)}
        </div>

        ${renderFinance(v, symbol)}
      </header>

      <div class="line-items-wrap">
        <table class="line-items-table"><tbody>${body}</tbody></table>
      </div>
      ${renderShareBar(v)}
    </article>`;
}

/* ------------------------------ share / copy as image ------------------------------ */

/* Fallbacks only — the real values live in config.js (share / noPrint)*/
const SHARE_DEFAULTS = {
  enabled: true,
  libUrl: "https://unpkg.com/@zumer/snapdom/dist/snapdom.js",
  prefetchLib: true,
  copyFormat: "png",
  downloadFormats: [
    { id: "png", label: "PNG", type: "png" },
    { id: "jpeg", label: "JPEG", type: "jpeg" },
    { id: "webp", label: "WebP", type: "webp" },
  ],
  scale: 2,
  dpr: 1,
  width: null,
  height: null,
  supersample: 2,
  maxPixels: 16000000,
  backgroundColor: "#ffffff",
  quality: 0.92,
  embedFonts: false,
  excludeMode: "remove",
  filename: "{badge}_{title}_{date}",
  toastMs: 2400,
  labels: {
    copy: "📋 Copy image",
    save: "Save as",
    downloadAs: "Download as",
    working: "Working…",
    copied: "Image copied — paste it into your email",
    downloaded: "Image saved",
    copyUnsupported: "Copy isn't supported here — image saved instead",
    copyFailed: "Copy was blocked — image saved instead",
    failed: "Couldn't create the image",
  },
};

let shareCfgCache = null;
let shareCfgSource = null;
function shareCfg() {
  const src = window.ACT_REMINDER_CONFIG?.share;
  if (shareCfgCache && shareCfgSource === src) return shareCfgCache;
  const c = src || {};
  shareCfgSource = src;
  shareCfgCache = {
    ...SHARE_DEFAULTS,
    ...c,
    labels: { ...SHARE_DEFAULTS.labels, ...(c.labels || {}) },
  };
  return shareCfgCache;
}

/* noPrint: one selector list drives BOTH the print stylesheet and the image capture */
function getNoPrintSelectors() {
  const list = window.ACT_REMINDER_CONFIG?.noPrint;
  return (Array.isArray(list) ? list : [])
    .map((s) => String(s).trim())
    .filter(Boolean)
    .filter((sel) => {
      try {
        document.querySelector(sel);
        return true;
      } catch {
        console.warn("[noPrint] invalid selector ignored:", sel);
        return false;
      }
    });
}

function applyNoPrintStyles() {
  const selectors = getNoPrintSelectors();
  let style = document.getElementById("no-print-style");
  if (!selectors.length) {
    if (style) style.remove();
    return;
  }
  if (!style) {
    style = document.createElement("style");
    style.id = "no-print-style";
    document.head.appendChild(style);
  }
  // One rule per selector so a single bad entry can't void the others
  style.textContent = `@media print {\n${selectors
    .map((s) => `${s} { display: none !important; }`)
    .join("\n")}\n}`;
}

/* snapDOM is loaded on demand (and prefetched when idle) so it never slows first paint */
let snapdomPromise = null;
function resolveSnapdom() {
  const g = window.snapdom;
  if (g && typeof g.toBlob === "function") return g;
  if (g && g.snapdom && typeof g.snapdom.toBlob === "function")
    return g.snapdom;
  return null;
}

function ensureSnapdom() {
  const ready = resolveSnapdom();
  if (ready) return Promise.resolve(ready);
  if (!snapdomPromise) {
    snapdomPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = shareCfg().libUrl;
      s.async = true;
      s.onload = () => {
        const api = resolveSnapdom();
        api ? resolve(api) : reject(new Error("snapDOM not available"));
      };
      s.onerror = () => reject(new Error("Could not load snapDOM"));
      document.head.appendChild(s);
    }).catch((err) => {
      snapdomPromise = null; // allow a retry on the next click
      throw err;
    });
  }
  return snapdomPromise;
}

function prefetchShareLib() {
  const sc = shareCfg();
  if (sc.enabled && sc.prefetchLib) {
    scheduleIdle(() => ensureSnapdom().catch(() => {}));
  }
}

function findFormat(id) {
  const list = shareCfg().downloadFormats || [];
  return (
    list.find((f) => f.id === id) ||
    list[0] || { id: "png", label: "PNG", type: "png" }
  );
}

const KNOWN_FORMATS = {
  png: { id: "png", label: "PNG", type: "png" },
  jpeg: { id: "jpeg", label: "JPEG", type: "jpeg" },
  webp: { id: "webp", label: "WebP", type: "webp" },
};

// Format for copy / email / Telegram. Deliberately independent of the Save buttons:
// hiding the PNG button used to silently turn "Copy" into a JPEG, which the
// clipboard rejects (and labelled JPEG bytes as PNG inside the .eml).
function resolveFormat(id) {
  const key = String(id || "png")
    .toLowerCase()
    .replace("jpg", "jpeg");
  return KNOWN_FORMATS[key] || KNOWN_FORMATS.png;
}

// Picks the capture scale automatically so the result is sharp at ANY target size:
//  - width/height set  -> capture at exactly (target / card size) x supersample,
//                         then shrink by that clean factor (default 2x = exact 2x2 average)
//  - neither set       -> use share.scale as a plain multiplier
// Always capped by share.maxPixels (iPhones fail above ~16.7M pixels).
function effectiveScale(card, sc) {
  const r = card.getBoundingClientRect();
  const dpr = sc.dpr || window.devicePixelRatio || 1;
  const tw = Number(sc.width) > 0 ? Number(sc.width) : 0;
  const th = Number(sc.height) > 0 ? Number(sc.height) : 0;

  // everything below is "output pixels per CSS pixel"
  let want;
  if (tw || th) {
    const need = Math.min(
      tw ? tw / Math.max(1, r.width) : Infinity,
      th ? th / Math.max(1, r.height) : Infinity,
    );
    want = need * Math.max(1, Number(sc.supersample) || 2);
  } else {
    want = sc.scale || 3;
  }

  if (sc.maxPixels) {
    const area = Math.max(1, r.width * r.height);
    want = Math.min(want, Math.sqrt(sc.maxPixels / area));
  }
  return Math.max(0.25, want / dpr);
}

function buildSnapOptions(sc, fmt, card) {
  // Always capture at high internal resolution.
  // Visual size is applied later by downscaleBlob so text stays sharp.
  const o = {
    type: fmt.type,
    quality: sc.quality,
    scale: effectiveScale(card, sc),
    backgroundColor: sc.backgroundColor,
    embedFonts: sc.embedFonts,
    exclude: getNoPrintSelectors(),
    excludeMode: sc.excludeMode,
  };
  if (sc.dpr) o.dpr = sc.dpr;
  // Do not pass width/height here — snapDOM ignores scale when they are set.
  return o;
}

async function decodeBlob(blob) {
  if (window.createImageBitmap) return createImageBitmap(blob);
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Downscale a high-res blob to the configured width and/or height (fit inside,
 * aspect ratio kept). Reduces in steps of at most 2x — one big jump aliases
 * badly in some browsers (notably Safari), which would undo the sharpness.
 * Returns the original blob if no target is set or it is already smaller.
 */
async function downscaleBlob(blob, target, quality, type) {
  const tw = Number(target?.width) > 0 ? Number(target.width) : 0;
  const th = Number(target?.height) > 0 ? Number(target.height) : 0;
  if (!tw && !th) return blob;

  const src = await decodeBlob(blob);
  const sw = src.naturalWidth || src.width;
  const sh = src.naturalHeight || src.height;
  const ratio = Math.min(tw ? tw / sw : Infinity, th ? th / sh : Infinity);
  if (!(ratio < 1)) {
    src.close?.();
    return blob; // already smaller or equal
  }

  const outW = Math.max(1, Math.round(sw * ratio));
  const outH = Math.max(1, Math.round(sh * ratio));

  const draw = (from, w, h) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(from, 0, 0, w, h);
    return c;
  };

  let cur = src;
  let curW = sw;
  let curH = sh;
  while (curW / 2 > outW) {
    const next = draw(
      cur,
      Math.max(outW, Math.round(curW / 2)),
      Math.max(outH, Math.round(curH / 2)),
    );
    if (cur === src) src.close?.();
    else cur.width = cur.height = 0; // free the intermediate canvas
    cur = next;
    curW = next.width;
    curH = next.height;
  }
  const canvas = draw(cur, outW, outH);
  if (cur === src) src.close?.();
  else cur.width = cur.height = 0;

  const mime =
    type === "jpeg" || type === "jpg" ? "image/jpeg" : `image/${type}`;
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b || blob), mime, quality);
  });
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

async function captureCard(card, fmt) {
  const sc = shareCfg();
  const snap = await ensureSnapdom();
  card.classList.add("is-capturing");
  try {
    await nextFrame();
    await nextFrame();
    const highRes = await snap.toBlob(card, buildSnapOptions(sc, fmt, card));
    if (!highRes) throw new Error("Empty image");
    // Downscale to the configured width / height (keeps text sharp)
    return await downscaleBlob(
      highRes,
      { width: sc.width, height: sc.height },
      sc.quality,
      fmt.type,
    );
  } finally {
    card.classList.remove("is-capturing");
  }
}

const MIME_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

function fileNameFor(card, mime) {
  const bar = card.querySelector(".share-bar");
  const d = new Date();
  const tokens = {
    badge: bar?.dataset.badge || "",
    title: bar?.dataset.title || "",
    date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
  };
  const base = shareCfg().filename.replace(
    /\{(\w+)\}/g,
    (_, k) => tokens[k] ?? "",
  );
  const safe =
    base
      .replace(/[^\p{L}\p{N}\-_ ]+/gu, "")
      .trim()
      .replace(/\s+/g, "_")
      .slice(0, 80) || "freight-card";
  // Extension follows the REAL blob type (e.g. Safari turns WebP into PNG)
  return `${safe}.${MIME_EXT[mime] || "png"}`;
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

let toastTimer = null;
function toast(message, kind = "ok") {
  let el = document.getElementById("share-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "share-toast";
    el.className = "share-toast";
    el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, shareCfg().toastMs);
}

function setBusy(btn, busy) {
  if (!btn) return;
  if (busy) {
    btn.dataset.label = btn.textContent;
    btn.textContent = shareCfg().labels.working;
    btn.disabled = true;
  } else {
    if (btn.dataset.label) btn.textContent = btn.dataset.label;
    btn.disabled = false;
  }
}

async function downloadCard(card, fmt, btn, notice) {
  const L = shareCfg().labels;
  setBusy(btn, true);
  try {
    const blob = await captureCard(card, fmt);
    saveBlob(blob, fileNameFor(card, blob.type));
    toast(notice || L.downloaded);
  } catch (err) {
    console.error(err);
    toast(L.failed, "error");
  } finally {
    setBusy(btn, false);
  }
}

async function copyCard(card, btn) {
  const sc = shareCfg();
  const L = sc.labels;
  const fmt = resolveFormat(sc.copyFormat);
  const mime = `image/${fmt.type === "jpg" ? "jpeg" : fmt.type}`;

  if (
    !(navigator.clipboard && navigator.clipboard.write && window.ClipboardItem)
  ) {
    return downloadCard(card, fmt, btn, L.copyUnsupported);
  }

  setBusy(btn, true);
  // Started synchronously inside the click so Safari keeps the user gesture;
  // the clipboard accepts the still-pending blob.
  const blobPromise = captureCard(card, fmt);
  blobPromise.catch(() => {}); // handled below; avoids an unhandled-rejection log
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ [mime]: blobPromise }),
    ]);
    toast(L.copied);
  } catch (err) {
    console.error(err);
    try {
      const blob = await blobPromise;
      saveBlob(blob, fileNameFor(card, blob.type));
      toast(L.copyFailed);
    } catch (err2) {
      console.error(err2);
      toast(L.failed, "error");
    }
  } finally {
    setBusy(btn, false);
  }
}

/* ------------------------------ email (.eml) ------------------------------ */

const EMAIL_DEFAULTS = {
  enabled: true,
  subject: "{BL} is need attention - {CNEE}",
  body: "There is an outstanding freight for {CNEE}.\n\nPlease review the details in the image below.",
  to: "",
  cc: "",
  buttonLabel: "📧 Email",
  telegramEnabled: true,
  telegramLabel: "📨 Telegram",
  imageFormat: "png",
  telegramDelivery: "buttons", // "buttons" | "instant"
  telegramImage: { format: "jpeg", quality: 0.92 }, // image sent to Telegram (smaller = faster)
};

function emailCfg() {
  const src = window.ACT_REMINDER_CONFIG?.email || {};
  return { ...EMAIL_DEFAULTS, ...src };
}

function localDateStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function fillTokens(template, card) {
  const d = card.querySelector(".share-bar")?.dataset || {};
  const tokens = {
    BL: (d.bl || "").replace(/^BL:\s*/i, ""),
    CNEE: d.cnee || d.title || "",
    outstanding: d.outstanding || "",
    total: d.total || "",
    date: localDateStamp(), // local date (toISOString shifted it back a day before 07:00 in WIB)
    sheet: d.sheet || "",
  };
  return String(template || "").replace(
    /\{(\w+)\}/g,
    (_, k) => tokens[k] ?? "",
  );
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

// UTF-8 safe base64 (no deprecated unescape, no call-stack limits on big strings)
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// Headers must be ASCII (RFC 2047) and must never contain line breaks
function encodeHeader(value) {
  const clean = String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  return /[^\x20-\x7e]/.test(clean)
    ? `=?UTF-8?B?${utf8ToBase64(clean)}?=`
    : clean;
}

function buildEml({ to, cc, subject, body, imageBase64, mime = "image/png" }) {
  const boundary = "----=_Part_" + Date.now();
  const ext = MIME_EXT[mime] || "png";
  const htmlBody = String(body ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
  const html = `<html><body><p>${htmlBody}</p><p><img src="cid:cardimage" alt="Outstanding"></p></body></html>`;

  const lines = [
    "MIME-Version: 1.0",
    "X-Unsent: 1", // opens as an editable draft in Outlook / Thunderbird
    `To: ${encodeHeader(to)}`,
    cc ? `Cc: ${encodeHeader(cc)}` : null,
    `Subject: ${encodeHeader(subject)}`,
    `Content-Type: multipart/related; type="text/html"; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    html,
    "",
    `--${boundary}`,
    `Content-Type: ${mime}`,
    "Content-Transfer-Encoding: base64",
    "Content-ID: <cardimage>",
    `Content-Disposition: inline; filename="outstanding.${ext}"`,
    "",
    imageBase64.replace(/(.{76})/g, "$1\r\n"),
    "",
    `--${boundary}--`,
  ].filter((l) => l !== null);

  return lines.join("\r\n");
}

// Re-encode an image blob (e.g. PNG -> JPEG) without capturing the card a second time.
// Telegram recompresses photos anyway, and a JPEG is ~4x smaller than the PNG:
// much faster to upload, store and send again on every button press.
async function reencodeBlob(blob, mime, quality) {
  if (!blob || blob.type === mime) return blob;
  const src = await decodeBlob(blob);
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (mime === "image/jpeg") {
    // JPEG has no transparency: paint the background first
    ctx.fillStyle = shareCfg().backgroundColor || "#ffffff";
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(src, 0, 0);
  src.close?.();
  const out = await new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), mime, quality),
  );
  return out && out.type === mime ? out : blob; // unsupported -> keep the original
}

// Shared by "Email" and the Telegram buttons: capture card -> build .eml
async function buildCardEml(card, ec) {
  const blob = await captureCard(card, resolveFormat(ec.imageFormat));
  const imageBase64 = await blobToBase64(blob);
  const subject = fillTokens(ec.subject, card);
  const body = fillTokens(ec.body, card);
  const text = buildEml({
    to: ec.to,
    cc: ec.cc,
    subject,
    body,
    imageBase64,
    mime: blob.type || "image/png",
  });
  const filename = fileNameFor(card, "image/png").replace(/\.\w+$/, ".eml");
  return { text, filename, subject, body, imageBase64, blob };
}

// POST to the Apps Script web app with a timeout and readable errors
async function postJson(url, payload, timeoutMs = 60000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" }, // avoids a CORS preflight
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(
        res.ok
          ? "Unexpected reply from the server (is the latest script version deployed?)"
          : `Server error (HTTP ${res.status})`,
      );
    }
    if (json.error) throw new Error(json.error);
    return json;
  } catch (err) {
    if (err.name === "AbortError")
      throw new Error("Timed out — please try again");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function emailCard(card, btn) {
  const ec = emailCfg();
  setBusy(btn, true);
  try {
    const m = await buildCardEml(card, ec);
    saveBlob(new Blob([m.text], { type: "message/rfc822" }), m.filename);
    toast("Email file downloaded — open it to send");
  } catch (err) {
    console.error(err);
    toast("Couldn't create the email file", "error");
  } finally {
    setBusy(btn, false);
  }
}

async function telegramCard(card, btn, toOwner) {
  const ec = emailCfg();
  setBusy(btn, true);
  try {
    const m = await buildCardEml(card, ec);

    // The .eml keeps the crisp image; the Telegram "Image" copy can be lighter
    const tg = ec.telegramImage || {};
    const tgMime = `image/${String(tg.format || "jpeg").replace("jpg", "jpeg")}`;
    const tgBlob = await reencodeBlob(m.blob, tgMime, tg.quality ?? 0.92);
    const tgBase64 =
      tgBlob === m.blob ? m.imageBase64 : await blobToBase64(tgBlob);

    const payload = {
      pin: AppState.pin,
      filename: m.filename,
      emlBase64: utf8ToBase64(m.text),
      caption: m.subject,
      bodyText: m.body,
      imageBase64: tgBase64,
      delivery: ec.telegramDelivery === "instant" ? "instant" : "buttons",
    };
    if (toOwner) {
      const sheet = card.querySelector(".share-bar")?.dataset.sheet || "";
      if (!sheet) throw new Error("No source sheet on this card");
      payload.targetSheet = sheet;
    }

    const json = await postJson(window.ACT_REMINDER_CONFIG.webAppUrl, payload);
    const warn = json.result && json.result.warning;
    if (warn) {
      toast(`Sent — but: ${warn}`, "error");
    } else {
      toast(toOwner ? "Sent to card owner" : "Sent to Telegram");
    }
  } catch (err) {
    console.error(err);
    toast(err.message || "Telegram send failed", "error");
  } finally {
    setBusy(btn, false);
  }
}
function renderShareBar(v) {
  const sc = shareCfg();
  const ec = emailCfg();
  if (!sc.enabled && !ec.enabled) return "";
  const L = sc.labels;
  const symbol = window.ACT_REMINDER_CONFIG?.ui?.currencySymbol || "Rp ";
  const money = (n) => (n == null ? "" : `${symbol}${formatNumber(n)}`);
  const saves = (sc.downloadFormats || [])
    .map(
      (f) =>
        `<button type="button" class="share-btn" data-share="download" data-format="${escapeHtml(f.id)}" title="${escapeHtml(L.downloadAs)} ${escapeHtml(f.label)}">${escapeHtml(f.label)}</button>`,
    )
    .join("");
  const isDev = !!AppState.access?.isDev;
  const emailBtn = ec.enabled
    ? `<button type="button" class="share-btn share-btn--email" data-share="email" title="Download .eml">${escapeHtml(ec.buttonLabel || "📧 Email")}</button>`
    : "";
  const telegramBtn = ec.telegramEnabled
    ? `<button type="button" class="share-btn share-btn--telegram" data-share="telegram" title="Send .eml to my Telegram">${escapeHtml(ec.telegramLabel || "📨 Telegram")}</button>`
    : "";
  const sendBtn =
    isDev && ec.telegramEnabled
      ? `<button type="button" class="share-btn share-btn--send" data-share="send-owner" title="Send .eml to card owner">${escapeHtml(ec.sendOwnerLabel || "📤 Send")}</button>`
      : "";
  return `
      <div class="share-bar" data-badge="${escapeHtml(v.badge)}" data-title="${escapeHtml(v.title)}" data-bl="${escapeHtml(v.badge)}" data-cnee="${escapeHtml(v.title)}" data-sheet="${escapeHtml(v.sourceSheet || "")}" data-total="${escapeHtml(money(v.totalGross))}" data-outstanding="${escapeHtml(money(v.finalOutstanding))}">
        <button type="button" class="share-btn share-btn--primary" data-share="copy">${escapeHtml(L.copy)}</button>
        ${saves ? `<span class="share-bar__label">${escapeHtml(L.save)}</span>${saves}` : ""}
        ${emailBtn}
        ${telegramBtn}
        ${sendBtn}
      </div>`;
}

function renderStateMessage(title, messageHtml, variant = "default") {
  renderToken += 1; // cancel any chunked paint still in flight
  lastSignature = "";

  const variantClass =
    variant === "warning"
      ? "state-card--warning"
      : variant === "error"
        ? "state-card--error"
        : "";

  DOM.container.innerHTML = `
    <div class="state-card ${variantClass}">
      <h3>${escapeHtml(title)}</h3>
      <p>${messageHtml}</p>
    </div>`;
}
