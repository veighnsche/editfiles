// The words EditFiles uses for its features and actions, shared by the native shell, the
// browser desk, the workspaces and Help. See docs/REDESIGN.md, section 4.
//
// Rule: a word never means two things, and a thing never has two words. Add a term here
// before using it in UI copy, and add the words it replaces to RETIRED.

/** Places and features. */
export const PLACES = {
  home: "Home",
  desktop: "Desktop",
  files: "Files",
  recentFiles: "Recent files",
  newChooser: "New",
  templates: "Templates",
  batch: "Batch",
  /** The menu of clean-ups and conversions for spreadsheets and text (docs/REDESIGN.md 9). */
  transform: "Transform",
  search: "Search",
  help: "Help",
  settings: "Settings",
} as const;

/** User-facing workspace names, keyed by internal kind. */
export const WORKSPACE_NAMES = {
  pdf: "PDF",
  image: "Image",
  media: "Video & audio",
  table: "Spreadsheet",
  text: "Text",
  document: "Document",
  font: "Font",
  archive: "Archive",
  batch: "Batch",
  generator: "Templates",
} as const;

export type WorkspaceKind = keyof typeof WORKSPACE_NAMES;

export function workspaceName(kind: string | undefined): string {
  return kind && kind in WORKSPACE_NAMES ? WORKSPACE_NAMES[kind as WorkspaceKind] : "File";
}

/**
 * Actions: command labels for menus and buttons, in Title Case (docs/VISUAL_AUDIT.md 2.11 §8).
 * An ellipsis means a dialog or chooser follows.
 */
export const ACTIONS = {
  new: "New…",
  newFromClipboard: "New from Clipboard",
  open: "Open…",
  openFile: "Open",
  save: "Save",
  saveCopy: "Save a Copy…",
  export: "Export…",
  download: "Download",
  downloadOriginal: "Download Original",
  revert: "Revert to Original",
  print: "Print…",
  rename: "Rename…",
  duplicate: "Duplicate",
  getInfo: "Get Info",
  showInFinder: "Show in Finder",
  openInDefaultApp: "Open in Default App",
  showInFiles: "Show in Files",
  addToDesktop: "Add to Desktop",
  removeFromDesktop: "Remove from Desktop",
  deleteFromEditFiles: "Delete from EditFiles…",
  combinePdfs: "Combine PDFs…",
  compressFiles: "Compress Files…",
  batch: "Batch…",
  extract: "Extract All",
  extractTo: "Extract To…",
  closeWindow: "Close Window",
  undo: "Undo",
  redo: "Redo",
  find: "Find…",
  findReplace: "Find and Replace…",
  goToLine: "Go to Line…",
  copyAllText: "Copy All Text",
  copyImage: "Copy Image",
  copyTable: "Copy Table",
  cancel: "Cancel",
  backUp: "Back Up Workspace…",
  restore: "Restore from Backup…",
} as const;

/** Words about a file's size, shared by Help and the size messages (docs/LARGE_FILES_PLAN.md 4.1). */
export const SIZE = {
  readOnly: "Read-only",
  desktopApp: "the desktop app",
} as const;

export const APPEARANCE = {
  label: "Appearance",
  system: "Match system",
  light: "Light",
  dark: "Dark",
} as const;

/** The Appearance choices as menu rows, in Title Case; Settings keeps APPEARANCE's radio labels. */
export const APPEARANCE_MENU = {
  system: "Match System",
  light: APPEARANCE.light,
  dark: APPEARANCE.dark,
} as const;

/** "Budget copy.csv": the suggested name for Save a Copy. `ext` overrides the extension. */
export function copyName(name: string, ext?: string): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = ext ?? (dot > 0 ? name.slice(dot + 1) : "");
  return extension ? `${stem} copy.${extension}` : `${stem} copy`;
}

/** "Budget.csv" from "Budget.xlsx" and "csv": the suggested name for Export. */
export function exportName(name: string, ext: string): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return `${stem}.${ext}`;
}

/** "Undo Crop", "Redo Rotate", or the bare verb when there is nothing to name. */
export function undoLabel(kind: "undo" | "redo", action?: string | null): string {
  const verb = kind === "undo" ? ACTIONS.undo : ACTIONS.redo;
  return action ? `${verb} ${action}` : verb;
}

/** The word for revealing a written file on this platform. */
export function revealLabel(platform: string): string {
  if (platform === "macos") return ACTIONS.showInFinder;
  if (platform === "windows") return "Show in File Explorer";
  return "Show in folder";
}

/**
 * Words and phrases that UI copy must no longer use, with what replaces them. Matching is
 * case-sensitive and whole-phrase, so "Save a copy" is retired while "Save a Copy…" is not.
 */
export const RETIRED: Record<string, string> = {
  "Save an edited copy": ACTIONS.save,
  "Save a copy": ACTIONS.saveCopy,
  "Save an exact copy": ACTIONS.saveCopy,
  "Export a copy": ACTIONS.export,
  "Export a trimmed copy": ACTIONS.export,
  "Export trimmed copy": ACTIONS.export,
  "Save sheet as CSV": ACTIONS.export,
  "Save the document": ACTIONS.save,
  "Create a document": ACTIONS.new,
  "Search tools": PLACES.search,
  "Switch appearance": APPEARANCE.label,
  "Close file": ACTIONS.closeWindow,
  "Close this window": ACTIONS.closeWindow,
  "Close current window": ACTIONS.closeWindow,
  "Open files": PLACES.files,
  "Export workspace backup": ACTIONS.backUp,
  "Import workspace backup": ACTIONS.restore,
  "Batch process files": ACTIONS.batch,
  "Generator": PLACES.templates,
  "Inspector": WORKSPACE_NAMES.document,
  "Canvas": WORKSPACE_NAMES.image,
  // One size message, generated by limits.ts (docs/LARGE_FILES_PLAN.md 4.1).
  "import limit": "size limit",
  "preview limit": "size limit",
  "browser limit": "size limit",
  // Transform items are named after the job, in plain words (docs/REDESIGN.md 9).
  "Beautify": "Pretty-Print",
  "Prettify": "Pretty-Print",
  "Dedupe": "Remove Duplicate Rows",
  "Deduplicate": "Remove Duplicate Rows",
  "Clean data": PLACES.transform,
};

/** Retired phrases found in `text`, matched as whole words. */
export function retiredPhrasesIn(text: string): string[] {
  return Object.keys(RETIRED).filter((phrase) => {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^A-Za-z])${escaped}($|[^A-Za-z])`).test(text);
  });
}
