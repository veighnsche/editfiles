// The Templates model: empty forms, example data, numbering, locale defaults and form
// data files. Shared by the native app and the browser desk. See docs/REDESIGN.md 3.2.

export type TemplateMode = "invoice" | "receipt" | "quote" | "resume" | "document" | "qr" | "vcard";

export interface TemplateInfo {
  id: TemplateMode;
  /** The name in the New chooser and the mode switcher. */
  label: string;
  /** The window title while making one. */
  title: string;
  /** The heading it sits under in the template list. */
  group: TemplateGroup;
}

export type TemplateGroup = "Billing" | "Documents" | "Cards and codes";

export const TEMPLATES: TemplateInfo[] = [
  { id: "invoice", label: "Invoice", title: "New invoice", group: "Billing" },
  { id: "quote", label: "Quote", title: "New quote", group: "Billing" },
  { id: "receipt", label: "Receipt", title: "New receipt", group: "Billing" },
  { id: "resume", label: "Résumé", title: "New résumé", group: "Documents" },
  { id: "document", label: "PDF document", title: "New PDF document", group: "Documents" },
  { id: "qr", label: "QR code", title: "New QR code", group: "Cards and codes" },
  { id: "vcard", label: "Contact card", title: "New contact card", group: "Cards and codes" },
];

/** TEMPLATES under their headings, in list order. */
export const TEMPLATE_GROUPS: { group: TemplateGroup; items: TemplateInfo[] }[] = (
  ["Billing", "Documents", "Cards and codes"] as TemplateGroup[]
).map((group) => ({ group, items: TEMPLATES.filter((entry) => entry.group === group) }));

export function isTemplateMode(value: unknown): value is TemplateMode {
  return TEMPLATES.some((entry) => entry.id === value);
}

export function templateTitle(mode: TemplateMode): string {
  return TEMPLATES.find((entry) => entry.id === mode)?.title ?? "Templates";
}

/** Modes that produce a PDF through Typst. */
export function isPdfMode(mode: TemplateMode): boolean {
  return mode === "invoice" || mode === "receipt" || mode === "quote" || mode === "resume" || mode === "document";
}

/** Modes with a business number, items and totals. */
export function isBillingMode(mode: TemplateMode): mode is "invoice" | "receipt" | "quote" {
  return mode === "invoice" || mode === "receipt" || mode === "quote";
}

export interface LineItem {
  description: string;
  quantity: number;
  rate: number;
}

export interface Job {
  role: string;
  company: string;
  period: string;
  details: string;
}

export type Paper = "a4" | "us-letter";

export interface TemplateForm {
  fromName: string;
  fromLines: string;
  toName: string;
  toLines: string;
  number: string;
  dateISO: string;
  dueISO: string;
  currency: string;
  paymentMethod: string;
  discount: number;
  taxRate: number;
  notes: string;
  items: LineItem[];
  paper: Paper;
  resumeName: string;
  resumeRole: string;
  resumeEmail: string;
  resumePhone: string;
  resumeLocation: string;
  resumeSummary: string;
  experience: Job[];
  docTitle: string;
  docBody: string;
  qrText: string;
  qrFormat: "png" | "svg";
  qrSize: number;
  cardName: string;
  cardOrg: string;
  cardTitle: string;
  cardEmail: string;
  cardPhone: string;
  cardWebsite: string;
  cardNote: string;
}

// ── Numbering ────────────────────────────────────────────────────────────────

export const NUMBER_PREFIX = { invoice: "INV-", quote: "QUO-", receipt: "REC-" } as const;

/** "INV-0007": the number for the `count`th document of `mode`. */
export function formatNumber(mode: "invoice" | "receipt" | "quote", count: number): string {
  return `${NUMBER_PREFIX[mode]}${String(Math.max(1, Math.floor(count))).padStart(4, "0")}`;
}

/** The trailing number of "INV-0007" (7), or 0 when there is none. */
export function numberValue(number: string): number {
  const match = /(\d+)\s*$/.exec(number);
  return match ? Number(match[1]) : 0;
}

// ── Locale ───────────────────────────────────────────────────────────────────

const LETTER_REGIONS = new Set(["US", "CA", "MX", "PH", "CL", "CO", "VE", "GT", "PR", "CR", "SV", "DO", "PA", "NI"]);
const EURO_REGIONS = new Set([
  "AT", "BE", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK",
]);
const REGION_CURRENCY: Record<string, string> = {
  US: "USD", GB: "GBP", JP: "JPY", CA: "CAD", AU: "AUD", NZ: "NZD", CH: "CHF", SE: "SEK", NO: "NOK",
  DK: "DKK", IN: "INR", CN: "CNY", BR: "BRL", MX: "MXN", ZA: "ZAR", SG: "SGD", HK: "HKD", KR: "KRW",
  PL: "PLN", ID: "IDR", PH: "PHP", CZ: "CZK", HU: "HUF", IL: "ILS", TR: "TRY", AE: "AED",
};

/** Currencies offered in the picker, most common first. */
export const CURRENCIES = [
  "USD", "EUR", "GBP", "CAD", "AUD", "NZD", "CHF", "JPY", "CNY", "INR", "SEK", "NOK", "DKK", "PLN",
  "CZK", "HUF", "BRL", "MXN", "ZAR", "SGD", "HKD", "KRW", "IDR", "PHP", "ILS", "TRY", "AED",
];

function regionOf(locale: string): string {
  try {
    const region = new Intl.Locale(locale).maximize().region;
    if (region) return region.toUpperCase();
  } catch {
    // Fall through to the plain parse.
  }
  const part = locale.split(/[-_]/)[1];
  return part ? part.toUpperCase() : "US";
}

/** Paper size and currency for `locale` ("en-GB" → A4, GBP). */
export function localeDefaults(locale: string): { paper: Paper; currency: string } {
  const region = regionOf(locale);
  return {
    paper: LETTER_REGIONS.has(region) ? "us-letter" : "a4",
    currency: EURO_REGIONS.has(region) ? "EUR" : REGION_CURRENCY[region] ?? "USD",
  };
}

/** "$", "€", "CHF": the symbol written before amounts. */
export function currencySymbol(code: string, locale: string): string {
  try {
    const parts = new Intl.NumberFormat(locale, { style: "currency", currency: code, currencyDisplay: "narrowSymbol" })
      .formatToParts(0);
    const symbol = parts.find((part) => part.type === "currency")?.value;
    if (symbol) return symbol.length > 1 && /^[A-Z]+$/.test(symbol) ? `${symbol} ` : symbol;
  } catch {
    // An unknown code is written as given.
  }
  return code ? `${code} ` : "";
}

/** A day written for `locale`: "7 December 2026" or "December 7, 2026". */
export function formatDate(iso: string, locale: string): string {
  if (!iso) return "";
  const date = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" });
  } catch {
    return date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  }
}

export function isoDay(offset = 0, from = new Date()): string {
  const date = new Date(from);
  date.setDate(date.getDate() + offset);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// ── Forms ────────────────────────────────────────────────────────────────────

export interface FormOptions {
  locale: string;
  /** The next business number for this mode. */
  number?: string;
}

/** A form with nothing filled in, for the user to type into. */
export function emptyForm(mode: TemplateMode, options: FormOptions): TemplateForm {
  const defaults = localeDefaults(options.locale);
  return {
    fromName: "",
    fromLines: "",
    toName: "",
    toLines: "",
    number: options.number ?? (isBillingMode(mode) ? formatNumber(mode, 1) : ""),
    dateISO: isoDay(),
    dueISO: mode === "receipt" ? "" : isoDay(30),
    currency: defaults.currency,
    paymentMethod: "",
    discount: 0,
    taxRate: 0,
    notes: "",
    items: [{ description: "", quantity: 1, rate: 0 }],
    paper: defaults.paper,
    resumeName: "",
    resumeRole: "",
    resumeEmail: "",
    resumePhone: "",
    resumeLocation: "",
    resumeSummary: "",
    experience: [{ role: "", company: "", period: "", details: "" }],
    docTitle: "",
    docBody: "",
    qrText: "",
    qrFormat: "png",
    qrSize: 512,
    cardName: "",
    cardOrg: "",
    cardTitle: "",
    cardEmail: "",
    cardPhone: "",
    cardWebsite: "",
    cardNote: "",
  };
}

/** The example data behind Fill with example. Keeps the number, currency and paper. */
export function exampleForm(mode: TemplateMode, current: TemplateForm): TemplateForm {
  return {
    ...current,
    fromName: "Northwind Studio",
    fromLines: "1200 Market Street\nSan Francisco, CA 94102\nhello@northwind.studio",
    toName: "Acme Corporation",
    toLines: "Accounts Payable\n500 Howard Street\nSan Francisco, CA 94105",
    paymentMethod: mode === "receipt" ? "Bank transfer" : current.paymentMethod,
    notes:
      mode === "receipt"
        ? "Thank you for your payment."
        : mode === "quote"
          ? "Prices are valid until the date above."
          : "Payment by bank transfer within 30 days. Thank you for your business.",
    items: [
      { description: "Discovery workshop", quantity: 2, rate: 450 },
      { description: "Logo system", quantity: 1, rate: 1800 },
      { description: "Brand guidelines", quantity: 1, rate: 1200 },
    ],
    resumeName: "Avery Morgan",
    resumeRole: "Product Designer",
    resumeEmail: "avery@example.com",
    resumePhone: "+1 415 555 0134",
    resumeLocation: "San Francisco, CA",
    resumeSummary:
      "Product designer with eight years of experience turning complex workflows into calm, legible interfaces. Comfortable from research through production.",
    experience: [
      {
        role: "Senior Product Designer",
        company: "Northwind Studio",
        period: "2022 — present",
        details: "Led the design system and the cross-platform editor used by 40,000 people.",
      },
      {
        role: "Product Designer",
        company: "Field Notes",
        period: "2019 — 2022",
        details: "Shipped the research archive and the first mobile reading app.",
      },
    ],
    docTitle: "Project update",
    docBody:
      "The new storefront went live on Monday, two days ahead of plan.\n\nNext week we test the checkout with ten customers and fix what they find. The launch email goes out once those fixes land.",
    qrText: "https://example.com",
    cardName: "Avery Morgan",
    cardOrg: "Northwind Studio",
    cardTitle: "Product Designer",
    cardEmail: "avery@example.com",
    cardPhone: "+1 415 555 0134",
    cardWebsite: "https://example.com",
    cardNote: "",
  };
}

/** True when the user has typed something into the fields `mode` shows. */
export function hasContent(form: TemplateForm, mode: TemplateMode): boolean {
  const any = (...values: string[]) => values.some((value) => value.trim() !== "");
  if (isBillingMode(mode)) {
    return (
      any(form.fromName, form.fromLines, form.toName, form.toLines, form.notes, form.paymentMethod) ||
      form.items.some((item) => item.description.trim() !== "" || Number(item.rate) > 0)
    );
  }
  if (mode === "resume") {
    return (
      any(form.resumeName, form.resumeRole, form.resumeEmail, form.resumePhone, form.resumeLocation, form.resumeSummary) ||
      form.experience.some((job) => any(job.role, job.company, job.period, job.details))
    );
  }
  if (mode === "document") return any(form.docTitle, form.docBody);
  if (mode === "qr") return any(form.qrText);
  return any(form.cardName, form.cardOrg, form.cardTitle, form.cardEmail, form.cardPhone, form.cardWebsite, form.cardNote);
}

/** A gentle note before saving an incomplete document, or null. Saving still goes ahead. */
export function missingHint(form: TemplateForm, mode: TemplateMode): string | null {
  if (!isBillingMode(mode)) return null;
  const label = mode === "invoice" ? "invoice" : mode === "quote" ? "quote" : "receipt";
  const noItems = !form.items.some((item) => item.description.trim() !== "");
  if (!form.toName.trim() && noItems) return `This ${label} has no client or items yet.`;
  if (!form.toName.trim()) return `This ${label} has no client yet.`;
  if (noItems) return `This ${label} has no items yet.`;
  return null;
}

const lines = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);

/** The data the Typst template reads, as JSON. */
export function buildSnapshot(form: TemplateForm, mode: TemplateMode, locale: string): string {
  const title = mode === "invoice" ? "Invoice" : mode === "receipt" ? "Receipt" : mode === "quote" ? "Quote" : "";
  return JSON.stringify({
    kind: mode,
    title,
    paper: form.paper,
    number: form.number,
    date: formatDate(form.dateISO, locale),
    due: mode === "receipt" ? "" : formatDate(form.dueISO, locale),
    currency: currencySymbol(form.currency, locale),
    paymentMethod: form.paymentMethod,
    from: { name: form.fromName, lines: lines(form.fromLines) },
    to: { name: form.toName, lines: lines(form.toLines) },
    items: form.items
      .filter((item) => item.description.trim() !== "" || Number(item.rate) !== 0)
      .map((item) => ({
        description: item.description,
        quantity: Number(item.quantity) || 0,
        rate: Number(item.rate) || 0,
      })),
    discount: Number(form.discount) || 0,
    taxRate: Number(form.taxRate) || 0,
    notes: form.notes,
    resume: {
      name: form.resumeName,
      role: form.resumeRole,
      email: form.resumeEmail,
      phone: form.resumePhone,
      location: form.resumeLocation,
      summary: form.resumeSummary,
      experience: form.experience
        .filter((job) => [job.role, job.company, job.period, job.details].some((value) => value.trim() !== ""))
        .map((job) => ({ ...job })),
    },
    document: {
      title: form.docTitle,
      paragraphs: form.docBody.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean),
    },
  });
}

function safeName(value: string, fallback: string): string {
  const cleaned = value.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").slice(0, 64);
  return cleaned || fallback;
}

/** "Invoice INV-0007", "Avery Morgan résumé": the suggested file name, without extension. */
export function fileStem(form: TemplateForm, mode: TemplateMode): string {
  if (mode === "resume") return form.resumeName.trim() ? `${safeName(form.resumeName, "Résumé")} résumé` : "Résumé";
  if (mode === "document") return safeName(form.docTitle, "Document");
  if (mode === "qr") return "QR code";
  if (mode === "vcard") return safeName(form.cardName, "Contact");
  const label = mode === "invoice" ? "Invoice" : mode === "receipt" ? "Receipt" : "Quote";
  return form.number.trim() ? `${label} ${safeName(form.number, "")}` : label;
}

// ── Form data files ──────────────────────────────────────────────────────────

const FORM_MARKER = "editfiles-template";

/** The contents of a form data file (Save form data…). */
export function formDataFile(form: TemplateForm, mode: TemplateMode): string {
  return `${JSON.stringify({ type: FORM_MARKER, version: 1, mode, form }, null, 2)}\n`;
}

function sameType(sample: unknown, value: unknown): boolean {
  if (Array.isArray(sample)) return Array.isArray(value);
  return typeof sample === typeof value;
}

/**
 * Read a form data file back (Open form data…). Unknown or mistyped fields are ignored and
 * missing ones are left empty, so a file from an older version still opens.
 */
export function parseFormData(text: string, locale: string): { mode: TemplateMode; form: TemplateForm } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("This file is not EditFiles form data.");
  }
  if (!parsed || typeof parsed !== "object" || (parsed as { type?: unknown }).type !== FORM_MARKER) {
    throw new Error("This file is not EditFiles form data.");
  }
  const record = parsed as { mode?: unknown; form?: unknown };
  if (!isTemplateMode(record.mode)) throw new Error("This form data is for a template EditFiles does not have.");
  const mode = record.mode;
  const base = emptyForm(mode, { locale });
  const source = record.form && typeof record.form === "object" ? (record.form as Record<string, unknown>) : {};
  const form = { ...base } as Record<string, unknown>;
  for (const key of Object.keys(base)) {
    if (key in source && sameType(base[key as keyof TemplateForm], source[key])) form[key] = source[key];
  }
  const typed = form as unknown as TemplateForm;
  typed.items = typed.items
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      description: String(item.description ?? ""),
      quantity: Number(item.quantity) || 0,
      rate: Number(item.rate) || 0,
    }));
  typed.experience = typed.experience
    .filter((job) => job && typeof job === "object")
    .map((job) => ({
      role: String(job.role ?? ""),
      company: String(job.company ?? ""),
      period: String(job.period ?? ""),
      details: String(job.details ?? ""),
    }));
  if (typed.paper !== "a4" && typed.paper !== "us-letter") typed.paper = base.paper;
  if (typed.qrFormat !== "png" && typed.qrFormat !== "svg") typed.qrFormat = "png";
  return { mode, form: typed };
}

// ── Drafts and counters ──────────────────────────────────────────────────────

export interface TemplateStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove?(key: string): void;
}

const draftKey = (mode: TemplateMode) => `editfiles.templates.draft.${mode}`;
const counterKey = (mode: TemplateMode) => `editfiles.templates.count.${mode}`;

export function loadDraft(storage: TemplateStorage | undefined, mode: TemplateMode, locale: string): TemplateForm | null {
  const text = storage?.get(draftKey(mode));
  if (!text) return null;
  try {
    return parseFormData(text, locale).form;
  } catch {
    return null;
  }
}

export function saveDraft(storage: TemplateStorage | undefined, mode: TemplateMode, form: TemplateForm) {
  try {
    storage?.set(draftKey(mode), formDataFile(form, mode));
  } catch {
    // A full or unavailable store only loses the draft, never the open form.
  }
}

export function clearDraft(storage: TemplateStorage | undefined, mode: TemplateMode) {
  try {
    storage?.remove?.(draftKey(mode));
  } catch {
    // Nothing to clear.
  }
}

/** The number the next new document of `mode` gets. */
export function nextNumber(storage: TemplateStorage | undefined, mode: TemplateMode): string {
  if (!isBillingMode(mode)) return "";
  const count = Number(storage?.get(counterKey(mode)) ?? 0) || 0;
  return formatNumber(mode, count + 1);
}

/** Record that `number` was used, so the next document continues after it. */
export function advanceNumber(storage: TemplateStorage | undefined, mode: TemplateMode, number: string) {
  if (!isBillingMode(mode) || !storage) return;
  const used = numberValue(number);
  const count = Number(storage.get(counterKey(mode)) ?? 0) || 0;
  if (used > count) {
    try {
      storage.set(counterKey(mode), String(used));
    } catch {
      // The counter is a convenience.
    }
  }
}
