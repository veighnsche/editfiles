// Workspace breakpoints (docs/VISUAL_AUDIT.md 2.3). The CSS lives in workspaces/layout.css as
// named `@container workspace` rules; these are the same numbers for code that has to choose
// an initial state, such as whether a panel starts open. tests/layout.test.mjs keeps them equal.

/** At this container width and below, right-hand panels overlay as drawers. */
export const COMPACT_MAX = 960;
/** At this container width and below, rails become strips and drawers become sheets. */
export const NARROW_MAX = 600;

/** True when the element is compact or narrower (read once, e.g. on mount). */
export const isCompact = (el: Element | null | undefined): boolean => (el?.clientWidth ?? Infinity) <= COMPACT_MAX;
