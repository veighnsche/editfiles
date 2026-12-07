// The Transform menu for spreadsheets and text (docs/REDESIGN.md 9). One record per item:
// its id, its label, the settings its panel shows and the spec it sends to the shared
// crates (core-table TableOp, core-text TextOp). The native menu bar (src-tauri/src/menu.rs
// TRANSFORM_ITEMS), the shell tab, the desk window menu and Search are all built from it.

export type TextCase = "upper" | "lower" | "title";
export type TextTest = "contains" | "equals" | "starts-with" | "is-empty";
export interface SortKey {
  column: number;
  descending: boolean;
}

export type TableOp =
  | { kind: "trim-spaces"; collapse?: boolean }
  | { kind: "remove-empty-rows" }
  | { kind: "remove-duplicate-rows"; header: boolean; columns: number[]; ignore_case: boolean }
  | { kind: "remove-empty-columns"; header: boolean }
  | { kind: "even-out-rows" }
  | { kind: "change-case"; header: boolean; column: number; case: TextCase }
  | { kind: "sort-rows"; header: boolean; keys: SortKey[] }
  | { kind: "filter-rows"; header: boolean; column: number; test: TextTest; value: string; keep: boolean; ignore_case: boolean }
  | { kind: "split-column"; header: boolean; column: number; delimiter: string }
  | { kind: "join-columns"; header: boolean; columns: number[]; separator: string }
  | { kind: "transpose" }
  | { kind: "move-column"; from: number; to: number };

export type TextOp =
  | { kind: "sort-lines"; descending?: boolean; ignore_case?: boolean }
  | { kind: "remove-trailing-spaces" };

/** Formats a sheet converts to (core-table TableFormat), plus PDF, which Typst typesets. */
export type TableFormat = "csv" | "tsv" | "csv-semicolon" | "json" | "markdown" | "html" | "sql" | "xlsx";
export type ConvertFormat = TableFormat | "pdf";

/** core-table WriteOptions. */
export interface WriteOptions {
  header: boolean;
  typed: boolean;
  table_name: string;
  create_table: boolean;
  title: string;
}

/** One column of the Inspect panel (core-table ColumnStats). */
export interface ColumnStats {
  name: string;
  count: number;
  empty: number;
  unique: number;
  kind: "number" | "date" | "text" | "mixed" | "empty";
  min: string | null;
  max: string | null;
  sum: number | null;
  average: number | null;
}

/** What a transform did, as the crates report it. */
export interface TransformSummary {
  changed: number;
  /** "Removed 14 empty rows", or a "nothing to change" line when `changed` is 0. */
  message: string;
}

export type TransformKind = "table" | "text";

export type TransformSettingValue = boolean | string | number | number[] | SortKey[];

export interface TransformSetting {
  key: string;
  label: string;
  /**
   * checkbox and choice (radio buttons); column picks one column of the sheet, columns
   * several, sort-keys an ordered list of columns each A to Z or Z to A; text is a field.
   */
  type: "checkbox" | "choice" | "column" | "columns" | "sort-keys" | "text";
  /** For "choice": the options, value first. */
  options?: { value: string; label: string }[];
  /** For "columns": what an empty choice means, such as "All columns". */
  emptyLabel?: string;
  /** For "text": a hint inside the field. */
  placeholder?: string;
  initial: TransformSettingValue;
  /** Shown only while this holds, such as the text to look for unless "is empty" is chosen. */
  when?: (settings: TransformSettings) => boolean;
}

export type TransformSettings = Record<string, TransformSettingValue>;

/** What the sheet tells an op: whether its first row holds column names, and its name. */
export interface TransformContext {
  header: boolean;
  /** The file name, for a converted page's title. */
  title?: string;
}

/** Convert to… formats, in the panel's order: value, label. */
export const CONVERT_FORMATS: [ConvertFormat, string][] = [
  ["xlsx", "XLSX"],
  ["csv", "CSV"],
  ["tsv", "TSV"],
  ["csv-semicolon", "CSV with semicolons"],
  ["json", "JSON"],
  ["markdown", "Markdown table"],
  ["html", "HTML table"],
  ["sql", "SQL INSERT statements"],
  ["pdf", "PDF"],
];

const formatLabel = (value: TransformSettingValue | undefined) =>
  ({ "csv-semicolon": "CSV", markdown: "Markdown", html: "HTML", sql: "SQL" } as Record<string, string>)[String(value)] ??
  CONVERT_FORMATS.find(([format]) => format === value)?.[1] ??
  "XLSX";

/** The file extension each Convert to… format writes. */
export const CONVERT_EXTENSIONS: Record<ConvertFormat, string> = {
  xlsx: "xlsx", csv: "csv", tsv: "tsv", "csv-semicolon": "csv", json: "json", markdown: "md", html: "html", sql: "sql", pdf: "pdf",
};

export interface TransformDef {
  id: string;
  kind: TransformKind;
  /** The menu group, such as "Clean up" or "Lines". */
  group: string;
  /** The menu label. An ellipsis means the Transform panel opens first. */
  label: string;
  /** The verb an Undo step is named after: "Undo Trim Spaces". */
  undo: string;
  settings?: TransformSetting[];
  /**
   * edit (the default) changes the open document; convert writes a new file (9.2);
   * inspect only reads it (the column stats panel).
   */
  mode?: "edit" | "convert" | "inspect";
  /** For edits: the spec sent to the crates. */
  op?(settings: TransformSettings, context?: TransformContext): TableOp | TextOp;
  /** For conversions: the format and the writer's options. */
  convert?(settings: TransformSettings, context?: TransformContext): { format: ConvertFormat; options: WriteOptions };
  /** The panel's button, named after the job, from a dry run's summary. */
  button(summary: TransformSummary | null, settings?: TransformSettings): string;
}

const headerOf = (context?: TransformContext) => context?.header ?? true;
const columnOf = (value: TransformSettingValue | undefined) => Math.max(0, Math.floor(Number(value) || 0));
const columnsOf = (value: TransformSettingValue | undefined) =>
  Array.isArray(value) ? (value as unknown[]).filter((item): item is number => typeof item === "number") : [];
const sortKeysOf = (value: TransformSettingValue | undefined): SortKey[] =>
  Array.isArray(value)
    ? (value as unknown[]).flatMap((item) =>
        item && typeof item === "object" && "column" in item
          ? [{ column: columnOf((item as SortKey).column), descending: (item as SortKey).descending === true }]
          : [],
      )
    : [];

/** "Trim 1,204 cells", "Trim 1 cell", or "Trim cells" before the count is known. */
function counted(verb: string, summary: TransformSummary | null, one: string, many: string): string {
  if (!summary) return `${verb} ${many}`;
  return summary.changed === 1 ? `${verb} 1 ${one}` : `${verb} ${summary.changed.toLocaleString("en-US")} ${many}`;
}

export const TRANSFORMS: TransformDef[] = [
  {
    id: "trim-spaces",
    kind: "table",
    group: "Clean up",
    label: "Trim Spaces…",
    undo: "Trim Spaces",
    settings: [{ key: "collapse", label: "Also turn runs of spaces inside a cell into one", type: "checkbox", initial: false }],
    op: (settings) => ({ kind: "trim-spaces", collapse: settings.collapse === true }),
    button: (summary) => (summary?.changed === 0 ? "Nothing to trim" : counted("Trim", summary, "cell", "cells")),
  },
  {
    id: "remove-empty-rows",
    kind: "table",
    group: "Clean up",
    label: "Remove Empty Rows",
    undo: "Remove Empty Rows",
    op: () => ({ kind: "remove-empty-rows" }),
    button: (summary) => (summary?.changed === 0 ? "No empty rows" : counted("Remove", summary, "empty row", "empty rows")),
  },
  {
    id: "remove-duplicate-rows",
    kind: "table",
    group: "Clean up",
    label: "Remove Duplicate Rows…",
    undo: "Remove Duplicate Rows",
    settings: [
      { key: "columns", label: "Compare", type: "columns", emptyLabel: "All columns", initial: [] },
      { key: "ignoreCase", label: "Ignore upper and lower case", type: "checkbox", initial: false },
    ],
    op: (settings, context) => ({
      kind: "remove-duplicate-rows",
      header: headerOf(context),
      columns: columnsOf(settings.columns),
      ignore_case: settings.ignoreCase === true,
    }),
    button: (summary) => (summary?.changed === 0 ? "No duplicate rows" : counted("Remove", summary, "duplicate row", "duplicate rows")),
  },
  {
    id: "remove-empty-columns",
    kind: "table",
    group: "Clean up",
    label: "Remove Empty Columns",
    undo: "Remove Empty Columns",
    op: (_settings, context) => ({ kind: "remove-empty-columns", header: headerOf(context) }),
    button: (summary) => (summary?.changed === 0 ? "No empty columns" : counted("Remove", summary, "empty column", "empty columns")),
  },
  {
    id: "even-out-rows",
    kind: "table",
    group: "Clean up",
    label: "Even Out Rows",
    undo: "Even Out Rows",
    op: () => ({ kind: "even-out-rows" }),
    button: (summary) => (summary?.changed === 0 ? "No short rows" : counted("Pad", summary, "short row", "short rows")),
  },
  {
    id: "change-case",
    kind: "table",
    group: "Clean up",
    label: "Change Case…",
    undo: "Change Case",
    settings: [
      { key: "column", label: "Column", type: "column", initial: 0 },
      {
        key: "case",
        label: "Change to",
        type: "choice",
        options: [
          { value: "upper", label: "UPPER" },
          { value: "lower", label: "lower" },
          { value: "title", label: "Title" },
        ],
        initial: "upper",
      },
    ],
    op: (settings, context) => ({
      kind: "change-case",
      header: headerOf(context),
      column: columnOf(settings.column),
      case: (["upper", "lower", "title"].includes(String(settings.case)) ? settings.case : "upper") as TextCase,
    }),
    button: (summary) => (summary?.changed === 0 ? "Nothing to change" : counted("Change", summary, "cell", "cells")),
  },
  {
    id: "sort-rows",
    kind: "table",
    group: "Reshape",
    label: "Sort…",
    undo: "Sort",
    settings: [{ key: "keys", label: "Sort by", type: "sort-keys", initial: [{ column: 0, descending: false }] }],
    op: (settings, context) => ({ kind: "sort-rows", header: headerOf(context), keys: sortKeysOf(settings.keys) }),
    button: (summary) => (summary?.changed === 0 ? "Already in order" : "Sort rows"),
  },
  {
    id: "filter-rows",
    kind: "table",
    group: "Reshape",
    label: "Filter Rows…",
    undo: "Filter Rows",
    settings: [
      {
        key: "keep",
        label: "Rows to",
        type: "choice",
        options: [
          { value: "keep", label: "Keep" },
          { value: "remove", label: "Remove" },
        ],
        initial: "keep",
      },
      { key: "column", label: "Where column", type: "column", initial: 0 },
      {
        key: "test",
        label: "Is",
        type: "choice",
        options: [
          { value: "contains", label: "Contains" },
          { value: "equals", label: "Equals" },
          { value: "starts-with", label: "Starts with" },
          { value: "is-empty", label: "Empty" },
        ],
        initial: "contains",
      },
      { key: "value", label: "Text", type: "text", placeholder: "Text to look for", initial: "", when: (settings) => settings.test !== "is-empty" },
      { key: "ignoreCase", label: "Ignore upper and lower case", type: "checkbox", initial: true, when: (settings) => settings.test !== "is-empty" },
    ],
    op: (settings, context) => ({
      kind: "filter-rows",
      header: headerOf(context),
      column: columnOf(settings.column),
      test: (["contains", "equals", "starts-with", "is-empty"].includes(String(settings.test)) ? settings.test : "contains") as TextTest,
      value: String(settings.value ?? ""),
      keep: settings.keep !== "remove",
      ignore_case: settings.ignoreCase !== false,
    }),
    button: (summary) => (summary?.changed === 0 ? "No rows to remove" : counted("Remove", summary, "row", "rows")),
  },
  {
    id: "split-column",
    kind: "table",
    group: "Reshape",
    label: "Split Column…",
    undo: "Split Column",
    settings: [
      { key: "column", label: "Column", type: "column", initial: 0 },
      { key: "delimiter", label: "Split on", type: "text", placeholder: "For example , or ; or a space", initial: "," },
    ],
    op: (settings, context) => ({
      kind: "split-column",
      header: headerOf(context),
      column: columnOf(settings.column),
      delimiter: String(settings.delimiter ?? ""),
    }),
    button: (summary) => (summary?.changed === 0 ? "No values to split" : counted("Split", summary, "value", "values")),
  },
  {
    id: "join-columns",
    kind: "table",
    group: "Reshape",
    label: "Join Columns…",
    undo: "Join Columns",
    settings: [
      { key: "columns", label: "Columns to join", type: "columns", initial: [0, 1] },
      { key: "separator", label: "Put between them", type: "text", placeholder: "For example a space", initial: " " },
    ],
    op: (settings, context) => ({
      kind: "join-columns",
      header: headerOf(context),
      columns: columnsOf(settings.columns),
      separator: String(settings.separator ?? ""),
    }),
    button: (summary) => (summary?.changed === 0 ? "Nothing to join" : "Join columns"),
  },
  {
    id: "transpose",
    kind: "table",
    group: "Reshape",
    label: "Transpose",
    undo: "Transpose",
    op: () => ({ kind: "transpose" }),
    button: () => "Transpose",
  },
  {
    id: "convert",
    kind: "table",
    group: "Convert",
    label: "Convert to…",
    undo: "Convert",
    mode: "convert",
    settings: [
      {
        key: "format",
        label: "Format",
        type: "choice",
        options: CONVERT_FORMATS.map(([value, label]) => ({ value, label })),
        initial: "xlsx",
      },
      { key: "typed", label: "Write numbers as numbers", type: "checkbox", initial: true, when: (settings) => ["json", "sql", "xlsx"].includes(String(settings.format)) },
      { key: "tableName", label: "Table name", type: "text", placeholder: "Named after the file", initial: "", when: (settings) => settings.format === "sql" },
      { key: "createTable", label: "Start with a CREATE TABLE statement", type: "checkbox", initial: true, when: (settings) => settings.format === "sql" },
    ],
    convert: (settings, context) => ({
      format: (CONVERT_FORMATS.some(([value]) => value === settings.format) ? settings.format : "xlsx") as ConvertFormat,
      options: {
        header: headerOf(context),
        typed: settings.typed !== false,
        table_name: String(settings.tableName ?? "").trim(),
        create_table: settings.createTable !== false,
        title: context?.title ?? "",
      },
    }),
    button: (_summary, settings) => `Convert to ${formatLabel(settings?.format)}`,
  },
  {
    id: "inspect-columns",
    kind: "table",
    group: "Inspect",
    label: "Inspect Columns…",
    undo: "Inspect Columns",
    mode: "inspect",
    button: () => "Close",
  },
  {
    id: "sort-lines",
    kind: "text",
    group: "Lines",
    label: "Sort Lines…",
    undo: "Sort Lines",
    settings: [
      {
        key: "order",
        label: "Order",
        type: "choice",
        options: [
          { value: "asc", label: "A to Z" },
          { value: "desc", label: "Z to A" },
        ],
        initial: "asc",
      },
      { key: "ignoreCase", label: "Ignore upper and lower case", type: "checkbox", initial: true },
    ],
    op: (settings) => ({ kind: "sort-lines", descending: settings.order === "desc", ignore_case: settings.ignoreCase !== false }),
    button: (summary) => (summary?.changed === 0 ? "Already in order" : "Sort lines"),
  },
  {
    id: "remove-trailing-spaces",
    kind: "text",
    group: "Lines",
    label: "Remove Trailing Spaces",
    undo: "Remove Trailing Spaces",
    op: () => ({ kind: "remove-trailing-spaces" }),
    button: (summary) => (summary?.changed === 0 ? "No trailing spaces" : "Remove trailing spaces"),
  },
];

/** Transform menu ids by workspace kind, in menu order. */
export const TRANSFORM_IDS: Record<string, string[]> = {
  table: TRANSFORMS.filter((item) => item.kind === "table").map((item) => item.id),
  text: TRANSFORMS.filter((item) => item.kind === "text").map((item) => item.id),
};

export function transformById(id: string): TransformDef | undefined {
  return TRANSFORMS.find((item) => item.id === id);
}

export function transformsFor(kind: string | undefined): TransformDef[] {
  return TRANSFORMS.filter((item) => item.kind === kind);
}

/** The settings a transform starts with. */
export function initialSettings(def: TransformDef, preset: TransformSettings = {}): TransformSettings {
  const settings: TransformSettings = Object.fromEntries((def.settings ?? []).map((setting) => [setting.key, setting.initial]));
  for (const [key, value] of Object.entries(preset)) if (key in settings) settings[key] = value;
  return settings;
}

/** Items without settings run at once; the rest, and Inspect, open a panel first. */
export function needsPanel(def: TransformDef): boolean {
  return !!def.settings?.length || def.mode === "inspect";
}

/**
 * Menu items grouped with separators between groups, for the desk window menu, the native
 * shell tab and context menus.
 */
export function transformMenu<T>(
  kind: string | undefined,
  item: (def: TransformDef) => T,
  separator: () => T,
): T[] {
  const out: T[] = [];
  let group = "";
  for (const def of transformsFor(kind)) {
    if (group && def.group !== group) out.push(separator());
    group = def.group;
    out.push(item(def));
  }
  return out;
}
