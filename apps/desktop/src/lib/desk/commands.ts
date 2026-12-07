// File-menu commands sent from a desk window (or a shortcut) to the view showing a document.
// The view that shows `docId` handles the command; anything unhandled falls back to the
// sender. See docs/REDESIGN.md 2.2.

import { get } from "svelte/store";
import type { Doc } from "./types";
import { editedDocs, setEdited } from "./edited";
import { loadWorking, removeWorking } from "./storage";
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
  | `tool:${string}`
  /** A Transform menu item, by its id in workspaces/transforms.ts. */
  | `transform:${string}`;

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
  if (command === "download" && doc.kind === "pdf") {
    // A PDF's page edits are kept as a working copy; Download gives that version.
    const working = await loadWorking(doc.id);
    if (working?.kind === "pdf" && working.data) {
      const binary = atob(working.data);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = doc.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      return;
    }
  }
  if (command === "save") {
    showToast(`${doc.name} is kept in this browser.`, [
      { label: ACTIONS.download, run: () => void downloadOriginal(doc) },
    ]);
  } else if (command === "revert") {
    if (!edited) {
      showToast(`${doc.name} has no edits to revert.`);
      return;
    }
    // No window shows the file: drop the kept edits directly.
    await removeWorking(doc.id);
    setEdited(doc.id, false);
    showToast(`Reverted ${doc.name} to the file you added.`);
  } else if (command === "print" || command === "find" || command.startsWith("tool:") || command.startsWith("transform:")) {
    showToast(`Open ${doc.name} in a window first.`);
  } else {
    await downloadOriginal(doc);
  }
}
