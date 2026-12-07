export interface TableDoc {
  id: string;
  name: string;
  ext: string;
}

export interface TableSheet {
  name: string;
  rows: string[][];
  truncated: boolean;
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

export interface WorkspaceMenuItem {
  label?: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  action?: () => void;
}

export interface TableHost {
  readTable(): Promise<TableData>;
  loadWorking(): Promise<TableWorking | null>;
  saveWorking(working: TableWorking): Promise<void>;
  /** Called synchronously on every edit, before the debounced saveWorking. */
  noteChange?(working: TableWorking): void;
  /**
   * Save `rows` as CSV. `sheet` is set when that sheet was only partly loaded: the host then
   * merges the edits with every row and column of the source that was not loaded.
   * Resolves false when the user cancelled.
   */
  exportCsv(rows: string[][], delimiter: string, suggestedName: string, sheet?: number): Promise<boolean | void>;
  /**
   * Export every sheet as its own CSV, named "<file> <sheet>.csv". `sheet` is set on
   * sheets that were only partly loaded. Native asks for a folder; web adds them to Files.
   */
  exportAllCsv?(sheets: { name: string; rows: string[][]; sheet?: number }[]): Promise<boolean | void>;
  /**
   * Save the edits into the open file (native CSV/TSV) or confirm they are kept (web).
   * Resolves true when saved. `sheet` is set when that sheet was only partly loaded.
   */
  save?(rows: string[][], delimiter: string, sheet?: number): Promise<boolean>;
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
  saveCopy(text: string, suggestedName: string): Promise<void>;
  /** Save the edits into the open file (native) or confirm they are kept (web). */
  save?(text: string): Promise<boolean>;
  /** Drop every edit: restore the opened version on disk if it was saved in place. */
  revert?(): Promise<void>;
  notify(message: string): void;
  copyText?(text: string): Promise<boolean>;
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
  /** The file's encoding and line endings, which Save keeps. */
  describeText?(): Promise<{ encoding: string; lineEnding: "LF" | "CRLF" }>;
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
}

export interface DocumentDoc {
  id: string;
  name: string;
  ext: string;
}

export interface DocumentHost {
  readText(): Promise<string>;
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
}


export interface ArchiveHost {
  list(): Promise<ArchiveData>;
  /**
   * Extract `only` these entries (folders include what's inside), or everything. Without
   * `ask`, native writes a folder named after the archive next to it and the web adds the
   * files to Files; with `ask`, the user chooses where. Returns a status line.
   */
  extract(options?: { only?: string[]; ask?: boolean }): Promise<string>;
  /** Double-click: extract one entry to a temporary place and open it. */
  openEntry?(name: string): Promise<void>;
  saveCopy(): Promise<void>;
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
  open(): Promise<ImageSnapshot>;
  edit(base: ImageSnapshot, edit: ImageEdit): Promise<ImageSnapshot | null>;
  /** The byte size `edit` would produce, without changing the image (Compress's estimate). */
  estimate?(base: ImageSnapshot, edit: ImageEdit): Promise<number>;
  stripMetadata(base: ImageSnapshot): Promise<ImageSnapshot | null>;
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

export interface PdfHost {
  readBytes(): Promise<Uint8Array>;
  saveCopy(): Promise<void>;
  /** Save a generated file and return its saved name. */
  saveFile(name: string, bytes: Uint8Array): Promise<string>;
  /** Save several generated files and return a short summary name. */
  saveFiles(files: PdfSource[]): Promise<string>;
  savePageImage?(name: string, bytes: Uint8Array): Promise<boolean | void>;
  pickSources(): Promise<PdfSource[]>;
  print?(images: string[], title: string): Promise<void>;
  notify(message: string): void;
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
  isActive?(): boolean;
  limits?: {
    maxBytes?: number;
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
  save?(bytes: Uint8Array): Promise<boolean>;
  /** Drop every page edit: restore the opened version (on disk, or in this browser). */
  revert?(): Promise<void>;
  /** Edits kept from an earlier session (web), or null. */
  loadWorking?(): Promise<Uint8Array | null>;
  /** Keep the edited document between sessions (web). Called after each edit. */
  saveWorking?(bytes: Uint8Array | null): Promise<void>;
  /** Whether the open document differs from the saved file, and what Undo and Redo would do. */
  onHistory?(state: { edited: boolean; undo: string | null; redo: string | null }): void;
}
