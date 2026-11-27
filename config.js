/**
 * ACT Global — tunable settings & column name mappings.
 * All date formats, warning flags, and parsing rules live here.
 */
window.ACT_REMINDER_CONFIG = {
  appName: "Outstanding Freight Reminder",
  webAppUrl:
    "https://script.google.com/macros/s/AKfycbzVlUCdwFQ016LdE__jFjXb_jNiQMPJT0fqM7IkuCGcN-TtZs_yvq0DhVyJfCTcwMXh/exec",

  columns: {
    bl: "BL",
    cnee: "CNEE",
    date: "DATE",
    vesVoy: "VesVoy",
    type: "TYPE",
    invoiceNo: "NO INV",
    invoiceAmount: "INV",
    pph23: "PPH23",
    send: "Send",
    jasper: "Jasper",
    caf: "CAF",
    marketing: "MARKETING",
  },

  parsing: {
    // Ordered patterns tried when parsing Send date (first match wins)
    datePatterns: [
      "dd/mm/yyyy",
      "d/m/yyyy",
      "dd/mm/yy",
      "d/m/yy",
      "dd/mm",
      "d/m",
    ],
    assumeCurrentYearWhenMissing: true,
    cafExtractNumber: true, // strip non-digits, take first integer
  },

  validation: {
    // warningOnly = true → still use first non-blank value, just flag
    warningOnly: true,
    fieldsRequiringSingleValue: ["cnee", "send", "jasper", "caf"],
    pphAllowEmpty: true,
  },

  ui: {
    defaultViewMode: "bl",
    defaultStatusFilter: "all",
    currencySymbol: "Rp ",
    locale: "id-ID",
    viewModes: [
      { id: "bl", label: "Bill of Lading (BL)", countLabel: "BL Group(s)" },
      { id: "cnee", label: "Consignee (CNEE)", countLabel: "Consignee(s)" },
      { id: "invoice", label: "Invoice Number", countLabel: "Invoice(s)" },
    ],
    statusFilters: [
      { id: "all", label: "All Records" },
      { id: "pending", label: "Pending Send" },
      { id: "sent", label: "Sent" },
      { id: "pph", label: "With PPh 23" },
      { id: "warnings", label: "Has Warnings" },
    ],
  },

  /* ------------------------------------------------------------------
   * Selectors listed here are HIDDEN when printing AND left out of the
   * copied / saved card image. Any CSS selector works.
   * Add a line to hide something, delete a line to show it again.
   * ------------------------------------------------------------------ */
  noPrint: [
    ".share-bar", // the copy / save buttons themselves
    ".warnings-box", // internal data-quality warnings (not for customers)
    ".sheet-tag", // internal source-sheet label
    ".sync-status", // "Updated 2 min ago" line
    ".header-controls",
    "#dashboard-container > article:nth-child(1) > header > div.group-card__identity > div.warnings-box", // group-by / sheet / logout controls
    // ".meta-item",         // example: hide date / vessel / CAF / Jasper row
    // ".status-pill",       // example: hide the Sent / Pending pill
  ],

  /* ------------------------------------------------------------------
   * Copy-as-image / save-as-image (snapDOM) — one set of buttons per card
   * ------------------------------------------------------------------ */
  share: {
    enabled: true,

    // Pin an exact version once you've tested it, e.g.
    // "https://unpkg.com/@zumer/snapdom@<version>/dist/snapdom.js"
    libUrl: "https://unpkg.com/@zumer/snapdom/dist/snapdom.js",
    prefetchLib: true, // load the library quietly once data is shown

    // Format used by "Copy image". Browsers only allow PNG on the clipboard,
    // so keep "png". (JPEG / WebP are available via the Save buttons.)
    copyFormat: "png",

    // Save buttons, in order. Remove a line to remove a button.
    // type: png | jpeg | webp
    downloadFormats: [
      { id: "png", label: "PNG", type: "png" },
      { id: "jpeg", label: "JPEG", type: "jpeg" },
      { id: "webp", label: "WebP", type: "webp" },
    ],

    // ---- Output size -------------------------------------------------
    scale: 2, // multiplier on the on-screen card size (2 = sharp in email)
    dpr: 1, // pixel density; 1 = same output size on every device,
    //         null = follow the device (phones give much larger files)
    width: null, // fixed output width in px (keeps aspect ratio), null = use scale
    height: null, // fixed output height in px, null = use scale

    // ---- Look --------------------------------------------------------
    backgroundColor: "#ffffff", // null = transparent (PNG only)
    quality: 0.92, // JPEG / WebP quality, 0 – 1
    embedFonts: false, // true = embed web fonts (slower; system fonts don't need it)
    excludeMode: "remove", // "remove" = no gap where noPrint items were, "hide" = keep the space

    // File name tokens: {badge} {title} {date}
    filename: "{badge}_{title}_{date}",

    toastMs: 2400, // how long the small confirmation message stays

    // ---- Texts (translate freely) -------------------------------------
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
  },

  /* ------------------------------------------------------------------
   * Speed / cache tuning
   * ------------------------------------------------------------------ */
  cache: {
    freshMs: 30000, // data newer than this on load -> no network request at all
    revalidateOnFocusMs: 60000, // refresh when the tab / app returns to front
    maxAgeMs: 604800000, // discard saved data older than 7 days
  },
  render: {
    firstChunk: 24, // cards painted instantly
    nextChunk: 40, // cards added per idle slice afterwards
  },
};
