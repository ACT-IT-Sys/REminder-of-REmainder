/**
 * ACT Global — Freight Reminder Controller
 * Backend returns BL groups (one CNEE, one Send/Jasper, one PPH per BL).
 * Frontend filters at BL level, then regroups for the chosen view.
 * KPIs always sum BL-level data so PPh is never double counted or misplaced.
 */
const AppState = {
  rawRecords: [], // BL groups from backend
  viewMode: "bl",
  statusFilter: "all",
  searchQuery: "",
};

const DOM = {};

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
    if (DOM.recordCount) DOM.recordCount.textContent = "Not connected";
    return;
  }

  AppState.viewMode = cfg.ui?.defaultViewMode || "bl";
  AppState.statusFilter = cfg.ui?.defaultStatusFilter || "all";

  if (DOM.appTitle && cfg.appName) DOM.appTitle.textContent = cfg.appName;

  populateViewSelector(cfg);
  renderFilterPills(cfg);
  bindEvents();

  try {
    const response = await fetch(cfg.webAppUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    if (json.error) throw new Error(json.error);

    AppState.rawRecords = Array.isArray(json.data) ? json.data : [];
    renderDashboard();
  } catch (err) {
    renderStateMessage("Connection Failed", escapeHtml(err.message), "error");
    if (DOM.recordCount) DOM.recordCount.textContent = "Error";
    console.error(err);
  }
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
  // yyyy-mm-dd (from backend): format manually to avoid timezone shifts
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
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/* ------------------------------ filtering ------------------------------ */

function matchesSearch(group, query) {
  if (!query) return true;
  const parts = [group.bl, group.cnee, group.jasper];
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

/** One card per BL. */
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
    sections: [{ items: g.items || [] }],
  }));
}

/** One card per CNEE: totals are the sum of its BLs (PPh stays per-BL, then summed). */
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
      sections: list.map((g) => ({
        label: `BL ${g.bl}${g.pph23 > 0 ? ` · PPh -${formatNumber(g.pph23)}` : ""} · Net ${formatNumber(g.finalOutstanding)}`,
        items: g.items || [],
      })),
    };
  });
}

/** One card per invoice number. PPh belongs to the BL, so it is not shown here. */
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

  // Filter at BL level (source of truth), then regroup for display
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

  // Always BL-level: TOTAL = sum of lines, FINAL = TOTAL - PPh (per BL)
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

  // Invoice view: gross only (PPh is a BL-level figure)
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
