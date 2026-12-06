// Which stored files have edits that differ from what was imported (docs/REDESIGN.md 2.3).
// Drives "— Edited" in window titles and the Edited tag in Files.

import { writable } from "svelte/store";

export const editedDocs = writable<ReadonlySet<string>>(new Set());

export function setEdited(docId: string, edited: boolean) {
  editedDocs.update((current) => {
    if (current.has(docId) === edited) return current;
    const next = new Set(current);
    if (edited) next.add(docId);
    else next.delete(docId);
    return next;
  });
}

/**
 * Seed from stored working copies. A copy written before the edited flag existed counts as
 * edited, since it may hold changes and Download gives the edited version.
 */
export function initEdited(copies: { docId: string; edited?: boolean }[]) {
  editedDocs.set(new Set(copies.filter((copy) => copy.edited !== false).map((copy) => copy.docId)));
}
