// What each workspace can do with the file it has open. The native menu bar, the File
// panel, the desk window menus, context menus, shortcuts and enabled states are built from
// this one record, so a command is enabled exactly when it works. See docs/REDESIGN.md 2.2
// and 2.6.

import { TRANSFORM_IDS, transformsFor } from "./transforms.ts";

/**
 * How ⌘S behaves:
 * - "in-place": writes the edits back into the open file, same name and format;
 * - "export-only": the format can be read but not written back, so ⌘S opens Export…;
 * - "none": read-only, Save is unavailable.
 */
export type SaveMode = "in-place" | "export-only" | "none";

export interface ExportFormat {
  /** File extension without the dot. */
  ext: string;
  /** Name shown in the Export sheet. */
  label: string;
}

export interface ToolCommand {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  run: () => void;
}

export interface WorkspaceCapabilities {
  save: SaveMode;
  saveCopy: boolean;
  export: { formats: ExportFormat[] } | null;
  print: boolean;
  revert: boolean;
  find: boolean;
  zoom: boolean;
  /** Filled in by the live workspace. */
  undo: { label: string } | null;
  redo: { label: string } | null;
  edited: boolean;
  tools: ToolCommand[];
  /** Transform menu ids (docs/REDESIGN.md 9); see transforms.ts. */
  transforms: string[];
}

/**
 * The Tools menu commands each workspace runs, by id (docs/REDESIGN.md 1.1). The native
 * menu bar's Tools menu has one item per id and enables the ones listed for the focused
 * window's kind.
 */
export const TOOL_IDS: Record<string, string[]> = {
  pdf: ["rotate-left", "rotate-right", "delete-pages", "insert-pages", "extract-page", "split", "compress"],
  archive: ["extract", "extract-to"],
  image: ["rotate-left", "rotate-right", "resize", "crop", "flip-horizontal", "flip-vertical", "compress", "strip-metadata"],
};

/** Tools menu labels by id; src-tauri/src/menu.rs TOOL_ITEMS uses the same words. */
export const TOOL_LABELS: Record<string, string> = {
  "rotate-left": "Rotate Left",
  "rotate-right": "Rotate Right",
  "delete-pages": "Delete Pages",
  "insert-pages": "Insert Pages from File…",
  "extract-page": "Extract Pages…",
  split: "Split into Pages…",
  compress: "Compress…",
  resize: "Adjust Size…",
  crop: "Crop…",
  "strip-metadata": "Strip Metadata",
  "flip-horizontal": "Flip Horizontal",
  "flip-vertical": "Flip Vertical",
  extract: "Extract All",
  "extract-to": "Extract To…",
};

/**
 * Tools menu icons by id (docs/VISUAL_AUDIT.md 2.11 §1). Only ids whose glyph means the
 * command; the rest get a spacer. The desk window menus and the native shell both read it.
 */
export const TOOL_ICONS: Record<string, string> = {
  "rotate-left": "arrow-counter-clockwise",
  "rotate-right": "rotate",
  "flip-horizontal": "flip-horizontal",
  "flip-vertical": "flip-vertical",
  "insert-pages": "file-plus",
  split: "split",
  compress: "compress",
  resize: "resize",
  crop: "crop",
  "delete-pages": "trash",
  extract: "box-arrow-up",
};

/** Tools menu order and groups by kind; "|" marks a separator (2.11 §4). */
export const TOOL_LAYOUT: Record<string, string[]> = {
  pdf: ["rotate-left", "rotate-right", "|", "insert-pages", "extract-page", "split", "compress", "|", "delete-pages"],
  image: ["rotate-left", "rotate-right", "flip-horizontal", "flip-vertical", "|", "resize", "crop", "|", "compress", "strip-metadata"],
  archive: ["extract", "extract-to"],
};

/** Tool ids that lose data, drawn in the danger colour. */
export const DANGER_TOOLS = new Set(["delete-pages"]);

/**
 * The Tools menu rows for a kind, in TOOL_LAYOUT order with separators, keeping only `tools`
 * (the ids that apply). Shared by DeskWindow and the native shell's Tools tab.
 */
export function toolMenu<T>(kind: string | undefined, tools: string[], item: (id: string) => T, separator: () => T): T[] {
  const layout = TOOL_LAYOUT[kind ?? ""] ?? [];
  const order = [...layout, ...tools.filter((id) => !layout.includes(id))];
  const rows: (T | null)[] = [];
  for (const id of order) {
    if (id === "|") {
      if (rows.length && rows[rows.length - 1] !== null) rows.push(null);
      continue;
    }
    if (tools.includes(id)) rows.push(item(id));
  }
  if (rows[rows.length - 1] === null) rows.pop();
  return rows.map((row) => (row === null ? separator() : row));
}

/** What a toast or result offers next, such as Open or Show in Finder. */
export interface ToastAction {
  label: string;
  run: () => void;
}

const IMAGE_WRITABLE = new Set(["png", "jpg", "jpeg", "webp", "bmp", "tiff", "tif", "gif", "ico", "avif"]);
const MEDIA_WRITABLE = new Set(["mp4", "mov", "m4v", "webm", "mkv", "mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "gif"]);
const TEXT_TABLE_INPLACE = new Set(["csv", "tsv"]);

const IMAGE_EXPORTS: ExportFormat[] = [
  { ext: "jpg", label: "JPEG" },
  { ext: "png", label: "PNG" },
  { ext: "webp", label: "WebP" },
  { ext: "avif", label: "AVIF" },
  { ext: "tiff", label: "TIFF" },
];
const MEDIA_EXPORTS: ExportFormat[] = [
  { ext: "mp4", label: "MP4" },
  { ext: "mov", label: "MOV" },
  { ext: "m4a", label: "M4A" },
  { ext: "mp3", label: "MP3" },
  { ext: "wav", label: "WAV" },
  { ext: "flac", label: "FLAC" },
  { ext: "gif", label: "GIF" },
];

function base(): WorkspaceCapabilities {
  return {
    save: "none",
    saveCopy: false,
    export: null,
    print: false,
    revert: false,
    find: false,
    zoom: false,
    undo: null,
    redo: null,
    edited: false,
    tools: [],
    transforms: [],
  };
}

/**
 * The static part of a workspace's capabilities: what its kind and format allow, before
 * any live state (edits, undo history, tools) is added.
 */
export function capabilitiesFor(kind: string, ext = ""): WorkspaceCapabilities {
  const format = ext.toLowerCase().replace(/^\./, "");
  const caps = base();
  switch (kind) {
    case "text":
      return { ...caps, save: "in-place", saveCopy: true, export: null, print: true, revert: true, find: true, zoom: true, transforms: transformsFor("text", format).map((def) => def.id) };
    case "table":
      return {
        ...caps,
        save: TEXT_TABLE_INPLACE.has(format) ? "in-place" : "export-only",
        saveCopy: TEXT_TABLE_INPLACE.has(format),
        export: { formats: [{ ext: "csv", label: "CSV" }] },
        print: true,
        revert: true,
        find: true,
        zoom: true,
        transforms: TRANSFORM_IDS.table,
      };
    case "pdf":
      return {
        ...caps,
        save: "in-place",
        saveCopy: true,
        export: {
          formats: [
            { ext: "pdf", label: "PDF" },
            { ext: "png", label: "PNG" },
            { ext: "jpg", label: "JPEG" },
            { ext: "txt", label: "Plain text" },
          ],
        },
        print: true,
        revert: true,
        find: true,
        zoom: true,
      };
    case "image":
      return {
        ...caps,
        save: IMAGE_WRITABLE.has(format) ? "in-place" : "export-only",
        saveCopy: IMAGE_WRITABLE.has(format),
        export: { formats: IMAGE_EXPORTS },
        print: true,
        revert: true,
        zoom: true,
      };
    case "media":
      return {
        ...caps,
        save: MEDIA_WRITABLE.has(format) ? "in-place" : "export-only",
        saveCopy: MEDIA_WRITABLE.has(format),
        export: { formats: MEDIA_EXPORTS },
        revert: true,
      };
    case "document":
      return { ...caps, export: { formats: [{ ext: "txt", label: "Plain text" }] }, print: true, find: true, zoom: true };
    case "font":
    case "archive":
    case "batch":
      return caps;
    case "generator":
      return { ...caps, save: "export-only", export: { formats: [{ ext: "pdf", label: "PDF" }] }, print: true };
    default:
      return caps;
  }
}
