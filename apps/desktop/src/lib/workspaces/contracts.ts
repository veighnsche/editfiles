import type { JobOptions } from "./jobs";
import type { ColumnStats, CombineOp, CombinePreview, ConvertFormat, PickedTable, TableFormat, TableOp, TextFormatId, TextOp, TextProblem, TextSaveFormat, TextTarget, TransformSummary, WriteOptions } from "./transforms";

export interface TableDoc {
  id: string;
  name: string;
  ext: string;
}

export interface TableSheet {
  name: string;
  rows: string[][];
  truncated: boolean;
  /** Every data record in the file (not just the preview), when the host knows it. */
  rowCount?: number;
  /** Every column in the widest record, when the host knows it. */
  columnCount?: number;
  /**
   * The full rows a transform produced, by the host's id, when `rows` shows only their
   * first part. Null or missing: `rows` was loaded from the source file.
   */
  base?: string | null;
}

/** Run a transform on the whole of one sheet (docs/REDESIGN.md 9.2). */
export interface TableTransformRequest {
  sheet: number;
  /** The sheet's preview with its edits. */
  rows: string[][];
  /** The preview leaves rows or columns out, so the host merges `rows` with `base` or the source. */
  truncated: boolean;
  base: string | null;
  op: TableOp;
  /** Report what would change without keeping a new base. */
  dryRun?: boolean;
}

/** Convert to… (docs/REDESIGN.md 9.2): write the whole sheet as a new file. */
export interface TableConvertRequest {
  sheet: number;
  rows: string[][];
  truncated: boolean;
  base: string | null;
  format: ConvertFormat;
  options: WriteOptions;
  /** The new file's suggested name, such as "people.json". */
  name: string;
}

/** Combine (docs/REDESIGN.md 9.3): append, merge or split, writing new files. */
export interface TableCombineRequest {
  sheet: number;
  rows: string[][];
  truncated: boolean;
  base: string | null;
  header: boolean;
  /** Ids of the picked files, from pickTables. */
  files: string[];
  op: CombineOp;
}

/** One sheet of a workbook being saved as XLSX. */
export interface WorkbookSheetRequest {
  name: string;
  rows: string[][];
  /** Set when the sheet was only partly loaded. */
  sheet?: number;
  base?: string | null;
}

export interface TableTransformResult {
  /** The first 200 rows and 30 columns of the result. */
  rows: string[][];
  truncated: boolean;
  /** The id of the kept full result when `truncated`, otherwise null. */
  base: string | null;
  summary: TransformSummary;
}

export interface TableData {
  format: string;
  sheets: TableSheet[];
}

export interface TableWorking {
  sheets: TableSheet[];
  activeSheet: number;
  format: string;
  delimiter: string;
}

/** A context-menu row, the same shape as MenuItem in src/lib/menu.ts (docs/VISUAL_AUDIT.md 2.11). */
export interface WorkspaceMenuItem {
  label?: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  action?: () => void;
  /** A one-level submenu. */
  items?: WorkspaceMenuItem[];
  /** Draws a check in the icon column. */
  checked?: boolean;
  role?: "checkbox" | "radio";
}

export interface TableHost {
  readTable(): Promise<TableData>;
  /** Open a large file as a session (an index built as a job). Phase 3 implements it. */
  open?(options?: JobOptions): Promise<TableData>;
  /** `count` rows from row `from` (0-based) of the open sheet, for a virtual grid. */
  rows?(from: number, count: number): Promise<string[][]>;
  /** Save the edited cells ("row:column" to its new value) by streaming the source into a new file. Resolves false when cancelled. */
  savePatch?(patch: Record<string, string>, options?: JobOptions): Promise<boolean>;
  /** Whole-table sort, filter or dedupe through DuckDB, with progress and Cancel. */
  duckdbTransform?(op: TableOp, options?: JobOptions): Promise<{ rows: string[][]; totalRows: number; summary: TransformSummary }>;
  /** Release a large-table session when the window closes. */
  close?(): Promise<void>;
  loadWorking(): Promise<TableWorking | null>;
  saveWorking(working: TableWorking): Promise<void>;
  /** Called synchronously on every edit, before the debounced saveWorking. */
  noteChange?(working: TableWorking): void;
  /**
   * Save `rows` as CSV. `sheet` is set when that sheet was only partly loaded: the host then
   * merges the edits with every row and column of the source that was not loaded.
   * Resolves false when the user cancelled.
   */
  exportCsv(rows: string[][], delimiter: string, suggestedName: string, sheet?: number, base?: string | null): Promise<boolean | void>;
  /**
   * Export every sheet as its own CSV, named "<file> <sheet>.csv". `sheet` is set on
   * sheets that were only partly loaded. Native asks for a folder; web adds them to Files.
   */
  exportAllCsv?(sheets: { name: string; rows: string[][]; sheet?: number; base?: string | null }[]): Promise<boolean | void>;
  /**
   * Save the edits into the open file (native CSV/TSV) or confirm they are kept (web).
   * Resolves true when saved. `sheet` is set when that sheet was only partly loaded, and
   * `base` when a transform's full rows stand in for the source.
   */
  save?(rows: string[][], delimiter: string, sheet?: number, base?: string | null, options?: JobOptions): Promise<boolean>;
  /** Run a Transform menu item on the whole sheet. */
  transform?(request: TableTransformRequest, options?: JobOptions): Promise<TableTransformResult>;
  /**
   * Convert to…: write the whole sheet as a new file. Native asks where; the web adds it to
   * Files. The open document is not changed. Resolves false when the user cancelled.
   */
  convert?(request: TableConvertRequest, options?: JobOptions): Promise<boolean>;
  /** The start of what `convert` would write for `rows`, for the panel. Text formats only. */
  convertPreview?(rows: string[][], format: TableFormat, options: WriteOptions): Promise<string>;
  /** Stats for each column of the whole sheet, for the Inspect panel. */
  columnStats?(request: { sheet: number; rows: string[][]; truncated: boolean; base: string | null; header: boolean; decimalComma: boolean }): Promise<ColumnStats[]>;
  /**
   * Save a workbook (XLSX, XLS, ODS) as values-only XLSX: in place for XLSX, as a new XLSX
   * file otherwise. Resolves true when the open file itself was saved.
   */
  saveWorkbook?(sheets: WorkbookSheetRequest[], options: WriteOptions, job?: JobOptions): Promise<boolean>;
  /** Ask a yes-or-no question. */
  ask?(message: string, okLabel: string): Promise<boolean>;
  /** Pick other spreadsheets for Append or Merge. Resolves an empty list when cancelled. */
  pickTables?(multiple: boolean): Promise<PickedTable[]>;
  /** A Combine dry run on the whole sheet and the picked files. */
  combinePreview?(request: TableCombineRequest): Promise<CombinePreview>;
  /**
   * Run a Combine job and write its new files: native asks where for one file and makes a
   * folder next to the original for several; the web adds them to Files. The open document
   * is not changed. Resolves false when the user cancelled.
   */
  combine?(request: TableCombineRequest, options?: JobOptions): Promise<boolean>;
  /** Drop every edit: restore the opened version on disk if it was saved in place. */
  revert?(): Promise<void>;
  notify(message: string): void;
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
}

export interface TextDoc {
  id: string;
  name: string;
  ext: string;
}

export interface TextHost {
  readText(): Promise<string>;
  loadWorking(): Promise<string | null>;
  saveWorking(text: string): Promise<void>;
  /** Called synchronously on every edit, before the debounced saveWorking. */
  noteChange?(text: string): void;
  saveCopy(text: string, suggestedName: string, options?: JobOptions): Promise<void>;
  /** Save the edits into the open file (native) or confirm they are kept (web). */
  save?(text: string, options?: JobOptions): Promise<boolean>;
  /** Drop every edit: restore the opened version on disk if it was saved in place. */
  revert?(): Promise<void>;
  notify(message: string): void;
  copyText?(text: string): Promise<boolean>;
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
  /** The file's encoding and line endings, which Save keeps. */
  describeText?(): Promise<{ encoding: string; lineEnding: "LF" | "CRLF" }>;
  /** Run a Transform menu item on `text` (the whole file or the selected lines). */
  transformText?(text: string, op: TextOp): Promise<{ text: string; summary: TransformSummary }>;
  /** How Save and Save a Copy write the file from now on: UTF-8, LF or CRLF. Empty keeps the file's own. */
  setSaveFormat?(format: TextSaveFormat): void;
  /** Validate: the first problem in a JSON, NDJSON, YAML or XML file, or null. */
  validateText?(text: string, format: TextFormatId): Promise<TextProblem | null>;
  /** The start of what Convert to… writes, for the panel. Not for PDF. */
  convertTextPreview?(text: string, from: TextFormatId, to: TextTarget, title: string): Promise<string>;
  /**
   * Convert to…: write the text as a new file in another format. Native asks where; the web
   * adds it to Files. The open document is not changed. Resolves false when cancelled.
   */
  convertText?(request: { text: string; from: TextFormatId; to: TextTarget; name: string; title: string }): Promise<boolean>;
  /** The Markdown preview's HTML. */
  markdownHtml?(text: string): Promise<string>;
  /** Open an external http(s) or mailto link from a preview in the system browser. */
  openUrl?(url: string): Promise<void>;
  /**
   * Open a file too large to edit as one string: build a line index as a job and describe
   * the file. The workspace then reads it with `lines` and `search`. Phase 3 implements it.
   */
  openLarge?(options?: JobOptions): Promise<{ bytes: number; lines: number; encoding: string; lineEnding: "LF" | "CRLF"; readOnly: boolean }>;
  /** Release a large-text session when the window closes. */
  closeLarge?(): Promise<void>;
  /** `count` lines from line `from` (0-based) of a file opened with `openLarge`. */
  lines?(from: number, count: number): Promise<string[]>;
  /** Every line that contains `query`, as a job. `line` is 0-based. */
  search?(query: string, options?: JobOptions): Promise<{ line: number; preview: string }[]>;
}

export interface FontDoc {
  id: string;
  name: string;
  ext: string;
  size: number | string;
}

export interface FontHost {
  fontUrl(): Promise<string>;
  releaseUrl?(url: string): void;
  /** Native: copy the font into the user's font folder; resolves to a message. */
  install?(): Promise<string>;
  /** Native: show the font file in Finder, under this label. */
  reveal?(): Promise<void>;
  revealLabel?: string;
  /** Web: download the font file. */
  download?(): Promise<void>;
  notify(message: string): void;
  /** Show a context menu (docs/VISUAL_AUDIT.md 2.11 §6); without it the canvas has none. */
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
}

export interface DocumentDoc {
  id: string;
  name: string;
  ext: string;
}

export interface DocumentHost {
  /** Read only the document's text parts. Progress and Cancel are optional. */
  readText(options?: JobOptions): Promise<string>;
  /** Native: open the file with its default app (Pages, Word, Keynote…). */
  openExternally?(): Promise<void>;
  /** Native: show the file in Finder, under this label. */
  reveal?(): Promise<void>;
  revealLabel?: string;
  /** Write the text as a plain-text file (native: asks where; web: adds it to Files). */
  exportText(text: string): Promise<void>;
  /** Web: download the original file. */
  download?(): Promise<void>;
  notify(message: string): void;
  /** Show a context menu (docs/VISUAL_AUDIT.md 2.11 §6); without it the canvas has none. */
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
}

export interface ArchiveDoc {
  id: string;
  name: string;
  ext: string;
  size?: number;
}

export interface ArchiveEntry {
  name: string;
  size: number;
  is_dir: boolean;
}

export interface ArchiveData {
  format: string;
  entries: ArchiveEntry[];
  truncated: boolean;
  /** Every entry in the archive, when the host counted them without listing them all. */
  total?: number;
}


export interface ArchiveHost {
  list(): Promise<ArchiveData>;
  /** One page of a long listing; `total` is the number of entries in the archive. */
  listPage?(offset: number, count: number): Promise<{ entries: ArchiveEntry[]; total: number }>;
  /**
   * Extract `only` these entries (folders include what's inside), or everything. Without
   * `ask`, native writes a folder named after the archive next to it and the web adds the
   * files to Files; with `ask`, the user chooses where. `signal` stops it and `onProgress`
   * reports it. Returns a status line.
   */
  extract(options?: { only?: string[]; ask?: boolean } & JobOptions): Promise<string>;
  /** Double-click: extract one entry to a temporary place and open it. */
  openEntry?(name: string): Promise<void>;
  saveCopy(): Promise<void>;
  /** Show a context menu (docs/VISUAL_AUDIT.md 2.11 §6); without it the canvas has none. */
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
}

export interface ImageDoc {
  id: string;
  name: string;
  ext: string;
  size: number | string;
  width?: number;
  height?: number;
}

export interface ImageSnapshot {
  /** Preview URL shown in the workspace. */
  ref: string;
  /** Host handle for saving this snapshot. */
  saveRef: string;
  /** Original file handle, when the preview had to be rasterized. */
  originalRef?: string;
  width: number;
  height: number;
  /** Display format, e.g. PNG or HEIC. */
  format: string;
  /** Working extension used for saving. */
  ext: string;
  bytes: number;
  note?: string;
}

export type ImageEdit =
  | {
      kind: "resize";
      mode: "pixels" | "percent";
      width: number;
      height: number;
      percent: number;
      lock: boolean;
    }
  | { kind: "crop"; x: number; y: number; width: number; height: number }
  | { kind: "rotate"; turns: 0 | 1 | 2 | 3; flipX?: boolean; flipY?: boolean }
  | { kind: "encode"; format: string; quality: number }
  /** Same format, smaller: palette PNG, or JPEG/WebP/AVIF at `quality`. */
  | { kind: "compress"; quality: number };

export interface ImageHost {
  /** Open the preview. The host may read the header first and decode a bounded preview. */
  open(options?: JobOptions): Promise<ImageSnapshot>;
  edit(base: ImageSnapshot, edit: ImageEdit, options?: JobOptions): Promise<ImageSnapshot | null>;
  /** The byte size `edit` would produce, without changing the image (Compress's estimate). */
  estimate?(base: ImageSnapshot, edit: ImageEdit): Promise<number>;
  stripMetadata(base: ImageSnapshot, options?: JobOptions): Promise<ImageSnapshot | null>;
  saveCopy(snapshot: ImageSnapshot, suggestedName: string): Promise<void>;
  /** Export…: write `snapshot` in another format as a new file; the open image is unchanged. */
  exportCopy?(snapshot: ImageSnapshot, edit: Extract<ImageEdit, { kind: "encode" }>, suggestedName: string): Promise<void>;
  /** Save the image into the open file (native) or confirm it is kept (web). */
  save?(snapshot: ImageSnapshot): Promise<boolean>;
  /** Restore the opened version on disk if it was saved in place. */
  revert?(): Promise<void>;
  copyImage?(snapshot: ImageSnapshot): Promise<boolean>;
  notify(message: string): void;
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
  dispose?(): void;
}

export interface PdfDoc {
  id: string;
  name: string;
  ext: string;
  size: number | string;
  pages?: number;
}

export interface PdfSource {
  name: string;
  bytes: Uint8Array;
}

/** One page edit a host can apply to the open document by itself (no bytes over the boundary). */
export interface PdfPageOp {
  kind: "rotate" | "delete" | "move" | "insert" | "undo" | "redo";
  /** 1-based pages the edit applies to (rotate, delete). */
  pages?: number[];
  /** Clockwise degrees: 90, 180 or 270 (rotate). */
  degrees?: number;
  /** 1-based page to move (move). */
  from?: number;
  /** 1-based position after the edit: the moved page, or the first inserted page (move, insert). */
  to?: number;
  /** The file whose pages are inserted: a source from pickSources, or a host path (insert). */
  source?: PdfSource | string;
}

export interface PdfHost {
  readBytes(): Promise<Uint8Array>;
  /**
   * Where the viewer reads the document: a URL it can range-load, or a Blob. Without it the
   * viewer falls back to `readBytes`.
   */
  openSource?(options?: JobOptions): Promise<{ url: string } | { blob: Blob }>;
  /** Apply a page edit inside the host and resolve the page count after it. */
  applyOp?(op: PdfPageOp, options?: JobOptions): Promise<{ pages: number }>;
  /** Save the host's current version (native version files) without sending bytes. */
  saveCurrent?(options?: JobOptions): Promise<boolean>;
  /** Print the real file with the system print panel (native). */
  printFile?(title?: string, options?: JobOptions): Promise<void>;
  /**
   * Ask where a file will be written before the work starts. Resolves null when the user
   * cancels, which is silent because nothing has started.
   */
  chooseDestination?(suggestedName: string): Promise<string | null>;
  saveCopy(): Promise<void>;
  /** Save a generated file and return its saved name. */
  saveFile(name: string, bytes: Uint8Array, options?: JobOptions): Promise<string>;
  /** Save several generated files and return a short summary name. */
  saveFiles(files: PdfSource[], options?: JobOptions): Promise<string>;
  savePageImage?(name: string, bytes: Uint8Array): Promise<boolean | void>;
  pickSources(): Promise<PdfSource[]>;
  print?(images: string[], title: string): Promise<void>;
  notify(message: string): void;
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
  isActive?(): boolean;
  limits?: {
    /** Largest file the viewer opens (range-loaded on the web). */
    maxBytes?: number;
    /** Largest file an edit may load whole; defaults to maxBytes. */
    maxEditBytes?: number;
    maxPages?: number;
    printPages?: number;
  };
  initialPage?: number;
  initialZoom?: number;
  onView?(page: number, zoom: number): void;
  onPages?(pages: number): void;
  /**
   * Page edits (rotate, delete, reorder, insert) change the open document. Save writes the
   * edited bytes back: in place on native, into this browser on the web. Resolves true when saved.
   */
  save?(bytes: Uint8Array, options?: JobOptions): Promise<boolean>;
  /** Drop every page edit: restore the opened version (on disk, or in this browser). */
  revert?(): Promise<void>;
  /** Edits kept from an earlier session (web), or null. */
  loadWorking?(): Promise<Uint8Array | null>;
  /** Keep the edited document between sessions (web). Called after each edit. */
  saveWorking?(bytes: Uint8Array | null): Promise<void>;
  /** Whether the open document differs from the saved file, and what Undo and Redo would do. */
  onHistory?(state: { edited: boolean; undo: string | null; redo: string | null }): void;
  /** The busy line ("Rotating pages…", or "" when idle), for a host that draws its own footer. */
  onStatus?(text: string): void;
}
