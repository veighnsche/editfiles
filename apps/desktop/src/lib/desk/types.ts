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
  src?: string;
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
}

export interface Point {
  x: number;
  y: number;
}

export interface Prefs {
  wallpaper: string;
  theme: "light" | "dark";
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

export interface MenuItem {
  label?: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  action?: () => void;
}
