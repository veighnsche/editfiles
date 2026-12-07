import type { DeskWin } from "./types";
import type { MenuItem } from "./menu";
import {
  closeWindow,
  focusWindow,
  minimizeWindow,
  openPage,
  toggleMaximize,
  updateWindowBounds,
} from "./state";
import { showToast } from "./ui";
import { ACTIONS } from "../vocabulary";

export interface WindowMenuOptions {
  focus?: boolean;
  snap?: boolean;
  showInFiles?: boolean;
  /** Compact and phone desks draw every window filling the desk: no Maximize or Snap. */
  compact?: boolean;
}

/**
 * Title bar and dock chip menu (docs/VISUAL_AUDIT.md 2.11 §7):
 * [Focus | Show] · Minimize · Maximize | Restore · Snap Left · Snap Right · [Show in Files] · — · Close Window.
 */
export function windowMenuItems(
  win: DeskWin,
  deskW: number,
  deskH: number,
  options: WindowMenuOptions = {},
): MenuItem[] {
  const items: MenuItem[] = [];
  if (options.focus) {
    items.push({ label: win.minimized ? "Show" : "Focus", action: () => focusWindow(win.id) });
  }
  items.push({ label: "Minimize", icon: "minus", disabled: win.minimized, action: () => minimizeWindow(win.id) });
  if (!options.compact) {
    items.push({
      label: win.maximized ? "Restore" : "Maximize",
      icon: win.maximized ? "corners-in" : "corners-out",
      action: () => toggleMaximize(win.id, deskW, deskH),
    });
    if (options.snap) {
      items.push(
        {
          label: "Snap Left",
          action: () => updateWindowBounds(win.id, { x: 0, y: 0, w: Math.floor(deskW / 2), h: deskH }),
        },
        {
          label: "Snap Right",
          action: () => updateWindowBounds(win.id, { x: Math.ceil(deskW / 2), y: 0, w: Math.floor(deskW / 2), h: deskH }),
        },
      );
    }
  }
  if (options.showInFiles) {
    items.push({ label: ACTIONS.showInFiles, icon: "folder", action: () => openPage("files", deskW, deskH) });
  }
  items.push({ separator: true }, { label: ACTIONS.closeWindow, icon: "close", action: () => closeWindow(win.id) });
  return items;
}

/** Links: [arrow-square-out] Open Link | Open in New Tab · [link] Copy Link. */
export function linkMenuItems(href: string, labels: { open?: string; copy?: string } = {}): MenuItem[] {
  const internal = href.startsWith(window.location.origin);
  return [
    {
      label: labels.open ?? (internal ? "Open Link" : "Open in New Tab"),
      icon: "arrow-square-out",
      action: () => {
        if (internal) window.location.assign(href);
        else window.open(href, "_blank", "noopener,noreferrer");
      },
    },
    {
      label: labels.copy ?? "Copy Link",
      icon: "link",
      action: () => void navigator.clipboard
        .writeText(href)
        .then(() => showToast("Link copied."))
        .catch(() => showToast("The clipboard is not available.")),
    },
  ];
}

// ---- Canvas menus for workspaces that fell back to the generic file menu (2.11 §6). ----
// Each takes the workspace's own callbacks; a row whose callback is missing is left out.

type Run = (() => void) | undefined;
const row = (label: string, action: Run, extra: Partial<MenuItem> = {}): MenuItem[] =>
  action ? [{ label, action, ...extra }] : [];
function groups(...parts: MenuItem[][]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const part of parts.filter((items) => items.length)) {
    if (out.length) out.push({ separator: true });
    out.push(...part);
  }
  return out;
}

/** Font specimen: Copy "A" · — · Install Font | Installed · Show in Finder · Download · — · Edit Sample Text · Larger · Smaller. */
export function fontCanvasMenuItems(options: {
  glyph?: string;
  copyGlyph?: Run;
  install?: Run;
  installed?: boolean;
  reveal?: Run;
  revealLabel?: string;
  download?: Run;
  editSample?: Run;
  larger?: Run;
  smaller?: Run;
}): MenuItem[] {
  return groups(
    options.glyph ? row(`Copy “${options.glyph}”`, options.copyGlyph, { icon: "copy" }) : [],
    [
      ...(options.installed
        ? [{ label: "Installed", icon: "install", disabled: true, action: () => {} }]
        : row("Install Font", options.install, { icon: "install" })),
      ...row(options.revealLabel ?? ACTIONS.showInFinder, options.reveal, { icon: "folder" }),
      ...row(ACTIONS.download, options.download, { icon: "download" }),
    ],
    [
      ...row("Edit Sample Text", options.editSample),
      ...row("Larger Text", options.larger),
      ...row("Smaller Text", options.smaller),
    ],
  );
}

/** Video and audio: Play | Pause · Mute | Unmute · Loop · Full Screen · — · In/Out/Reset · — · Export… · Save Frame… · Save a Copy…. */
export function mediaCanvasMenuItems(options: {
  playing: boolean;
  togglePlay: Run;
  muted: boolean;
  toggleMute?: Run;
  loop?: boolean;
  toggleLoop?: Run;
  fullScreen?: Run;
  setIn?: Run;
  setOut?: Run;
  resetRange?: Run;
  fullRange?: boolean;
  exportAs?: Run;
  saveFrame?: Run;
  saveCopy?: Run;
}): MenuItem[] {
  return groups(
    [
      ...row(options.playing ? "Pause" : "Play", options.togglePlay, { icon: options.playing ? "pause" : "play", shortcut: "Space" }),
      ...row(options.muted ? "Unmute" : "Mute", options.toggleMute, { shortcut: "M" }),
      ...row("Loop", options.toggleLoop, { role: "checkbox", checked: !!options.loop }),
      ...row("Full Screen", options.fullScreen),
    ],
    [
      ...row("Set In Point", options.setIn, { shortcut: "I" }),
      ...row("Set Out Point", options.setOut, { shortcut: "O" }),
      ...row("Reset Range", options.resetRange, { disabled: !!options.fullRange }),
    ],
    [
      ...row(ACTIONS.export, options.exportAs, { icon: "export" }),
      ...row("Save Frame…", options.saveFrame),
      ...row(ACTIONS.saveCopy, options.saveCopy, { icon: "save" }),
    ],
  );
}

/** Archive entry list: Open · Extract “name” | Extract N Items · — · Extract All · Extract To… · Save a Copy…. */
export function archiveCanvasMenuItems(options: {
  open?: Run;
  extractSelected?: Run;
  selectedName?: string;
  selectedCount?: number;
  extractAll?: Run;
  extractTo?: Run;
  saveCopy?: Run;
}): MenuItem[] {
  const count = options.selectedCount ?? 0;
  const extractLabel = count > 1 ? `Extract ${count} Items` : `Extract “${options.selectedName ?? ""}”`;
  return groups(
    [...row(ACTIONS.openFile, options.open), ...(count ? row(extractLabel, options.extractSelected) : [])],
    [
      ...row("Extract All", options.extractAll, { icon: "box-arrow-up" }),
      ...row("Extract To…", options.extractTo),
      ...row(ACTIONS.saveCopy, options.saveCopy, { icon: "save" }),
    ],
  );
}

/** Documents (.docx, .rtf): Copy | Copy All Text · — · Export as Text… · Download · Open in Default App · Show in Finder. */
export function documentCanvasMenuItems(options: {
  hasSelection: boolean;
  copy: Run;
  exportText?: Run;
  download?: Run;
  openDefault?: Run;
  reveal?: Run;
  revealLabel?: string;
}): MenuItem[] {
  return groups(
    row(options.hasSelection ? "Copy" : "Copy All Text", options.copy, { icon: "copy" }),
    [
      ...row("Export as Text…", options.exportText, { icon: "export" }),
      ...row(ACTIONS.download, options.download, { icon: "download" }),
      ...row("Open in Default App", options.openDefault),
      ...row(options.revealLabel ?? ACTIONS.showInFinder, options.reveal, { icon: "folder" }),
    ],
  );
}
