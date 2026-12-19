import { derived, get, writable } from "svelte/store";
import { browser } from "$app/environment";
import type { Bounds, DeskWin, Doc, DocKind, PageKind, Point, Prefs } from "./types";
import { WALLPAPERS, DEFAULT_WALLPAPER } from "./sponsors";
import {
  listDocs, listWorking, saveDoc, saveDocBlob, saveDocBlobStreamed, loadWorkspace, saveWorkspace, removeDoc, removeWorking,
  setStorageWritable, isStorageWritable, NOT_WRITER_MESSAGE, requestPersistentStorage, storageEstimate,
  keepSessionFile, forgetSessionFile, cleanStaging, StorageWriteError,
} from "./storage";
import { cancelledMessage, storageMessage } from "../limits";
import { formatCount } from "../format";
import { isJobCancelled, reportProgress, type JobOptions } from "../workspaces/jobs";
import { kindForFileName } from "./fileTypes";
import { looksLikeTextBytes } from "../workspaces/text/textFormat";
import { initEdited, setEdited } from "./edited";
import { deskModeFor, REF_DESK } from "./layout";
import { reportError, trackEvent } from "./telemetry";

const PREFS_KEY = "ef-desk-prefs";
const SAMPLE_DOCS: Doc[] = [
  {
    id: "sample-invoice",
    name: "Invoice-March.pdf",
    kind: "pdf",
    ext: "pdf",
    size: 28035,
    source: "sample",
    src: "/desk-assets/files/invoice-march.pdf",
    pages: 3,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: "sample-budget",
    name: "Budget.csv",
    kind: "table",
    ext: "csv",
    size: 2497,
    source: "sample",
    src: "/desk-assets/files/budget.csv",
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: "sample-photo",
    name: "Workspace.png",
    kind: "image",
    ext: "png",
    size: 39448,
    source: "sample",
    src: "/desk-assets/files/workspace.png",
    width: 1200,
    height: 800,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: "sample-notes",
    name: "Notes.md",
    kind: "text",
    ext: "md",
    size: 171,
    source: "sample",
    src: "/desk-assets/files/notes.md",
    createdAt: 0,
    updatedAt: 0,
  },
];

const PAGE_SIZES: Record<PageKind, Bounds> = {
  welcome: { x: 0, y: 0, w: 680, h: 560 },
  files: { x: 0, y: 0, w: 820, h: 600 },
  download: { x: 0, y: 0, w: 760, h: 650 },
  generator: { x: 0, y: 0, w: 900, h: 720 },
  batch: { x: 0, y: 0, w: 960, h: 750 },
};

const DOC_SIZES: Record<DocKind, { w: number; h: number }> = {
  pdf: { w: 900, h: 700 },
  table: { w: 900, h: 650 },
  image: { w: 900, h: 680 },
  text: { w: 820, h: 640 },
  document: { w: 820, h: 640 },
  archive: { w: 900, h: 650 },
  media: { w: 960, h: 720 },
  font: { w: 820, h: 620 },
};

export const docs = writable<Doc[]>(SAMPLE_DOCS);
export const windows = writable<DeskWin[]>([]);
export const icons = writable<Record<string, Point>>({});
export const activeId = writable<string | null>(null);
export const prefs = writable<Prefs>(defaultPrefs());
export const booted = writable(false);
export const deskMetrics = writable({ w: 1024, h: 768 });
/** wide, compact or phone, from the desk area's size (docs/VISUAL_AUDIT.md 2.1). Stored nowhere. */
export const deskMode = derived(deskMetrics, ({ w, h }) => deskModeFor(w, h));

let cascade = 0;
let saveTimer: number | undefined;

function systemTheme(): "light" | "dark" {
  return browser && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function resolveTheme(appearance: Prefs["appearance"]): "light" | "dark" {
  return appearance === "system" ? systemTheme() : appearance;
}

function defaultPrefs(): Prefs {
  if (!browser) return { wallpaper: DEFAULT_WALLPAPER, theme: "light", appearance: "system", welcomeSeen: false };
  const stored = localStorage.getItem(PREFS_KEY);
  if (stored) {
    try {
      const parsed = JSON.parse(stored) as Partial<Prefs>;
      // Older prefs kept only a theme, which was an explicit choice.
      const appearance: Prefs["appearance"] =
        parsed.appearance === "system" || parsed.appearance === "light" || parsed.appearance === "dark"
          ? parsed.appearance
          : parsed.theme === "dark" || parsed.theme === "light"
            ? parsed.theme
            : "system";
      return {
        wallpaper: WALLPAPERS.some((w) => w.id === parsed.wallpaper) ? parsed.wallpaper! : DEFAULT_WALLPAPER,
        theme: resolveTheme(appearance),
        appearance,
        welcomeSeen: parsed.welcomeSeen === true,
      };
    } catch {
      /* fall through */
    }
  }
  return { wallpaper: DEFAULT_WALLPAPER, theme: systemTheme(), appearance: "system", welcomeSeen: false };
}

export function applyTheme(theme: "light" | "dark") {
  if (!browser) return;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#1b2125" : "#f4f2ed");
}

export function setPrefs(next: Partial<Prefs>) {
  const merged = { ...get(prefs), ...next };
  const value = { ...merged, theme: resolveTheme(merged.appearance) };
  prefs.set(value);
  applyTheme(value.theme);
  if (browser) {
    localStorage.setItem(PREFS_KEY, JSON.stringify(value));
    if (value.appearance === "system") localStorage.removeItem("ef-theme");
    else localStorage.setItem("ef-theme", value.appearance);
  }
}

/** Settings > Appearance: Match system, Light or Dark. */
export function setAppearance(appearance: Prefs["appearance"]) {
  setPrefs({ appearance });
  trackEvent("theme_change", appearance);
}

/** Follow the system theme while Appearance is Match system. */
export function followSystemTheme(): () => void {
  if (!browser) return () => undefined;
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (get(prefs).appearance === "system") setPrefs({});
  };
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function setWallpaper(wallpaper: string) {
  setPrefs({ wallpaper });
  trackEvent("wallpaper_change", wallpaper);
}

export function markWelcomeSeen() {
  if (!get(prefs).welcomeSeen) setPrefs({ welcomeSeen: true });
}

export function createId(prefix: string): string {
  const random = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`;
}

function nextZ(): number {
  return Math.max(0, ...get(windows).map((win) => win.z)) + 1;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Windows opened outside wide mode get natural bounds, sized for a desktop-sized desk. */
function referenceDesk(deskW: number, deskH: number): { w: number; h: number } {
  if (deskModeFor(deskW, deskH) === "wide") return { w: deskW, h: deskH };
  return { w: Math.max(deskW, REF_DESK.w), h: Math.max(deskH, REF_DESK.h) };
}

/** The left edge of the free area right of the desktop shortcuts and icons. */
function freeAreaLeft(): number {
  const right = Object.values(get(icons)).reduce((edge, point) => Math.max(edge, point.x + 88), 102);
  return right + 16;
}

/**
 * New windows open in the free area right of the icon grid, clamped to the desk with
 * 16px margins (docs/VISUAL_AUDIT.md 2.1 option b, 2.10).
 */
function placeBounds(size: { w: number; h: number }, offset: number, deskW: number, deskH: number): Bounds {
  const desk = referenceDesk(deskW, deskH);
  const left = freeAreaLeft();
  // Shrink a little rather than slide over the icons, as long as the free area is roomy.
  const free = desk.w - left - 16;
  const fitted = free >= Math.min(size.w, 640) ? Math.min(size.w, free) : size.w;
  const w = Math.min(fitted, Math.max(288, desk.w - 32));
  const h = Math.min(size.h, Math.max(300, desk.h - 32));
  return {
    x: clamp(left + offset, 16, Math.max(16, desk.w - w - 16)),
    y: clamp(24 + offset, 16, Math.max(16, desk.h - h - 16)),
    w,
    h,
  };
}

function pageBounds(page: PageKind, deskW: number, deskH: number): Bounds {
  return placeBounds(PAGE_SIZES[page], 0, deskW, deskH);
}

function docBounds(kind: DocKind, deskW: number, deskH: number): Bounds {
  const offset = (cascade++ % 6) * 28;
  return placeBounds(DOC_SIZES[kind], offset, deskW, deskH);
}

/** Page windows opened this session, waiting to fit their height to their content once. */
const pendingFit = new Set<string>();

/** True once for a page window that was just opened: it may shrink to its content height. */
export function takeFit(id: string): boolean {
  return pendingFit.delete(id);
}

export function focusWindow(id: string) {
  const list = get(windows);
  const target = list.find((win) => win.id === id);
  if (!target) return;
  const z = nextZ();
  windows.set(list.map((win) => ({ ...win, z: win.id === id ? z : win.z, minimized: win.id === id ? false : win.minimized })));
  activeId.set(id);
  saveSoon();
}

export function openDoc(docId: string, deskW: number, deskH: number): DeskWin | null {
  const doc = get(docs).find((item) => item.id === docId);
  if (!doc) return null;
  updateDocMeta(docId, { openedAt: Date.now() });
  const existing = get(windows).find((win) => win.kind === "doc" && win.docId === docId);
  if (existing) {
    focusWindow(existing.id);
    return existing;
  }
  const z = nextZ();
  const win: DeskWin = {
    id: createId("win"),
    docId,
    kind: "doc",
    title: doc.name,
    docKind: doc.kind,
    bounds: docBounds(doc.kind, deskW, deskH),
    minimized: false,
    maximized: false,
    z,
  };
  windows.update((list) => [...list, win]);
  activeId.set(win.id);
  trackEvent("file_open", doc.source === "sample" ? `sample:${doc.kind}` : doc.kind);
  saveSoon();
  return win;
}

/**
 * Open (or focus) a page window. Templates opened on a `mode` always get a window of their
 * own, so an invoice and a résumé can be made side by side.
 */
/** Fired on window to add files ("doc:<id>" refs) to an open Batch window. */
export const BATCH_ADD_EVENT = "desk:batch-add";

export function openPage(
  page: PageKind,
  deskW: number,
  deskH: number,
  options: { mode?: string; seed?: string[] } = {},
): DeskWin {
  const own = page === "generator" && !!options.mode;
  const docId = own ? `page:generator:${createId("t")}` : `page:${page}`;
  const existing = own
    ? undefined
    : get(windows).find((win) => (page === "generator" ? win.page === "generator" : win.docId === docId));
  if (existing) {
    focusWindow(existing.id);
    if (page === "batch" && options.seed?.length) {
      window.dispatchEvent(new CustomEvent(BATCH_ADD_EVENT, { detail: options.seed }));
    }
    return existing;
  }
  const titles: Record<PageKind, string> = {
    welcome: "Welcome",
    files: "Files",
    download: "Get the Mac App",
    generator: "Templates",
    batch: "Batch",
  };
  const bounds = pageBounds(page, deskW, deskH);
  // Stagger another Templates window so it doesn't hide the first.
  const others = get(windows).filter((win) => win.page === page).length;
  if (others) {
    bounds.x = Math.min(Math.max(0, deskW - bounds.w), bounds.x + 28 * others);
    bounds.y = Math.min(Math.max(0, deskH - bounds.h), bounds.y + 28 * others);
  }
  const id = createId("win");
  if (page === "welcome" || page === "files" || page === "download") pendingFit.add(id);
  const win: DeskWin = {
    id,
    docId,
    kind: "page",
    page,
    templateMode: options.mode,
    batchSeed: options.seed?.length ? options.seed : undefined,
    title: titles[page],
    bounds,
    minimized: false,
    maximized: false,
    z: nextZ(),
  };
  windows.update((list) => [...list, win]);
  activeId.set(win.id);
  trackEvent("page_open", page === "generator" && options.mode ? `generator:${options.mode}` : page);
  if (page !== "welcome") markWelcomeSeen();
  saveSoon();
  return win;
}

export function closeWindow(id: string) {
  const list = get(windows);
  const target = list.find((win) => win.id === id);
  if (!target) return;
  if (target.page === "welcome") markWelcomeSeen();
  const remaining = list.filter((win) => win.id !== id);
  windows.set(remaining);
  if (get(activeId) === id) {
    const next = remaining.filter((win) => !win.minimized).sort((a, b) => b.z - a.z)[0];
    activeId.set(next?.id ?? null);
    if (next) windows.update((items) => items.map((win) => ({ ...win, z: win.id === next.id ? nextZ() : win.z })));
  }
  saveSoon();
}

export function minimizeWindow(id: string) {
  const list = get(windows);
  const target = list.find((win) => win.id === id);
  if (!target) return;
  windows.set(list.map((win) => (win.id === id ? { ...win, minimized: true } : win)));
  if (get(activeId) === id) {
    const next = get(windows).filter((win) => !win.minimized).sort((a, b) => b.z - a.z)[0];
    activeId.set(next?.id ?? null);
    if (next) windows.update((items) => items.map((win) => ({ ...win, z: win.id === next.id ? nextZ() : win.z })));
  }
  saveSoon();
}

export function toggleMaximize(id: string, deskW: number, deskH: number) {
  windows.update((list) => list.map((win) => {
    if (win.id !== id) return win;
    if (win.maximized) {
      return { ...win, maximized: false, bounds: win.restoreBounds ?? win.bounds, restoreBounds: undefined };
    }
    return {
      ...win,
      maximized: true,
      restoreBounds: win.bounds,
      bounds: { x: 0, y: 0, w: deskW, h: deskH },
    };
  }));
  focusWindow(id);
  saveSoon();
}

export function updateWindowBounds(id: string, bounds: Bounds) {
  windows.update((list) => list.map((win) => (win.id === id ? { ...win, bounds } : win)));
  saveSoon();
}

export function updateWindowTitle(id: string, title: string) {
  const current = get(windows).find((win) => win.id === id);
  if (!current || current.title === title) return;
  windows.update((list) => list.map((win) => (win.id === id ? { ...win, title } : win)));
  saveSoon();
}

export function updateWindowView(id: string, view: { pdfPage?: number; pdfZoom?: number }) {
  windows.update((list) => list.map((win) => (win.id === id ? { ...win, ...view } : win)));
  saveSoon();
}

export function updateDocMeta(id: string, patch: Partial<Doc>) {
  docs.update((list) => list.map((doc) => (doc.id === id ? { ...doc, ...patch } : doc)));
  const doc = get(docs).find((item) => item.id === id);
  if (doc && doc.source === "imported") void saveDoc(doc);
}

export function iconSpot(
  point: Point | null,
  deskW: number,
  deskH: number,
  ignoreDocId?: string,
  existing: Record<string, Point> = get(icons),
): Point {
  const minX = 112;
  const maxX = Math.max(minX, deskW - 100);
  const maxY = Math.max(24, deskH - 116);
  const target = point ?? { x: minX, y: 24 };
  const snappedX = clamp(minX + Math.round((target.x - minX) / 96) * 96, minX, maxX);
  const snappedY = clamp(24 + Math.round((target.y - 24) / 88) * 88, 24, maxY);
  const candidates: Array<Point & { distance: number }> = [];
  const columns = Math.max(1, Math.floor((maxX - minX) / 96) + 1);
  const rows = Math.max(1, Math.floor((maxY - 24) / 88) + 1);
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const x = minX + column * 96;
      const y = 24 + row * 88;
      candidates.push({ x, y, distance: (x - snappedX) ** 2 + (y - snappedY) ** 2 });
    }
  }
  candidates.sort((a, b) => a.distance - b.distance);
  const found = candidates.find((spot) =>
    Object.entries(existing).every(([docId, pos]) => docId === ignoreDocId || Math.abs(pos.x - spot.x) > 24 || Math.abs(pos.y - spot.y) > 24)
  );
  return found ? { x: found.x, y: found.y } : { x: snappedX, y: snappedY };
}

export function placeIcon(docId: string, point: Point | null, deskW: number, deskH: number) {
  const current = get(icons);
  const spot = iconSpot(point, deskW, deskH, docId, current);
  icons.set({ ...current, [docId]: spot });
  saveSoon();
  return spot;
}

export function removeIcon(docId: string) {
  const next = { ...get(icons) };
  delete next[docId];
  icons.set(next);
  saveSoon();
}

export function tileWindows(deskW: number, deskH: number): boolean {
  const visible = get(windows)
    .filter((win) => !win.minimized)
    .sort((a, b) => a.z - b.z);
  if (!visible.length) return false;
  const gap = 8;
  const maxColumns = Math.max(1, Math.floor((deskW - gap) / 368));
  const maxRows = Math.max(1, Math.floor((deskH - gap) / 288));
  if (visible.length > maxColumns * maxRows) return false;
  const desired = visible.length === 1 ? 1 : visible.length === 2 ? 2 : Math.ceil(Math.sqrt(visible.length));
  const columns = Math.min(desired, maxColumns);
  const rows = Math.ceil(visible.length / columns);
  const cellW = Math.floor((deskW - gap * (columns + 1)) / columns);
  const cellH = Math.floor((deskH - gap * (rows + 1)) / rows);
  const order = new Map(visible.map((win, index) => [win.id, index]));
  windows.update((list) => list.map((win) => {
    const index = order.get(win.id);
    if (index === undefined) return win;
    return {
      ...win,
      maximized: false,
      restoreBounds: undefined,
      bounds: {
        x: gap + (index % columns) * (cellW + gap),
        y: gap + Math.floor(index / columns) * (cellH + gap),
        w: cellW,
        h: cellH,
      },
    };
  }));
  if (visible[visible.length - 1]) focusWindow(visible[visible.length - 1].id);
  saveSoon();
  return true;
}

export function cascadeWindows(deskW: number, deskH: number) {
  const visible = get(windows)
    .filter((win) => !win.minimized)
    .sort((a, b) => a.z - b.z);
  if (!visible.length) return;
  const width = Math.max(280, Math.min(900, deskW - 100));
  const height = Math.max(240, Math.min(700, deskH - 100));
  const stepX = Math.max(12, Math.min(32, Math.floor((deskW - width - 24) / Math.max(1, visible.length - 1))));
  const stepY = Math.max(10, Math.min(28, Math.floor((deskH - height - 24) / Math.max(1, visible.length - 1))));
  const order = new Map(visible.map((win, index) => [win.id, index]));
  windows.update((list) => list.map((win) => {
    const index = order.get(win.id);
    if (index === undefined) return win;
    return {
      ...win,
      maximized: false,
      restoreBounds: undefined,
      bounds: {
        x: clamp(16 + index * stepX, 0, Math.max(0, deskW - width)),
        y: clamp(16 + index * stepY, 0, Math.max(0, deskH - height)),
        w: width,
        h: height,
      },
    };
  }));
  if (visible[visible.length - 1]) focusWindow(visible[visible.length - 1].id);
  saveSoon();
}

export function showDesktop() {
  const visible = get(windows).filter((win) => !win.minimized);
  if (visible.length) {
    windows.update((list) => list.map((win) => ({ ...win, minimized: true })));
    activeId.set(null);
  } else {
    const top = get(windows).sort((a, b) => b.z - a.z)[0];
    if (top) focusWindow(top.id);
  }
  saveSoon();
}

/** Clear desktop…: close every window and remove every icon. Files stay in Files. */
export function clearDesktop() {
  if (!isStorageWritable()) throw new Error(NOT_WRITER_MESSAGE);
  windows.set([]);
  icons.set({});
  activeId.set(null);
  saveSoon();
}

/** Desktop icons in a grid, in the order given: Clean up keeps their current order. */
export function arrangeIcons(order: "cleanup" | "name" | "kind" | "date", deskW: number, deskH: number) {
  const current = get(icons);
  const all = get(docs);
  const entries = Object.keys(current)
    .map((id) => ({ id, doc: all.find((doc) => doc.id === id), point: current[id] }))
    .filter((entry) => entry.doc);
  const compare: Record<typeof order, (a: (typeof entries)[number], b: (typeof entries)[number]) => number> = {
    cleanup: (a, b) => a.point.x - b.point.x || a.point.y - b.point.y,
    name: (a, b) => a.doc!.name.localeCompare(b.doc!.name),
    kind: (a, b) => a.doc!.kind.localeCompare(b.doc!.kind) || a.doc!.name.localeCompare(b.doc!.name),
    date: (a, b) => (b.doc!.openedAt ?? b.doc!.updatedAt) - (a.doc!.openedAt ?? a.doc!.updatedAt),
  };
  entries.sort(compare[order]);
  const next: Record<string, Point> = {};
  for (const entry of entries) next[entry.id] = iconSpot(null, deskW, deskH, undefined, next);
  icons.set(next);
  saveSoon();
}

/** Rename a file in EditFiles. Names stay unique; returns the name it got. */
export function renameDoc(id: string, name: string): string {
  const doc = get(docs).find((item) => item.id === id);
  const trimmed = name.trim();
  if (!doc || !trimmed) return doc?.name ?? name;
  if (!isStorageWritable()) throw new Error(NOT_WRITER_MESSAGE);
  const taken = new Set(get(docs).filter((item) => item.id !== id).map((item) => item.name));
  if (taken.has(trimmed)) throw new Error(`A file named “${trimmed}” is already in Files.`);
  updateDocMeta(id, { name: trimmed, updatedAt: Date.now() });
  windows.update((list) => list.map((win) => (win.kind === "doc" && win.docId === id ? { ...win, title: trimmed } : win)));
  saveSoon();
  return trimmed;
}

/** Delete a file from EditFiles: its windows close, its icon goes, its bytes are removed. */
export async function deleteDoc(id: string): Promise<void> {
  const doc = get(docs).find((item) => item.id === id);
  if (!doc || doc.source === "sample") return;
  if (!isStorageWritable()) throw new Error(NOT_WRITER_MESSAGE);
  for (const win of get(windows).filter((item) => item.kind === "doc" && item.docId === id)) closeWindow(win.id);
  removeIcon(id);
  await removeDoc(id, doc.blobKey);
  await removeWorking(id).catch(() => undefined);
  setEdited(id, false);
  docs.update((list) => list.filter((item) => item.id !== id));
  saveSoon();
}

export function clampIcons(deskW: number, deskH: number) {
  const maxX = Math.max(112, deskW - 100);
  const maxY = Math.max(24, deskH - 116);
  icons.update((current) => Object.fromEntries(
    Object.entries(current).map(([id, point]) => [id, { x: clamp(point.x, 112, maxX), y: clamp(point.y, 24, maxY) }]),
  ));
}

export function setDeskMetrics(deskW: number, deskH: number) {
  deskMetrics.set({ w: deskW, h: deskH });
  clampAllWindows(deskW, deskH);
  // Saved icon positions are never rewritten at narrow sizes (docs/VISUAL_AUDIT.md 2.1).
  if (deskModeFor(deskW, deskH) === "wide") clampIcons(deskW, deskH);
}

/**
 * Fit saved window bounds to the desk. Outside wide mode windows are drawn filling the
 * desk and nothing is written, so a phone visit never shrinks the desktop layout.
 */
export function clampAllWindows(deskW: number, deskH: number) {
  if (deskModeFor(deskW, deskH) !== "wide") return;
  windows.update((list) => list.map((win) => {
    if (win.maximized) return { ...win, bounds: { x: 0, y: 0, w: deskW, h: deskH } };
    const width = Math.min(win.bounds.w, Math.max(280, deskW - 16));
    const height = Math.min(win.bounds.h, Math.max(240, deskH - 16));
    return {
      ...win,
      bounds: {
        x: clamp(win.bounds.x, 0, Math.max(0, deskW - width)),
        y: clamp(win.bounds.y, 0, Math.max(0, deskH - height)),
        w: width,
        h: height,
      },
    };
  }));
}

export interface ImportResult {
  /** Files now on the desk (newly stored or already there). */
  count: number;
  /** Supported files that could not be stored. */
  failed: number;
  /** Files whose type is not supported. */
  skipped: number;
  /** Why the first failure happened, when there was one. */
  error?: string;
  /** True when the import was refused up front, before any file was copied. */
  refused?: boolean;
  /** True when the user cancelled: later files were not added. */
  cancelled?: boolean;
  /** Supported files in the import, so a cancelled import can say "N of M". */
  total?: number;
  /** Files too large for browser storage that opened for this session only. */
  sessionOnly?: number;
}

/** Imports over this size ask the browser to keep the storage first. */
const BIG_IMPORT_BYTES = 100 * 1024 * 1024;
/** Leave this share of the free storage unused. */
const STORAGE_MARGIN = 0.9;
let persistAsked = false;

/** Safari and Firefox keep a file over this size for the current tab only. */
const SESSION_ONLY_BYTES = 1024 * 1024 * 1024;

function chromiumHandles(): boolean {
  return typeof window !== "undefined" && typeof (window as { showOpenFilePicker?: unknown }).showOpenFilePicker === "function";
}

export async function importFiles(
  files: File[],
  options: {
    mode: "open" | "desktop";
    point?: Point | null;
    deskW: number;
    deskH: number;
    /** Chromium handles from showOpenFilePicker or a drop, parallel to `files`. */
    links?: (FileSystemFileHandle | null)[];
  } & JobOptions,
): Promise<ImportResult> {
  const result: ImportResult = { count: 0, failed: 0, skipped: 0 };
  if (!isStorageWritable()) {
    return { ...result, failed: files.length, error: NOT_WRITER_MESSAGE };
  }
  const linked = chromiumHandles() && !!options.links;
  const detectedKinds = await Promise.all(
    files.map(async (file): Promise<DocKind | null> => {
      const byName = kindForFileName(file.name);
      if (byName) return byName;
      try {
        const sample = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
        return looksLikeTextBytes(sample) ? "text" : null;
      } catch {
        return null;
      }
    }),
  );
  const supported = files.filter((_, index) => detectedKinds[index] !== null);
  result.total = supported.length;
  const known = get(docs);
  const incoming = supported.filter((file) => {
    if (known.some((doc) => doc.name === file.name && doc.size === file.size)) return false;
    const index = files.indexOf(file);
    if (linked && options.links?.[index]) return false;
    if (!linked && file.size > SESSION_ONLY_BYTES) return false;
    return true;
  });
  const incomingBytes = incoming.reduce((sum, file) => sum + file.size, 0);

  if (incoming.length) {
    const estimate = await storageEstimate();
    if (estimate && estimate.quota > 0) {
      const free = Math.max(0, estimate.quota - estimate.usage);
      const usable = free * STORAGE_MARGIN;
      if (incomingBytes > usable) {
        let running = 0;
        const overflow = incoming.find((file) => (running += file.size) > usable) ?? incoming[0];
        return {
          ...result,
          failed: files.length,
          refused: true,
          error: storageMessage({ name: overflow.name, size: overflow.size, free }),
        };
      }
    }
    if (incomingBytes > BIG_IMPORT_BYTES && !persistAsked) {
      persistAsked = true;
      await requestPersistentStorage();
    }
  }

  for (const [index, file] of files.entries()) {
    if (options.signal?.aborted) {
      result.cancelled = true;
      break;
    }
    const ext = extensionOf(file.name) || (detectedKinds[index] === "text" ? "txt" : "");
    const kind = detectedKinds[index];
    if (!kind) {
      result.skipped += 1;
      continue;
    }
    const duplicate = get(docs).find((doc) => doc.name === file.name && doc.size === file.size);
    let doc = duplicate;
    if (!doc) {
      const handle = linked ? options.links?.[index] ?? null : null;
      const sessionOnly = !handle && file.size > SESSION_ONLY_BYTES;
      const fresh: Doc = {
        id: createId("doc"),
        name: file.name,
        kind,
        ext,
        size: file.size,
        source: "imported",
        origin: "imported",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...(handle ? { link: handle } : {}),
        ...(sessionOnly ? { sessionOnly: true } : {}),
      };
      const label = `Adding ${formatCount(index + 1)} of ${formatCount(files.length)}…`;
      reportProgress(options, { done: index, total: files.length, label });
      let listed = false;
      try {
        if (sessionOnly) {
          keepSessionFile(fresh.id, file);
        } else if (!handle) {
          await saveDocBlobStreamed(fresh.id, file, {
            signal: options.signal,
            onProgress: (bytes) => {
              const share = bytes.total ? Math.min(1, bytes.done / bytes.total) : 0;
              reportProgress(options, { done: index + share, total: files.length, label });
            },
          });
        }
        await saveDoc(fresh);
      } catch (error) {
        if (isJobCancelled(error) || options.signal?.aborted) {
          // Only list a file once both its bytes and its record are stored.
          forgetSessionFile(fresh.id);
          await removeDoc(fresh.id).catch(() => undefined);
          result.cancelled = true;
          break;
        }
        // A file can be too large for browser storage even under the session-only
        // threshold. Keep it in memory for this tab instead of refusing it.
        if (error instanceof StorageWriteError && file.size > 256 * 1024 * 1024) {
          forgetSessionFile(fresh.id);
          await removeDoc(fresh.id).catch(() => undefined);
          fresh.sessionOnly = true;
          keepSessionFile(fresh.id, file);
          try {
            await saveDoc(fresh);
            doc = fresh;
            docs.update((list) => [...list, fresh]);
            result.sessionOnly = (result.sessionOnly ?? 0) + 1;
            listed = true;
          } catch (fallbackError) {
            forgetSessionFile(fresh.id);
            await removeDoc(fresh.id).catch(() => undefined);
            result.failed += 1;
            result.error ??= error instanceof Error ? error.message : "Browser storage refused this file.";
            reportError(fallbackError, { subsystem: "storage", operation: "import_session_fallback", kind, ext });
            continue;
          }
        } else {
          forgetSessionFile(fresh.id);
          await removeDoc(fresh.id).catch(() => undefined);
          result.failed += 1;
          result.error ??= error instanceof Error ? error.message : "Browser storage refused this file.";
          reportError(error, { subsystem: "storage", operation: "import_file", kind, ext });
          continue;
        }
      }
      if (!listed) {
        doc = fresh;
        docs.update((list) => [...list, fresh]);
      }
      trackEvent("file_import", `${kind}:${ext}`);
    }
    if (!doc) continue;
    if (options.mode === "desktop") {
      placeIcon(doc.id, options.point ?? null, options.deskW, options.deskH);
    } else {
      openDoc(doc.id, options.deskW, options.deskH);
    }
    result.count += 1;
  }
  if (result.skipped) trackEvent("file_import", "skipped", result.skipped);
  if (result.failed) trackEvent("file_import", "failed", result.failed);
  if (result.sessionOnly) trackEvent("file_import", "session_only", result.sessionOnly);
  return result;
}

function extensionOf(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}

/** One toast line describing an import, including what was skipped or failed. */
export function importSummary(result: ImportResult, mode: "open" | "desktop"): string {
  if (result.refused && result.error) return result.error;
  const parts: string[] = [];
  if (result.cancelled) {
    parts.push(cancelledMessage(
      result.count
        ? `${formatCount(result.count)} of ${formatCount(result.total ?? result.count)} files ${result.count === 1 && result.total === 1 ? "was" : "were"} added.`
        : undefined,
    ));
  } else if (result.count) {
    parts.push(`${result.count} file${result.count === 1 ? "" : "s"} ${mode === "desktop" ? "added to the desktop" : "opened"}.`);
  }
  if (result.sessionOnly) {
    parts.push(result.sessionOnly === 1
      ? "It is too large for browser storage, so it lasts this session."
      : `${result.sessionOnly} are too large for browser storage, so they last this session.`);
  }
  if (result.failed) {
    parts.push(`${result.failed} could not be saved: ${result.error ?? "browser storage refused them."}`);
  }
  if (result.skipped && !result.cancelled) {
    parts.push(result.skipped === 1 && !result.count && !result.failed
      ? "This file type is not supported yet."
      : `${result.skipped} skipped (type not supported yet).`);
  }
  return parts.join(" ") || "Nothing was added.";
}

/** Add a file EditFiles made: a new document, a template, an export or batch output. */
export async function addGeneratedDoc(
  name: string,
  blob: Blob,
  kind: DocKind,
  ext: string,
  origin: "created" | "batch" = "created",
): Promise<Doc> {
  const names = new Set(get(docs).map((item) => item.name));
  const base = name.replace(/\.[^.]+$/, "");
  let finalName = name;
  let suffix = 2;
  while (names.has(finalName)) {
    finalName = `${base} ${suffix}.${ext}`;
    suffix += 1;
  }
  const doc: Doc = {
    id: createId("doc"),
    name: finalName,
    kind,
    ext,
    size: blob.size,
    source: "imported",
    origin,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  try {
    await saveDocBlob(doc.id, blob);
    await saveDoc(doc);
  } catch (error) {
    await removeDoc(doc.id).catch(() => undefined);
    throw error;
  }
  docs.update((list) => [...list, doc]);
  return doc;
}


export function saveSoon() {
  if (!browser || !canPersist()) return;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void persistWorkspace(), 240);
}

/** Only a booted desk that holds the writer lock may persist its layout. */
function canPersist(): boolean {
  return get(booted) && isStorageWritable();
}

export async function persistWorkspace() {
  if (!browser || !canPersist()) return;
  const workspace = {
    version: 1 as const,
    windows: get(windows),
    icons: get(icons),
    activeId: get(activeId),
    savedAt: Date.now(),
  };
  try {
    await saveWorkspace(workspace);
  } catch (error) {
    // The layout is saved again on the next change; a failed save must not break the desk.
    reportError(error, { subsystem: "storage", operation: "persist_workspace" });
  }
}

let writerLock: Promise<unknown> | null = null;

/** Fired on window when another tab took the desk over with "Use EditFiles here". */
export const LOST_WRITER_EVENT = "desk:lost-writer";

function holdWriterLock(steal: boolean): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    writerLock = navigator.locks
      .request("editfiles-desk-writer", steal ? { mode: "exclusive", steal: true } : { mode: "exclusive", ifAvailable: true }, async (lock) => {
        if (!lock) {
          resolve(false);
          return;
        }
        setStorageWritable(true);
        resolve(true);
        await new Promise<void>(() => {});
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          // Another tab took over: stop writing and say so.
          writerLock = null;
          setStorageWritable(false);
          window.dispatchEvent(new CustomEvent(LOST_WRITER_EVENT));
          resolve(false);
          return;
        }
        setStorageWritable(true);
        resolve(true);
      });
  });
}

/** "Use EditFiles here": take the desk from the tab that has it. That tab stops writing. */
export function takeOverDeskWriter(): Promise<boolean> {
  if (!browser || !("locks" in navigator)) return Promise.resolve(true);
  return holdWriterLock(true);
}

export function claimDeskWriter(): Promise<boolean> {
  if (!browser || !("locks" in navigator)) {
    // Without Web Locks there is no way to coordinate tabs; behave as before.
    if (browser) setStorageWritable(true);
    return Promise.resolve(true);
  }
  if (writerLock) return Promise.resolve(isStorageWritable());
  return holdWriterLock(false);
}

export async function initDesk(deskW: number, deskH: number) {
  if (!browser) return;
  await cleanStaging().catch(() => undefined);
  const currentPrefs = defaultPrefs();
  prefs.set(currentPrefs);
  applyTheme(currentPrefs.theme);

  const stored = await listDocs();
  // Session-only files (Safari/Firefox over 1 GB) cannot survive a reload.
  for (const doc of stored.filter((item) => item.sessionOnly)) {
    await removeDoc(doc.id, doc.blobKey).catch(() => undefined);
  }
  const all = [...SAMPLE_DOCS, ...stored.filter((doc) => !doc.sessionOnly && !SAMPLE_DOCS.some((sample) => sample.id === doc.id))];
  docs.set(all);

  initEdited(await listWorking().catch(() => []));

  const workspace = await loadWorkspace();
  if (workspace) {
    const validWindows = workspace.windows.filter((win) =>
      win.kind === "page" || all.some((doc) => doc.id === win.docId)
    );
    windows.set(validWindows);
    const validIcons = Object.fromEntries(
      Object.entries(workspace.icons ?? {}).filter(([docId]) => all.some((doc) => doc.id === docId)),
    );
    icons.set(validIcons);
    const active = validWindows.find((win) => win.id === workspace.activeId && !win.minimized);
    activeId.set(active?.id ?? validWindows.filter((win) => !win.minimized).sort((a, b) => b.z - a.z)[0]?.id ?? null);
    clampAllWindows(deskW, deskH);
  }
  if (!get(windows).length && !currentPrefs.welcomeSeen) openPage("welcome", deskW, deskH);
  deskMetrics.set({ w: deskW, h: deskH });
  booted.set(true);
  saveSoon();
}
