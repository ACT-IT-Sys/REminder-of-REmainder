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
};
