import { get, writable } from "svelte/store";

/**
 * A menu row (docs/VISUAL_AUDIT.md 2.11 §2): `items` makes a one-level submenu, `checked`
 * draws a check in the icon column, `role` makes it a menuitemcheckbox or menuitemradio.
 * ContextMenu.svelte reads these fields.
 */
export interface MenuItem {
  label?: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  action?: () => void;
  items?: MenuItem[];
  checked?: boolean;
  role?: "checkbox" | "radio";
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
