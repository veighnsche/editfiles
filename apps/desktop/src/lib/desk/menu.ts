import { get, writable } from "svelte/store";
import type { MenuItem } from "./types";

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
  trigger: HTMLElement | null;
}

export const contextMenu = writable<MenuState | null>(null);

export function openMenu(x: number, y: number, items: MenuItem[]) {
  const active = typeof document === "undefined" ? null : document.activeElement;
  contextMenu.set({
    x,
    y,
    items: items.filter((item) => item.separator || item.label),
    trigger: active instanceof HTMLElement && active !== document.body ? active : null,
  });
}

export function closeMenu(restoreFocus = false) {
  if (typeof document !== "undefined" && restoreFocus) {
    get(contextMenu)?.trigger?.focus({ preventScroll: true });
  }
  contextMenu.set(null);
}
