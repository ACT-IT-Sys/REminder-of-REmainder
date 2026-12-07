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
    caf: "TERMS",
    marketing: "MARKETING",
  },

  labels: {
    caf: "Terms",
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
    dateFormat: "DD MMM - YY", // tokens: DD D MMM MM M YYYY YY
    defaultViewMode: "bl",
    defaultStatusFilter: "all",
    currencySymbol: "Rp ",
    locale: "id-ID",
    viewModes: [
      { id: "bl", label: "Bill of Lading (BL)", countLabel: "BL Group(s)" },
      { id: "cnee", label: "Consignee (CNEE)", countLabel: "Consignee(s)" },
      { id: "invoice", label: "Invoice Number", countLabel: "Invoice(s)" },
    ],
    statusFilters: [{ id: "all", label: "All" }],
    // Stackable pairs (AND logic). Each pair is mutually exclusive inside itself.
    statusFilterPairs: [
      {
        id: "send",
        options: [
          { id: "pending", label: "Pending" },
          { id: "sent", label: "Sent" },
        ],
      },
      {
        id: "pph",
        options: [
          { id: "pph", label: "PPh 23" },
          { id: "no-pph", label: "No PPh" },
        ],
      },
      {
        id: "warning",
        options: [
          { id: "warnings", label: "Warn" },
          { id: "no-warning", label: "Clean" },
        ],
      },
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
    "::-webkit-scrollbar", // group-by / sheet / logout controls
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
      // { id: "png", label: "PNG", type: "png" },
      { id: "jpeg", label: "JPEG", type: "jpeg" },
      // { id: "webp", label: "WebP", type: "webp" },
    ],

    // ---- Output size -------------------------------------------------
    // Fixed width so desktop and mobile produce the same sharp result.
    width: 960, // final visual width in px
    height: null, // aspect ratio preserved
    supersample: 5, // capture 3× larger, then clean downscale
    scale: 1.8, // only used when width and height are both null
    dpr: 1, // consistent size on every device
    maxPixels: 16000000, // safety cap (iOS ~16.7M)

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
      copy: "📋 Copy",
      save: "",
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
   * Email (.eml download) — marketing opens in their own client and sends
   * Tokens: {BL} {CNEE} {outstanding} {total} {date} {sheet}
   * ------------------------------------------------------------------ */
  email: {
    enabled: true,
    // Image used in the .eml and the Telegram "Image" button: "png" (crisp text)
    // or "jpeg" (smaller). Independent of the Save buttons above.
    imageFormat: "png",

    // How the card reaches Telegram:
    //  "buttons" = the .eml arrives with [Text] [Image] [Both] buttons
    //  "instant" = .eml + text + image all arrive together at once (no buttons,
    //              no webhook, nothing to press or expire - the most robust mode)
    telegramDelivery: "buttons",
    // Image used for the Telegram Image button / instant delivery. JPEG is ~4x
    // smaller than PNG, so it uploads and re-sends much faster.
    telegramImage: { format: "jpeg", quality: 0.92 },
    subject: "Attention Required: SOA for BL {BL} - {CNEE}",
    body: "Yth. Pelanggan,\nSemoga Anda dalam keadaan baik.\n\nMelalui email ini, kami ingin menginformasikan mengenai tagihan yang belum dilunasi dari {CNEE}. Sebagai referensi, terlampir kami sertakan SOA (Statement of Account).\n\nMohon informasikan kepada kami perkiraan jadwal pembayaran Anda sesegera mungkin, agar kami dapat memperbarui catatan internal kami serta memastikan kelancaran proses administrasi.\n\nTerima kasih atas perhatian dan kerja sama Anda yang berkelanjutan.",
    // Fill after accounting confirms. Leave empty to omit.
    to: "",
    cc: "accounting@actglobal-freight.com",
    buttonLabel: "📧 Email",
    telegramLabel: "📨 Tele",
    telegramEnabled: true,
    sendOwnerLabel: "📤 Send",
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
