import { ACTIONS } from "../vocabulary";
import type { MenuItem } from "./types";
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
  extra?: MenuItem[];
}

export function editMenuItems(target: HTMLElement, options: EditMenuOptions = {}): MenuItem[] {
  const copy = options.copy ?? (() => copySelection(target));
  const items: MenuItem[] = [
    { label: "Undo", icon: "undo", shortcut: "⌘Z", action: () => undoIn(target) },
    { separator: true },
    {
      label: "Cut",
      icon: "file",
      shortcut: "⌘X",
      action: () => void cutSelection(target).then((result) => notifyClipboard(result, "cut")),
    },
    {
      label: "Copy",
      icon: "file",
      shortcut: "⌘C",
      action: () => void Promise.resolve(copy()).then((result) => notifyClipboard(result, "copy")),
    },
    {
      label: "Paste",
      icon: "file",
      shortcut: "⌘V",
      action: () => void pasteSelection(target).then((result) => notifyClipboard(result, "paste")),
    },
    { label: "Select all", icon: "check", shortcut: "⌘A", action: () => selectAllIn(target) },
  ];
  if (options.saveCopy) {
    items.push({ separator: true }, { label: ACTIONS.saveCopy, icon: "save", action: options.saveCopy });
  }
  if (options.extra?.length) {
    items.push({ separator: true }, ...options.extra);
  }
  return items;
}
