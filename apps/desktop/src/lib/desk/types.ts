export type DocKind = "pdf" | "table" | "image" | "text" | "document" | "archive" | "media" | "font";
export type PageKind = "welcome" | "files" | "download" | "generator" | "batch";
export type WinKind = "doc" | "page";

export interface Doc {
  id: string;
  name: string;
  kind: DocKind;
  ext: string;
  size: number;
  source: "sample" | "imported";
  /** Where an imported file came from, for the Files tags. Older records have none. */
  origin?: "imported" | "created" | "batch";
  /** When the file was last opened in a window, for "Last opened" sorting. */
  openedAt?: number;
  src?: string;
  /** Chromium: the file on disk, kept as a handle so no copy is made. */
  link?: FileSystemFileHandle;
  /** Where the stored bytes live when it is not `id` (a staged restore). */
  blobKey?: string;
  /** Safari/Firefox: too big to copy, available until this tab is reloaded. */
  sessionOnly?: boolean;
  pages?: number;
  width?: number;
  height?: number;
  createdAt: number;
  updatedAt: number;
}

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DeskWin {
  id: string;
  docId: string;
  kind: WinKind;
  page?: PageKind;
  title: string;
  docKind?: DocKind;
  bounds: Bounds;
  minimized: boolean;
  maximized: boolean;
  restoreBounds?: Bounds;
  z: number;
  pdfPage?: number;
  pdfZoom?: number;
  /** The template a Templates window opened on. */
  templateMode?: string;
  /** Files a Batch window opened with, as "doc:<id>" refs. */
  batchSeed?: string[];
}

export interface Point {
  x: number;
  y: number;
}

export interface Prefs {
  wallpaper: string;
  /** The theme in use, resolved from `appearance`. */
  theme: "light" | "dark";
  /** What the user chose in Settings: follow the system, or always light or dark. */
  appearance: "system" | "light" | "dark";
  welcomeSeen: boolean;
}

export interface Workspace {
  version: 1;
  windows: DeskWin[];
  icons: Record<string, Point>;
  activeId: string | null;
  savedAt: number;
}

export interface CommandItem {
  label: string;
  hint?: string;
  icon?: string;
  run: () => void;
}

export type { MenuItem } from "../menu";
