import type { DeskWin, MenuItem } from "./types";
import {
  closeWindow,
  focusWindow,
  minimizeWindow,
  openPage,
  toggleMaximize,
  updateWindowBounds,
} from "./state";
import { showToast } from "./ui";

export interface WindowMenuOptions {
  focus?: boolean;
  snap?: boolean;
  showInFiles?: boolean;
}

export function windowMenuItems(
  win: DeskWin,
  deskW: number,
  deskH: number,
  options: WindowMenuOptions = {},
): MenuItem[] {
  const items: MenuItem[] = [];
  if (options.focus) {
    items.push({
      label: win.minimized ? "Show" : "Focus",
      icon: "window",
      action: () => focusWindow(win.id),
    });
  }
  items.push(
    { label: "Minimize", icon: "window", disabled: win.minimized, action: () => minimizeWindow(win.id) },
    {
      label: win.maximized ? "Restore" : "Maximize",
      icon: "window",
      action: () => toggleMaximize(win.id, deskW, deskH),
    },
  );
  if (options.snap) {
    items.push(
      {
        label: "Snap left",
        icon: "window",
        action: () => updateWindowBounds(win.id, { x: 0, y: 0, w: Math.floor(deskW / 2), h: deskH }),
      },
      {
        label: "Snap right",
        icon: "window",
        action: () => updateWindowBounds(win.id, { x: Math.ceil(deskW / 2), y: 0, w: Math.floor(deskW / 2), h: deskH }),
      },
    );
  }
  if (options.showInFiles) {
    items.push({ label: "Show in Files", icon: "folder", action: () => openPage("files", deskW, deskH) });
  }
  items.push({ separator: true }, { label: "Close", icon: "close", danger: true, action: () => closeWindow(win.id) });
  return items;
}

export function linkMenuItems(href: string, labels: { open?: string; copy?: string } = {}): MenuItem[] {
  const internal = href.startsWith(window.location.origin);
  return [
    {
      label: labels.open ?? (internal ? "Open link" : "Open in a new tab"),
      icon: "open",
      action: () => {
        if (internal) window.location.assign(href);
        else window.open(href, "_blank", "noopener,noreferrer");
      },
    },
    {
      label: labels.copy ?? "Copy link",
      icon: "file",
      action: () => void navigator.clipboard
        .writeText(href)
        .then(() => showToast("Link copied."))
        .catch(() => showToast("The clipboard is not available.")),
    },
  ];
}
