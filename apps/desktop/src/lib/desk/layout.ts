// Small-screen window model and narrow title bars (docs/VISUAL_AUDIT.md 2.1, 2.2).
// Pure: no Svelte or $app imports, so node tests can import it.

export type DeskMode = "wide" | "compact" | "phone";

/** Below this desk width: phone. */
export const PHONE_MAX = 600;
/** Below this desk width: compact. */
export const COMPACT_MAX = 900;
/** A desk shorter than this is compact even when wide. */
export const SHORT_DESK = 480;
/** Windows opened outside wide mode get bounds for at least this desk, so widening shows them well. */
export const REF_DESK = { w: 1280, h: 800 };

/** The desk mode, from the desk area's own size (the viewport minus the dock). */
export function deskModeFor(w: number, h: number): DeskMode {
  if (w < PHONE_MAX) return "phone";
  if (w < COMPACT_MAX || h < SHORT_DESK) return "compact";
  return "wide";
}

/** Title-bar element widths in px (Source Sans 3 at 14px with 11px tab padding). */
export const TB = {
  pad: 10,
  label: 104,
  file: 50,
  edit: 50,
  transform: 88,
  view: 56,
  tools: 60,
  more: 40,
  help: 34,
  control: 32,
  controlsPad: 8,
  nameMin: 132,
  nameMax: 260,
} as const;

export type MenuId = "edit" | "transform" | "view" | "tools";
/** Bar order of the optional menus. File never moves. */
export const MENU_ORDER: MenuId[] = ["edit", "transform", "view", "tools"];
/** The order optional menus move into "⋯": Tools first, Transform last. */
export const OVERFLOW_ORDER: MenuId[] = ["tools", "view", "edit", "transform"];

export type WindowControl = "min" | "max" | "close";

export interface TitleBarLayout {
  inline: MenuId[];
  overflow: MenuId[];
  showLabel: boolean;
  helpInline: boolean;
  controls: WindowControl[];
  showExample: boolean;
  /** Whether the "⋯" button shows at all. */
  more: boolean;
}

export function titleBarLayout(effW: number, menus: MenuId[], mode: DeskMode, isPage: boolean): TitleBarLayout {
  const controls: WindowControl[] = mode === "wide" ? ["min", "max", "close"] : mode === "compact" ? ["min", "close"] : ["close"];
  const helpInline = effW >= 600;
  const minimizeInMore = mode === "phone";
  if (isPage) {
    return {
      inline: [],
      overflow: [],
      showLabel: true,
      helpInline,
      controls,
      showExample: false,
      more: !helpInline || minimizeInMore,
    };
  }
  const present = MENU_ORDER.filter((id) => menus.includes(id));
  const fixed = TB.pad + TB.file + (helpInline ? TB.help : 0) + controls.length * TB.control + TB.controlsPad;
  const budget = effW - fixed - TB.nameMin;
  // "⋯" is there anyway when help or Minimize live in it.
  const moreAnyway = !helpInline || minimizeInMore;
  const width = (inline: MenuId[], label: boolean, moreShown: boolean) =>
    (label ? TB.label : 0) + inline.reduce((sum, id) => sum + TB[id], 0) + (moreShown ? TB.more : 0);
  let inline = [...present];
  const overflow: MenuId[] = [];
  for (const id of OVERFLOW_ORDER) {
    if (width(inline, true, moreAnyway || overflow.length > 0) <= budget) break;
    if (!inline.includes(id)) continue;
    inline = inline.filter((item) => item !== id);
    overflow.push(id);
  }
  const more = moreAnyway || overflow.length > 0;
  const showLabel = width(inline, true, more) <= budget;
  return {
    inline,
    overflow: MENU_ORDER.filter((id) => overflow.includes(id)),
    showLabel,
    helpInline,
    controls,
    showExample: mode === "wide" && overflow.length === 0 && effW >= 900,
    more,
  };
}
