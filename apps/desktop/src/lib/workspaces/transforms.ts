// The Transform menu for spreadsheets and text (docs/REDESIGN.md 9). One record per item:
// its id, its label, the settings its panel shows and the spec it sends to the shared
// crates (core-table TableOp, core-text TextOp). The native menu bar (src-tauri/src/menu.rs
// TRANSFORM_ITEMS), the shell tab, the desk window menu and Search are all built from it.

export type TableOp =
  | { kind: "trim-spaces"; collapse?: boolean }
  | { kind: "remove-empty-rows" };

export type TextOp =
  | { kind: "sort-lines"; descending?: boolean; ignore_case?: boolean }
  | { kind: "remove-trailing-spaces" };

/** What a transform did, as the crates report it. */
export interface TransformSummary {
  changed: number;
  /** "Removed 14 empty rows", or a "nothing to change" line when `changed` is 0. */
  message: string;
}

export type TransformKind = "table" | "text";

export interface TransformSetting {
  key: string;
  label: string;
  type: "checkbox" | "choice";
  /** For "choice": the options, value first. */
  options?: { value: string; label: string }[];
  initial: boolean | string;
}

export type TransformSettings = Record<string, boolean | string>;

export interface TransformDef {
  id: string;
  kind: TransformKind;
  /** The menu group, such as "Clean up" or "Lines". */
  group: string;
  /** The menu label. An ellipsis means the Transform panel opens first. */
  label: string;
  /** The verb an Undo step is named after: "Undo Trim Spaces". */
  undo: string;
  settings?: TransformSetting[];
  op(settings: TransformSettings): TableOp | TextOp;
  /** The panel's button, named after the job, from a dry run's summary. */
  button(summary: TransformSummary | null): string;
}

/** "Trim 1,204 cells", "Trim 1 cell", or "Trim cells" before the count is known. */
function counted(verb: string, summary: TransformSummary | null, one: string, many: string): string {
  if (!summary) return `${verb} ${many}`;
  return summary.changed === 1 ? `${verb} 1 ${one}` : `${verb} ${summary.changed.toLocaleString("en-US")} ${many}`;
}

export const TRANSFORMS: TransformDef[] = [
  {
    id: "trim-spaces",
    kind: "table",
    group: "Clean up",
    label: "Trim Spaces…",
    undo: "Trim Spaces",
    settings: [{ key: "collapse", label: "Also turn runs of spaces inside a cell into one", type: "checkbox", initial: false }],
    op: (settings) => ({ kind: "trim-spaces", collapse: settings.collapse === true }),
    button: (summary) => (summary?.changed === 0 ? "Nothing to trim" : counted("Trim", summary, "cell", "cells")),
  },
  {
    id: "remove-empty-rows",
    kind: "table",
    group: "Clean up",
    label: "Remove Empty Rows",
    undo: "Remove Empty Rows",
    op: () => ({ kind: "remove-empty-rows" }),
    button: (summary) => (summary?.changed === 0 ? "No empty rows" : counted("Remove", summary, "empty row", "empty rows")),
  },
  {
    id: "sort-lines",
    kind: "text",
    group: "Lines",
    label: "Sort Lines…",
    undo: "Sort Lines",
    settings: [
      {
        key: "order",
        label: "Order",
        type: "choice",
        options: [
          { value: "asc", label: "A to Z" },
          { value: "desc", label: "Z to A" },
        ],
        initial: "asc",
      },
      { key: "ignoreCase", label: "Ignore upper and lower case", type: "checkbox", initial: true },
    ],
    op: (settings) => ({ kind: "sort-lines", descending: settings.order === "desc", ignore_case: settings.ignoreCase !== false }),
    button: (summary) => (summary?.changed === 0 ? "Already in order" : "Sort lines"),
  },
  {
    id: "remove-trailing-spaces",
    kind: "text",
    group: "Lines",
    label: "Remove Trailing Spaces",
    undo: "Remove Trailing Spaces",
    op: () => ({ kind: "remove-trailing-spaces" }),
    button: (summary) => (summary?.changed === 0 ? "No trailing spaces" : "Remove trailing spaces"),
  },
];

/** Transform menu ids by workspace kind, in menu order. */
export const TRANSFORM_IDS: Record<string, string[]> = {
  table: TRANSFORMS.filter((item) => item.kind === "table").map((item) => item.id),
  text: TRANSFORMS.filter((item) => item.kind === "text").map((item) => item.id),
};

export function transformById(id: string): TransformDef | undefined {
  return TRANSFORMS.find((item) => item.id === id);
}

export function transformsFor(kind: string | undefined): TransformDef[] {
  return TRANSFORMS.filter((item) => item.kind === kind);
}

/** The settings a transform starts with. */
export function initialSettings(def: TransformDef): TransformSettings {
  return Object.fromEntries((def.settings ?? []).map((setting) => [setting.key, setting.initial]));
}

/** Items without settings run at once; the rest open the Transform panel first. */
export function needsPanel(def: TransformDef): boolean {
  return !!def.settings?.length;
}

/**
 * Menu items grouped with separators between groups, for the desk window menu, the native
 * shell tab and context menus.
 */
export function transformMenu<T>(
  kind: string | undefined,
  item: (def: TransformDef) => T,
  separator: () => T,
): T[] {
  const out: T[] = [];
  let group = "";
  for (const def of transformsFor(kind)) {
    if (group && def.group !== group) out.push(separator());
    group = def.group;
    out.push(item(def));
  }
  return out;
}
