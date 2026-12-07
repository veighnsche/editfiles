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
