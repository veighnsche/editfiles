// What the New chooser offers, on both surfaces. See docs/REDESIGN.md 3.1.

import { TEMPLATES, type TemplateMode } from "./workspaces/generator/templates.ts";

export type NewChoice = "text" | "spreadsheet" | TemplateMode;

export interface NewOption {
  id: NewChoice;
  label: string;
  /** The Title Case form for menus (docs/VISUAL_AUDIT.md 2.11 §8), when it differs. */
  menuLabel?: string;
  detail: string;
  icon: string;
}

export const BLANK_OPTIONS: NewOption[] = [
  { id: "text", label: "Text document", menuLabel: "Text Document", detail: ".txt", icon: "file-text" },
  { id: "spreadsheet", label: "Spreadsheet", detail: ".csv", icon: "file-csv" },
  { id: "document", label: "PDF document", menuLabel: "PDF Document", detail: "A page you type into, saved as PDF", icon: "file-pdf" },
];

const TEMPLATE_ICONS: Partial<Record<TemplateMode, string>> = {
  invoice: "file",
  quote: "file",
  receipt: "file",
  resume: "file-doc",
  qr: "hash",
  vcard: "info",
};

export const TEMPLATE_OPTIONS: NewOption[] = TEMPLATES.filter((entry) => entry.id !== "document").map((entry) => ({
  id: entry.id,
  label: entry.label,
  detail: entry.title,
  icon: TEMPLATE_ICONS[entry.id] ?? "file",
}));

const ALL = [...BLANK_OPTIONS, ...TEMPLATE_OPTIONS];
const LAST_KEY = "editfiles.new.last";

export function isNewChoice(value: unknown): value is NewChoice {
  return ALL.some((option) => option.id === value);
}

/** The choice made last time, so New then Enter repeats it. */
export function lastChoice(): NewChoice {
  try {
    const value = localStorage.getItem(LAST_KEY);
    if (isNewChoice(value)) return value;
  } catch {
    // No storage: start from the first option.
  }
  return "text";
}

export function rememberChoice(choice: NewChoice) {
  try {
    localStorage.setItem(LAST_KEY, choice);
  } catch {
    // Remembering is a convenience.
  }
}
