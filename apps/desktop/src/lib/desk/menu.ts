import type { MenuItem as BaseMenuItem } from "../menu";

export { contextMenu, openMenu, closeMenu } from "../menu";

/**
 * A menu row (docs/VISUAL_AUDIT.md 2.11 §2): `items` makes a one-level submenu, `checked`
 * draws a check in the icon column, `role` makes it a menuitemcheckbox or menuitemradio.
 * ContextMenu.svelte reads these fields.
 */
export interface MenuItem extends BaseMenuItem {
  items?: MenuItem[];
  checked?: boolean;
  role?: "checkbox" | "radio";
}
