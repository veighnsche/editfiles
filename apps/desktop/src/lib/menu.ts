import { get, writable } from "svelte/store";

export interface MenuItem {
  label?: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  action?: () => void;
}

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
