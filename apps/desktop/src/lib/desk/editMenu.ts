import { ACTIONS, undoLabel } from "../vocabulary";
import type { MenuItem } from "./menu";
import {
  copySelection,
  cutSelection,
  pasteSelection,
  selectAllIn,
  undoIn,
  type ClipboardResult,
} from "./editing";
import { showToast } from "./ui";

export function notifyClipboard(result: ClipboardResult, action: "copy" | "cut" | "paste") {
  if (result === "ok") {
    showToast(action === "copy" ? "Copied." : action === "cut" ? "Cut." : "Pasted.");
    return;
  }
  if (result === "empty") {
    showToast("Nothing is selected.");
    return;
  }
  showToast(action === "paste" ? "Paste is not available. Use your keyboard." : "The clipboard is not available.");
}

export interface EditMenuOptions {
  saveCopy?: () => void;
  copy?: () => Promise<ClipboardResult> | ClipboardResult;
  /** Joins the last group (docs/VISUAL_AUDIT.md 2.11 §4). */
  extra?: MenuItem[];
  /** Rows appended as a new last group, such as Find…. */
  tail?: MenuItem[];
  /**
   * The workspace's own undo history (PDF pages, spreadsheet cells): Undo and Redo name its
   * steps and run `step` instead of the browser's editing commands.
   */
  history?: EditHistory;
}

export interface EditHistory {
  undo: string | null;
  redo: string | null;
  step: (kind: "undo" | "redo") => void;
}

/** Undo · Redo rows: from the workspace's history when it has one, else for `target`. */
export function historyItems(target: HTMLElement | null, history?: EditHistory): MenuItem[] {
  if (history) {
    return [
      { label: undoLabel("undo", history.undo), icon: "undo", shortcut: "⌘Z", disabled: !history.undo, action: () => history.step("undo") },
      { label: undoLabel("redo", history.redo), icon: "redo", shortcut: "⇧⌘Z", disabled: !history.redo, action: () => history.step("redo") },
    ];
  }
  return [
    { label: ACTIONS.undo, icon: "undo", shortcut: "⌘Z", disabled: !target, action: () => target && undoIn(target) },
    { label: ACTIONS.redo, icon: "redo", shortcut: "⇧⌘Z", disabled: !target, action: () => target && redoIn(target) },
  ];
}

function redoIn(target: HTMLElement): void {
  target.focus();
  document.execCommand("redo");
}

/**
 * Edit: Undo · Redo · — · Cut · Copy · Paste · Select All [· Save a Copy… · extra] [· — · tail].
 */
export function editMenuItems(target: HTMLElement, options: EditMenuOptions = {}): MenuItem[] {
  const copy = options.copy ?? (() => copySelection(target));
  const items: MenuItem[] = [
    ...historyItems(target, options.history),
    { separator: true },
    {
      label: "Cut",
      icon: "cut",
      shortcut: "⌘X",
      action: () => void cutSelection(target).then((result) => notifyClipboard(result, "cut")),
    },
    {
      label: "Copy",
      icon: "copy",
      shortcut: "⌘C",
      action: () => void Promise.resolve(copy()).then((result) => notifyClipboard(result, "copy")),
    },
    {
      label: "Paste",
      icon: "clipboard-text",
      shortcut: "⌘V",
      action: () => void pasteSelection(target).then((result) => notifyClipboard(result, "paste")),
    },
    { label: "Select All", shortcut: "⌘A", action: () => selectAllIn(target) },
  ];
  if (options.saveCopy) items.push({ label: ACTIONS.saveCopy, icon: "save", action: options.saveCopy });
  if (options.extra?.length) items.push(...options.extra);
  if (options.tail?.length) items.push({ separator: true }, ...options.tail);
  return items;
}
