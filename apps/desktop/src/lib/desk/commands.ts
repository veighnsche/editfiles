// File-menu commands sent from a desk window (or a shortcut) to the view showing a document.
// The view that shows `docId` handles the command; anything unhandled falls back to the
// sender. See docs/REDESIGN.md 2.2.

import { get } from "svelte/store";
import type { Doc } from "./types";
import { editedDocs } from "./edited";
import { downloadOriginal } from "./files";
import { showToast } from "./ui";
import { ACTIONS } from "../vocabulary.ts";

export type DocCommand =
  | "save"
  | "saveCopy"
  | "export"
  | "download"
  | "revert"
  | "print"
  | "find"
  /** A Tools menu item, by its id in workspaces/capabilities.ts TOOL_IDS. */
  | `tool:${string}`;

type Detail = { docId: string; command: DocCommand; handled: boolean };

const EVENT = "desk:command";

/** Ask the view showing `docId` to run `command`. Resolves false when no view handled it. */
export function sendDocCommand(docId: string, command: DocCommand): boolean {
  const detail: Detail = { docId, command, handled: false };
  window.dispatchEvent(new CustomEvent<Detail>(EVENT, { detail }));
  return detail.handled;
}

/**
 * Handle commands for the document `docId()` returns. Return false from `handler` for a
 * command the view does not support, so the sender's fallback runs.
 */
export function onDocCommand(docId: () => string, handler: (command: DocCommand) => boolean | void): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<Detail>).detail;
    if (!detail || detail.handled || detail.docId !== docId()) return;
    if (handler(detail.command) !== false) detail.handled = true;
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

/** Run a File command for `doc`, with a fallback for views that keep no edits. */
export async function runDocCommand(doc: Doc, command: DocCommand): Promise<void> {
  const edited = get(editedDocs).has(doc.id);
  if (command === "download" && !edited) {
    await downloadOriginal(doc);
    return;
  }
  if (sendDocCommand(doc.id, command)) return;
  if (command === "save") {
    showToast(`${doc.name} is kept in this browser.`, [
      { label: ACTIONS.download, run: () => void downloadOriginal(doc) },
    ]);
  } else if (command === "revert") {
    showToast(`${doc.name} has no edits to revert.`);
  } else if (command === "print" || command === "find" || command.startsWith("tool:")) {
    showToast(`Open ${doc.name} in a window first.`);
  } else {
    await downloadOriginal(doc);
  }
}
