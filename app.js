/**
 * ACT Global — Freight Reminder Controller
 * PIN isolation + persistent login + sheet filter (dev only).
 */
const AppState = {
  rawRecords: [],
  viewMode: "bl",
  statusFilter: "all",
  searchQuery: "",
  pin: null,
  access: null, // { isDev, sheetTab, canManualSend, availableSheets, ... }
  selectedSheet: "All",
  fullSheetList: null, // cached full list for dev dropdown
};

const DOM = {};
const PIN_STORAGE_KEY = "act_reminder_pin";
const DATA_CACHE_PREFIX = "act_reminder_data_";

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

  AppState.viewMode = cfg.ui?.defaultViewMode || "bl";
  AppState.statusFilter = cfg.ui?.defaultStatusFilter || "all";

  if (DOM.appTitle && cfg.appName) DOM.appTitle.textContent = cfg.appName;

  // Restore PIN from localStorage
  const storedPin = localStorage.getItem(PIN_STORAGE_KEY);
  if (storedPin) {
    AppState.pin = storedPin;
    // Show cached data for current sheet immediately if available
    const cached = loadCachedData(AppState.selectedSheet);
    if (cached) {
      AppState.access = cached.access;
      AppState.rawRecords = cached.data || [];
      AppState.fullSheetList = cached.fullSheetList || null;
      updateSheetUI();
      populateViewSelector(cfg);
      renderFilterPills(cfg);
      hideLogin();
      renderDashboard();
    }
    // Then refresh in background
    await loadData({ background: !!cached });
  } else {
    showLogin();
  }

  bindEvents();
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
}

function showLogin() {
  if (DOM.loginOverlay) DOM.loginOverlay.hidden = false;
  if (DOM.pinInput) DOM.pinInput.focus();
}

function hideLogin() {
  if (DOM.loginOverlay) DOM.loginOverlay.hidden = true;
}

function cacheKeyFor(sheet) {
  return DATA_CACHE_PREFIX + (sheet || "All");
}

function loadCachedData(sheet) {
  try {
    const raw = localStorage.getItem(cacheKeyFor(sheet));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.data)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveCachedData(sheet, access, data, fullSheetList) {
  try {
    const payload = {
      access,
      data,
      fullSheetList,
      timestamp: Date.now(),
    };
    localStorage.setItem(cacheKeyFor(sheet), JSON.stringify(payload));
  } catch {
    // Ignore quota errors
  }
}

function clearAllDataCache() {
  Object.keys(localStorage)
    .filter((k) => k.startsWith(DATA_CACHE_PREFIX))
    .forEach((k) => localStorage.removeItem(k));
}

async function loadData({ background = false } = {}) {
  const cfg = window.ACT_REMINDER_CONFIG;
  if (!AppState.pin) return showLogin();

  try {
    const url = new URL(cfg.webAppUrl);
    url.searchParams.set("pin", AppState.pin);
    if (
      AppState.access?.isDev &&
      AppState.selectedSheet &&
      AppState.selectedSheet !== "All"
    ) {
      url.searchParams.set("sheet", AppState.selectedSheet);
    }

    const response = await fetch(url.toString());
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    if (json.error) throw new Error(json.error);

    AppState.access = json.access || null;
    AppState.rawRecords = Array.isArray(json.data) ? json.data : [];

    // Cache full sheet list for dev (only update when we get a complete list)
    if (AppState.access?.isDev && Array.isArray(json.access?.availableSheets)) {
      const incoming = json.access.availableSheets;
      if (
        !AppState.fullSheetList ||
        incoming.length > AppState.fullSheetList.length
      ) {
        AppState.fullSheetList = incoming;
      }
    }

    // Persist successful PIN + per-sheet data cache
    localStorage.setItem(PIN_STORAGE_KEY, AppState.pin);
    saveCachedData(
      AppState.selectedSheet,
      AppState.access,
      AppState.rawRecords,
      AppState.fullSheetList,
    );

    updateSheetUI();
    populateViewSelector(cfg);
    renderFilterPills(cfg);
    hideLogin();
    renderDashboard();
  } catch (err) {
    console.error(err);
    if (err.message === "Invalid PIN") {
      localStorage.removeItem(PIN_STORAGE_KEY);
      clearAllDataCache();
      AppState.pin = null;
      if (DOM.pinError) DOM.pinError.textContent = "Invalid PIN";
      showLogin();
    } else if (!background) {
      // Only show error UI if we didn't already render from cache
      renderStateMessage("Connection Failed", escapeHtml(err.message), "error");
    }
  }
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
  const filters = cfg.ui?.statusFilters || [];
  if (!DOM.statusFilterBar) return;

  DOM.statusFilterBar.innerHTML = filters
    .map(
      (f) => `
      <button type="button"
        class="filter-pill ${f.id === AppState.statusFilter ? "is-active" : ""}"
        data-filter="${escapeHtml(f.id)}">${escapeHtml(f.label)}</button>`,
    )
    .join("");
}

function bindEvents() {
  DOM.viewSelect?.addEventListener("change", (e) => {
    AppState.viewMode = e.target.value;
    renderDashboard();
  });

  DOM.searchInput?.addEventListener("input", (e) => {
    AppState.searchQuery = e.target.value;
    if (DOM.clearSearchBtn) DOM.clearSearchBtn.hidden = !AppState.searchQuery;
    renderDashboard();
  });

  DOM.clearSearchBtn?.addEventListener("click", () => {
    DOM.searchInput.value = "";
    AppState.searchQuery = "";
    DOM.clearSearchBtn.hidden = true;
    DOM.searchInput.focus();
    renderDashboard();
  });

  DOM.statusFilterBar?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-filter]");
    if (!btn) return;
    AppState.statusFilter = btn.dataset.filter;
    DOM.statusFilterBar
      .querySelectorAll(".filter-pill")
      .forEach((pill) =>
        pill.classList.toggle(
          "is-active",
          pill.dataset.filter === AppState.statusFilter,
        ),
      );
    renderDashboard();
  });

  DOM.sheetSelect?.addEventListener("change", async (e) => {
    AppState.selectedSheet = e.target.value;
    // Show per-sheet cache immediately if present
    const cached = loadCachedData(AppState.selectedSheet);
    if (cached) {
      AppState.rawRecords = cached.data || [];
      renderDashboard();
    }
    // Refresh in background
    await loadData({ background: !!cached });
  });

  DOM.logoutBtn?.addEventListener("click", () => {
    localStorage.removeItem(PIN_STORAGE_KEY);
    clearAllDataCache();
    AppState.pin = null;
    AppState.access = null;
    AppState.rawRecords = [];
    AppState.fullSheetList = null;
    showLogin();
    if (DOM.container) DOM.container.innerHTML = "";
  });

  DOM.pinSubmit?.addEventListener("click", async () => {
    const pin = DOM.pinInput?.value.trim();
    if (!pin) return;
    AppState.pin = pin;
    if (DOM.pinError) DOM.pinError.textContent = "";
    await loadData();
  });

  DOM.pinInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") DOM.pinSubmit?.click();
  });
}

/* ------------------------------ formatting ------------------------------ */

function getLocale() {
  return window.ACT_REMINDER_CONFIG?.ui?.locale || "id-ID";
}

function formatNumber(num) {
  return (Number(num) || 0).toLocaleString(getLocale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDate(val) {
  if (!val) return "-";
  const s = String(val);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return d.toLocaleDateString(getLocale(), {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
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

function matchesSearch(group, query) {
  if (!query) return true;
  const parts = [group.bl, group.cnee, group.jasper, group.sourceSheet];
  (group.items || []).forEach((i) => parts.push(i.invoiceNo, i.vesVoy));
  return parts.join(" ").toLowerCase().includes(query);
}

function matchesStatusFilter(group, statusFilter) {
  if (statusFilter === "pending") return !group.sendRaw;
  if (statusFilter === "sent") return !!group.sendRaw;
  if (statusFilter === "pph") return group.pph23 > 0;
  if (statusFilter === "warnings") return group.hasWarnings;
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
        label: `BL ${g.bl}${g.pph23 > 0 ? ` · PPh -${formatNumber(g.pph23)}` : ""} · Net ${formatNumber(g.finalOutstanding)}`,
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

  const filtered = AppState.rawRecords
    .filter((g) => matchesSearch(g, query))
    .filter((g) => matchesStatusFilter(g, AppState.statusFilter));

  const views = buildViews(filtered, AppState.viewMode);
  updateKpiStrip(filtered, views.length, cfg);

  if (views.length === 0) {
    renderStateMessage(
      "No Matching Records",
      "Try clearing your search term or switching the status filter.",
    );
    return;
  }

  DOM.container.innerHTML = views.map((v) => renderCard(v, symbol)).join("");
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

function renderCard(v, symbol) {
  const body = v.sections
    .map(
      (s) =>
        (s.label
          ? `<tr class="bl-subhead"><td colspan="4">${escapeHtml(s.label)}</td></tr>`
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
            ${v.caf != null ? `<span class="meta-item">CAF: ${escapeHtml(v.caf)}</span>` : ""}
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
    </article>`;
}

function renderStateMessage(title, messageHtml, variant = "default") {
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
