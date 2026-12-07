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
  | { kind: "remove-trailing-spaces" }
  | { kind: "remove-duplicate-lines"; ignore_case: boolean }
  | { kind: "remove-empty-lines" }
  | { kind: "reverse-lines" }
  | { kind: "shuffle-lines"; seed: number }
  | { kind: "number-lines"; style: "dot" | "paren" | "colon" | "tab" | "padded"; start: number }
  | { kind: "change-case"; case: "upper" | "lower" | "title" | "slug" }
  | { kind: "tabs-to-spaces"; width: number }
  | { kind: "spaces-to-tabs"; width: number }
  | { kind: "remove-invisible"; zero_width: boolean; non_breaking: boolean; soft_hyphens: boolean }
  | { kind: "base64-encode" }
  | { kind: "base64-decode" }
  | { kind: "url-encode" }
  | { kind: "url-decode" }
  | { kind: "pretty-print"; format: TextFormatId; indent: string }
  | { kind: "minify"; format: TextFormatId };

/** Structured text formats (core-text DataFormat). */
export type TextFormatId = "json" | "ndjson" | "yaml" | "xml" | "csv" | "markdown" | "html";
/** What the text Convert to… writes. */
export type TextTarget = TextFormatId | "pdf";

/** The first problem Validate found, 1-based. */
export interface TextProblem {
  message: string;
  line: number;
  column: number;
}

const TEXT_FORMATS: Record<string, TextFormatId> = {
  json: "json", geojson: "json", ndjson: "ndjson", jsonl: "ndjson", yaml: "yaml", yml: "yaml", xml: "xml", md: "markdown", markdown: "markdown",
};

/** The structured format a file extension stands for, if any. */
export function textFormatFor(ext: string): TextFormatId | null {
  return TEXT_FORMATS[ext.toLowerCase().replace(/^\./, "")] ?? null;
}

/** Text Convert to… targets by source format: value, label, file extension. */
export const TEXT_CONVERSIONS: Partial<Record<TextFormatId, [TextTarget, string, string][]>> = {
  json: [["csv", "CSV", "csv"], ["yaml", "YAML", "yaml"]],
  ndjson: [["csv", "CSV", "csv"], ["json", "JSON", "json"]],
  yaml: [["json", "JSON", "json"]],
  markdown: [["html", "HTML page", "html"], ["pdf", "PDF", "pdf"]],
};

/** How Save writes a text file: its encoding and line endings. */
export interface TextSaveFormat {
  /** Write UTF-8 whatever the file used before. */
  utf8?: boolean;
  lineEnding?: "LF" | "CRLF";
}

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

/** One Combine job (core-table CombineOp). The open sheet is always the first table. */
export type CombineOp =
  | { kind: "append"; source_column: boolean }
  | { kind: "merge"; key: number; other_key: number; how: "inner" | "left" | "full" }
  | { kind: "split"; by: "column" | "rows"; column: number; every: number };

/** A Combine dry run: each new file's name, first rows and row count (core-table CombinePreview). */
export interface CombinePreview {
  outputs: { name: string; rows: string[][]; count: number }[];
  message: string;
  /** Things to check first, such as columns one file has and another lacks. */
  notes: string[];
  extension: string;
}

/** A file picked for Append or Merge: an id the host knows it by, its name and column names. */
export interface PickedTable {
  id: string;
  name: string;
  columns: string[];
}

/** What a transform did, as the crates report it. */
export interface TransformSummary {
  changed: number;
  /** "Removed 14 empty rows", or a "nothing to change" line when `changed` is 0. */
  message: string;
}

export type TransformKind = "table" | "text";

export type TransformSettingValue = boolean | string | number | number[] | string[] | SortKey[];

export interface TransformSetting {
  key: string;
  label: string;
  /**
   * checkbox and choice (radio buttons); column picks one column of the sheet, columns
   * several, sort-keys an ordered list of columns each A to Z or Z to A; text is a field.
   * files picks other files (their ids; `multiple` for more than one) and other-column one
   * column of the first picked file.
   */
  type: "checkbox" | "choice" | "column" | "columns" | "sort-keys" | "text" | "files" | "other-column";
  /** For "files": more than one file. */
  multiple?: boolean;
  /** For "choice": the options, value first. */
  options?: { value: string; label: string }[];
  /** For "choice": options that depend on the file's extension, such as Convert to… targets. */
  optionsFor?: (ext: string) => { value: string; label: string }[];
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
  /** The file's extension, for text items that depend on its format. */
  ext?: string;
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
  /**
   * The menu group, such as "Clean up" or "Order lines": a separator goes between groups.
   * Inside a submenu it groups the submenu's rows. It is also the item's hint in Search.
   */
  group: string;
  /**
   * The Title Case submenu the item sits in, such as "Change Case" (docs/VISUAL_AUDIT.md 2.11).
   * "Lines" items are inline unless the file has two or more Structured items.
   */
  submenu?: string;
  /** The menu label. An ellipsis means the Transform panel opens first. */
  label: string;
  /** The verb an Undo step is named after: "Undo Trim Spaces". */
  undo: string;
  settings?: TransformSetting[];
  /**
   * edit (the default) changes the open document; convert writes a new file (9.2);
   * inspect only reads it (the column stats panel); combine reads other files and writes
   * new ones (Append, Merge, Split).
   */
  mode?: "edit" | "convert" | "inspect" | "combine" | "format" | "validate";
  /** Text items for some formats only (JSON, YAML…); the rest are offered for every text file. */
  formats?: TextFormatId[];
  /**
   * Text edits: "lines" (the default) works on the whole lines the selection touches;
   * "selection" on exactly what is selected. Both use the whole file when nothing is.
   */
  range?: "lines" | "selection" | "file";
  /** For "format": how Save writes the file from now on (Convert to UTF-8, LF or CRLF). */
  saveFormat?: TextSaveFormat;
  /** For edits: the spec sent to the crates. */
  op?(settings: TransformSettings, context?: TransformContext): TableOp | TextOp;
  /** For conversions: the format and the writer's options. */
  convert?(settings: TransformSettings, context?: TransformContext): { format: ConvertFormat; options: WriteOptions };
  /** For Combine: the job sent to the crates. */
  combine?(settings: TransformSettings): CombineOp;
  /** The panel's button, named after the job, from a dry run's summary. */
  button(summary: TransformSummary | null, settings?: TransformSettings): string;
}

const headerOf = (context?: TransformContext) => context?.header ?? true;
const columnOf = (value: TransformSettingValue | undefined) => Math.max(0, Math.floor(Number(value) || 0));
const columnsOf = (value: TransformSettingValue | undefined) =>
  Array.isArray(value) ? (value as unknown[]).filter((item): item is number => typeof item === "number") : [];
const filesOf = (value: TransformSettingValue | undefined) =>
  Array.isArray(value) ? (value as unknown[]).filter((item): item is string => typeof item === "string") : [];
const sortKeysOf = (value: TransformSettingValue | undefined): SortKey[] =>
  Array.isArray(value)
    ? (value as unknown[]).flatMap((item) =>
        item && typeof item === "object" && "column" in item
          ? [{ column: columnOf((item as SortKey).column), descending: (item as SortKey).descending === true }]
          : [],
      )
    : [];

const TAB_WIDTHS = ["2", "4", "8"].map((value) => ({ value, label: value }));

/** "Trim 1,204 cells", "Trim 1 cell", or "Trim cells" before the count is known. */
function counted(verb: string, summary: TransformSummary | null, one: string, many: string): string {
  if (!summary) return `${verb} ${many}`;
  return summary.changed === 1 ? `${verb} 1 ${one}` : `${verb} ${summary.changed.toLocaleString("en-US")} ${many}`;
}

const DEFS: TransformDef[] = [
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
    label: "Sort Rows…",
    undo: "Sort Rows",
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
    group: "New files",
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
    id: "append-files",
    kind: "table",
    group: "New files",
    label: "Append Files…",
    undo: "Append Files",
    mode: "combine",
    settings: [
      { key: "files", label: "Files to add below this one", type: "files", multiple: true, initial: [] },
      { key: "sourceColumn", label: "Add a column with each row's file name", type: "checkbox", initial: false },
    ],
    combine: (settings) => ({ kind: "append", source_column: settings.sourceColumn === true }),
    button: (_summary, settings) => {
      const count = filesOf(settings?.files).length;
      return count ? `Append ${count === 1 ? "1 file" : `${count} files`}` : "Choose files to append";
    },
  },
  {
    id: "merge-file",
    kind: "table",
    group: "New files",
    label: "Merge with File…",
    undo: "Merge with File",
    mode: "combine",
    settings: [
      { key: "files", label: "File to merge with", type: "files", initial: [] },
      { key: "key", label: "Match rows on", type: "column", initial: 0 },
      { key: "otherKey", label: "Matching column in the other file", type: "other-column", initial: 0 },
      {
        key: "how",
        label: "Keep",
        type: "choice",
        options: [
          { value: "left", label: "Every row of this file" },
          { value: "inner", label: "Only rows in both files" },
          { value: "full", label: "Every row of both files" },
        ],
        initial: "left",
      },
    ],
    combine: (settings) => ({
      kind: "merge",
      key: columnOf(settings.key),
      other_key: columnOf(settings.otherKey),
      how: (["inner", "left", "full"].includes(String(settings.how)) ? settings.how : "left") as "inner" | "left" | "full",
    }),
    button: (_summary, settings) => (filesOf(settings?.files).length ? "Merge files" : "Choose a file to merge"),
  },
  {
    id: "split-file",
    kind: "table",
    group: "New files",
    label: "Split File…",
    undo: "Split File",
    mode: "combine",
    settings: [
      {
        key: "by",
        label: "Split",
        type: "choice",
        options: [
          { value: "column", label: "By the values in a column" },
          { value: "rows", label: "Every so many rows" },
        ],
        initial: "column",
      },
      { key: "column", label: "Column", type: "column", initial: 0, when: (settings) => settings.by !== "rows" },
      { key: "every", label: "Rows in each file", type: "text", placeholder: "1000", initial: "1000", when: (settings) => settings.by === "rows" },
    ],
    combine: (settings) => ({
      kind: "split",
      by: settings.by === "rows" ? "rows" : "column",
      column: columnOf(settings.column),
      every: Math.max(0, Math.floor(Number(String(settings.every ?? "").replace(/[,\s]/g, "")) || 0)),
    }),
    button: (summary) => (summary && summary.changed > 1 ? `Split into ${summary.changed.toLocaleString("en-US")} files` : "Split file"),
  },
  {
    id: "inspect-columns",
    kind: "table",
    group: "Clean up",
    label: "Inspect Columns…",
    undo: "Inspect Columns",
    mode: "inspect",
    button: () => "Close",
  },
  {
    id: "sort-lines",
    kind: "text",
    group: "Order lines",
    submenu: "Lines",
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
    id: "remove-duplicate-lines",
    kind: "text",
    group: "Remove lines",
    submenu: "Lines",
    label: "Remove Duplicate Lines…",
    undo: "Remove Duplicate Lines",
    settings: [{ key: "ignoreCase", label: "Ignore upper and lower case", type: "checkbox", initial: false }],
    op: (settings) => ({ kind: "remove-duplicate-lines", ignore_case: settings.ignoreCase === true }),
    button: (summary) => (summary?.changed === 0 ? "No duplicate lines" : counted("Remove", summary, "duplicate line", "duplicate lines")),
  },
  {
    id: "reverse-lines",
    kind: "text",
    group: "Order lines",
    submenu: "Lines",
    label: "Reverse Lines",
    undo: "Reverse Lines",
    op: () => ({ kind: "reverse-lines" }),
    button: () => "Reverse lines",
  },
  {
    id: "shuffle-lines",
    kind: "text",
    group: "Order lines",
    submenu: "Lines",
    label: "Shuffle Lines",
    undo: "Shuffle Lines",
    op: () => ({ kind: "shuffle-lines", seed: Math.floor(Math.random() * 2 ** 32) }),
    button: () => "Shuffle lines",
  },
  {
    id: "number-lines",
    kind: "text",
    group: "Order lines",
    submenu: "Lines",
    label: "Number Lines…",
    undo: "Number Lines",
    settings: [
      {
        key: "style",
        label: "Format",
        type: "choice",
        options: [
          { value: "dot", label: "1. " },
          { value: "paren", label: "1) " },
          { value: "colon", label: "1: " },
          { value: "padded", label: "001 " },
          { value: "tab", label: "1 and a tab" },
        ],
        initial: "dot",
      },
      { key: "start", label: "Start at", type: "text", placeholder: "1", initial: "1" },
    ],
    op: (settings) => ({
      kind: "number-lines",
      style: (["dot", "paren", "colon", "tab", "padded"].includes(String(settings.style)) ? settings.style : "dot") as "dot",
      start: Math.max(0, Math.floor(Number(String(settings.start ?? "1").replace(/[,\s]/g, "")) || 0)),
    }),
    button: (summary) => counted("Number", summary, "line", "lines"),
  },
  {
    id: "remove-trailing-spaces",
    kind: "text",
    group: "Remove lines",
    submenu: "Lines",
    label: "Remove Trailing Spaces",
    undo: "Remove Trailing Spaces",
    op: () => ({ kind: "remove-trailing-spaces" }),
    button: (summary) => (summary?.changed === 0 ? "No trailing spaces" : "Remove trailing spaces"),
  },
  {
    id: "remove-empty-lines",
    kind: "text",
    group: "Remove lines",
    submenu: "Lines",
    label: "Remove Empty Lines",
    undo: "Remove Empty Lines",
    op: () => ({ kind: "remove-empty-lines" }),
    button: (summary) => (summary?.changed === 0 ? "No empty lines" : "Remove empty lines"),
  },
  ...(
    [
      ["upper-case", "UPPERCASE", "upper"],
      ["lower-case", "lowercase", "lower"],
      ["title-case", "Title Case", "title"],
      ["slug-case", "Make Slug", "slug"],
    ] as const
  ).map(([id, label, value]): TransformDef => ({
    id,
    kind: "text",
    group: "Change case",
    submenu: "Change Case",
    label,
    undo: label === "Make Slug" ? "Make Slug" : `Change to ${label}`,
    range: "selection",
    op: () => ({ kind: "change-case", case: value }),
    button: () => label,
  })),
  {
    id: "tabs-to-spaces",
    kind: "text",
    group: "Spaces and characters",
    submenu: "Spaces and Characters",
    label: "Tabs to Spaces…",
    undo: "Tabs to Spaces",
    settings: [{ key: "width", label: "Tab width", type: "choice", options: TAB_WIDTHS, initial: "4" }],
    op: (settings) => ({ kind: "tabs-to-spaces", width: Number(settings.width) || 4 }),
    button: (summary) => (summary?.changed === 0 ? "No tabs" : "Replace tabs"),
  },
  {
    id: "spaces-to-tabs",
    kind: "text",
    group: "Spaces and characters",
    submenu: "Spaces and Characters",
    label: "Spaces to Tabs…",
    undo: "Spaces to Tabs",
    settings: [{ key: "width", label: "Spaces per tab", type: "choice", options: TAB_WIDTHS, initial: "4" }],
    op: (settings) => ({ kind: "spaces-to-tabs", width: Number(settings.width) || 4 }),
    button: (summary) => (summary?.changed === 0 ? "No indents to change" : "Indent with tabs"),
  },
  {
    id: "remove-invisible",
    kind: "text",
    group: "Spaces and characters",
    submenu: "Spaces and Characters",
    label: "Remove Invisible Characters…",
    undo: "Remove Invisible Characters",
    range: "selection",
    settings: [
      { key: "zeroWidth", label: "Zero-width characters and the byte order mark", type: "checkbox", initial: true },
      { key: "nonBreaking", label: "Non-breaking spaces (become spaces)", type: "checkbox", initial: true },
      { key: "softHyphens", label: "Soft hyphens", type: "checkbox", initial: true },
    ],
    op: (settings) => ({
      kind: "remove-invisible",
      zero_width: settings.zeroWidth !== false,
      non_breaking: settings.nonBreaking !== false,
      soft_hyphens: settings.softHyphens !== false,
    }),
    button: (summary) => (summary?.changed === 0 ? "No invisible characters" : counted("Fix", summary, "character", "characters")),
  },
  ...(
    [
      ["base64-encode", "Encode as Base64", "Encode as Base64"],
      ["base64-decode", "Decode Base64", "Decode Base64"],
      ["url-encode", "URL-Encode", "URL-Encode"],
      ["url-decode", "URL-Decode", "URL-Decode"],
    ] as const
  ).map(([id, label, undo]): TransformDef => ({
    id,
    kind: "text",
    group: id.startsWith("base64") ? "Base64" : "URL",
    submenu: "Encode and Decode",
    label,
    undo,
    range: "selection",
    op: () => ({ kind: id }),
    button: () => label,
  })),
  {
    id: "pretty-print",
    kind: "text",
    group: "Structured",
    label: "Pretty-Print…",
    undo: "Pretty-Print",
    formats: ["json", "xml"],
    range: "file",
    settings: [
      {
        key: "indent",
        label: "Indent with",
        type: "choice",
        options: [
          { value: "2", label: "2 spaces" },
          { value: "4", label: "4 spaces" },
          { value: "tab", label: "Tabs" },
        ],
        initial: "2",
      },
    ],
    op: (settings, context) => ({ kind: "pretty-print", format: textFormatFor(context?.ext ?? "") ?? "json", indent: String(settings.indent ?? "2") }),
    button: (summary) => (summary?.changed === 0 ? "Already laid out" : "Pretty-print"),
  },
  {
    id: "minify",
    kind: "text",
    group: "Structured",
    label: "Minify",
    undo: "Minify",
    formats: ["json", "ndjson", "xml"],
    range: "file",
    op: (_settings, context) => ({ kind: "minify", format: textFormatFor(context?.ext ?? "") ?? "json" }),
    button: () => "Minify",
  },
  {
    id: "validate",
    kind: "text",
    group: "Structured",
    label: "Validate",
    undo: "Validate",
    formats: ["json", "ndjson", "yaml", "xml"],
    mode: "validate",
    button: () => "Validate",
  },
  {
    id: "convert-text",
    kind: "text",
    group: "Structured",
    label: "Convert to…",
    undo: "Convert",
    formats: ["json", "ndjson", "yaml", "markdown"],
    mode: "convert",
    settings: [
      {
        key: "format",
        label: "Format",
        type: "choice",
        optionsFor: (ext) => (TEXT_CONVERSIONS[textFormatFor(ext) ?? "json"] ?? []).map(([value, label]) => ({ value, label })),
        initial: "",
      },
    ],
    button: (_summary, settings) => {
      const label = Object.values(TEXT_CONVERSIONS).flat().find((item) => item?.[0] === settings?.format)?.[1];
      return label ? `Convert to ${label.replace(" page", "")}` : "Convert";
    },
  },
  {
    id: "convert-utf8",
    kind: "text",
    group: "Encoding",
    submenu: "Line Endings and UTF-8",
    label: "Convert to UTF-8",
    undo: "Convert to UTF-8",
    mode: "format",
    saveFormat: { utf8: true },
    button: () => "Convert to UTF-8",
  },
  {
    id: "line-endings-lf",
    kind: "text",
    group: "Line endings",
    submenu: "Line Endings and UTF-8",
    label: "Use LF Line Endings",
    undo: "Use LF Line Endings",
    mode: "format",
    saveFormat: { lineEnding: "LF" },
    button: () => "Use LF",
  },
  {
    id: "line-endings-crlf",
    kind: "text",
    group: "Line endings",
    submenu: "Line Endings and UTF-8",
    label: "Use CRLF Line Endings",
    undo: "Use CRLF Line Endings",
    mode: "format",
    saveFormat: { lineEnding: "CRLF" },
    button: () => "Use CRLF",
  },
];

/**
 * Menu order (docs/VISUAL_AUDIT.md 2.11). Spreadsheet: look, then clean up; sort and reshape;
 * the jobs that write new files. Text: the structured items, the line items, then the
 * submenus. The native menu (menu.rs TRANSFORM_ITEMS) lists the same ids in the same order.
 */
const MENU_ORDER = [
  "inspect-columns", "trim-spaces", "remove-empty-rows", "remove-duplicate-rows", "remove-empty-columns", "even-out-rows", "change-case",
  "sort-rows", "filter-rows", "split-column", "join-columns", "transpose",
  "convert", "append-files", "merge-file", "split-file",
  "pretty-print", "minify", "validate", "convert-text",
  "sort-lines", "reverse-lines", "shuffle-lines", "number-lines",
  "remove-duplicate-lines", "remove-empty-lines", "remove-trailing-spaces",
  "upper-case", "lower-case", "title-case", "slug-case",
  "tabs-to-spaces", "spaces-to-tabs", "remove-invisible",
  "base64-encode", "base64-decode", "url-encode", "url-decode",
  "convert-utf8", "line-endings-lf", "line-endings-crlf",
];

export const TRANSFORMS: TransformDef[] = MENU_ORDER.map((id) => {
  const def = DEFS.find((item) => item.id === id);
  if (!def) throw new Error(`No transform ${id}`);
  return def;
});
if (TRANSFORMS.length !== DEFS.length) throw new Error("A transform is missing from MENU_ORDER");

/** Transform menu ids by workspace kind, in menu order. */
export const TRANSFORM_IDS: Record<string, string[]> = {
  table: TRANSFORMS.filter((item) => item.kind === "table").map((item) => item.id),
  text: TRANSFORMS.filter((item) => item.kind === "text").map((item) => item.id),
};

export function transformById(id: string): TransformDef | undefined {
  return TRANSFORMS.find((item) => item.id === id);
}

/** The items for a workspace kind; with `ext`, only those that fit the file's format. */
export function transformsFor(kind: string | undefined, ext?: string): TransformDef[] {
  const format = ext === undefined ? undefined : textFormatFor(ext);
  return TRANSFORMS.filter((item) => item.kind === kind && (ext === undefined || !item.formats || (format !== null && item.formats.includes(format!))));
}

/** The first Convert to… target for a text file, to start the panel on. */
export function firstOption(def: TransformDef, key: string, ext: string): string | undefined {
  return def.settings?.find((setting) => setting.key === key)?.optionsFor?.(ext)[0]?.value;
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
 * The Transform menu for a file (docs/VISUAL_AUDIT.md 2.11), for the desk window menu, the
 * native shell tab and context menus: a separator between groups, and one level of
 * submenus through `submenu`. Without `submenu` the submenus' rows come inline, each
 * submenu as its own group, as before.
 *
 * Text: with two or more Structured items (JSON, XML…) they lead and the line items go into a
 * Lines submenu; otherwise the line items lead and a single Structured item (Markdown's
 * Convert to…) heads the submenu group.
 */
export function transformMenu<T>(
  kind: string | undefined,
  item: (def: TransformDef) => T,
  separator: () => T,
  ext?: string,
  submenu?: (label: string, children: T[]) => T,
): T[] {
  const defs = transformsFor(kind, ext);
  const structured = defs.filter((def) => def.group === "Structured");
  const linesInline = structured.length < 2;
  const inline = (def: TransformDef) => !def.submenu || (def.submenu === "Lines" && linesInline);

  /** Rows with a separator wherever the group changes. */
  const grouped = (list: TransformDef[]): T[] => {
    const out: T[] = [];
    let group = "";
    for (const def of list) {
      if (group && def.group !== group) out.push(separator());
      group = def.group;
      out.push(item(def));
    }
    return out;
  };

  // Submenus in menu order, each with its rows.
  const submenus: { label: string; defs: TransformDef[] }[] = [];
  for (const def of defs) {
    if (inline(def)) continue;
    const label = def.submenu!;
    const entry = submenus.find((sub) => sub.label === label) ?? submenus[submenus.push({ label, defs: [] }) - 1];
    entry.defs.push(def);
  }

  const lead = defs.filter((def) => inline(def) && (!linesInline || def.group !== "Structured"));
  const tail = linesInline ? structured : [];
  const out = grouped(lead);
  if (!submenu) {
    // Flat: the trailing Structured item, then each submenu as a group.
    for (const list of [tail, ...submenus.map((sub) => sub.defs)]) {
      if (!list.length) continue;
      if (out.length) out.push(separator());
      out.push(...grouped(list));
    }
    return out;
  }
  if ((tail.length || submenus.length) && out.length) out.push(separator());
  out.push(...tail.map(item));
  for (const sub of submenus) out.push(submenu(sub.label, grouped(sub.defs)));
  return out;
}
