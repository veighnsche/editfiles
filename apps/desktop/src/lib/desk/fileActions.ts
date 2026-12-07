// One file menu for every file surface on the desk (desktop icon, Files row, window title),
// in one order, plus the actions that work on several files at once (docs/REDESIGN.md 1.2).

import { get } from "svelte/store";
import type { Doc, MenuItem } from "./types";
import { ACTIONS, copyName } from "../vocabulary.ts";
import {
  addGeneratedDoc,
  deleteDoc,
  deskMetrics,
  docs,
  icons,
  openDoc,
  openPage,
  placeIcon,
  removeIcon,
  renameDoc,
} from "./state";
import { editedDocs } from "./edited";
import { downloadOriginal } from "./files";
import { runDocCommand } from "./commands";
import { readDocBlob, readDocBytes } from "./storage";
import { askConfirm, askName, showToast } from "./ui";
import { docKindLabel, formatBytes } from "./labels";

function metrics() {
  return get(deskMetrics);
}

/** Where a file came from, for its tag in Files. */
export function originTag(doc: Doc): string {
  if (doc.source === "sample") return "Example";
  if (doc.origin === "created") return "Created";
  if (doc.origin === "batch") return "Batch output";
  return "Imported";
}

export function openFile(doc: Doc) {
  const { w, h } = metrics();
  openDoc(doc.id, w, h);
}

export function renameFile(doc: Doc) {
  askName({
    title: ACTIONS.rename.replace("…", ""),
    label: "Name",
    value: doc.name,
    confirm: "Rename",
    selectStem: true,
    run: (name) => {
      try {
        renameDoc(doc.id, name);
      } catch (error) {
        showToast(error instanceof Error ? error.message : "The file could not be renamed.");
      }
    },
  });
}

export async function duplicateFile(doc: Doc) {
  try {
    const blob = await readDocBlob(doc);
    if (!blob) throw new Error("This file could not be read.");
    const copy = await addGeneratedDoc(copyName(doc.name), blob, doc.kind, doc.ext, doc.origin === "batch" ? "batch" : "created");
    showToast(`Made ${copy.name}.`, [{ label: ACTIONS.openFile, run: () => openFile(copy) }]);
  } catch (error) {
    showToast(error instanceof Error ? error.message : "The file could not be duplicated.");
  }
}

export function addToDesktop(doc: Doc) {
  const { w, h } = metrics();
  placeIcon(doc.id, null, w, h);
  showToast(`${doc.name} is on the desktop.`);
}

/** Remove an icon; the file stays in Files and Undo puts the icon back where it was. */
export function removeFromDesktop(doc: Doc) {
  const point = get(icons)[doc.id];
  removeIcon(doc.id);
  showToast("Removed from the desktop. It's still in Files.", [
    {
      label: ACTIONS.undo,
      run: () => {
        const { w, h } = metrics();
        placeIcon(doc.id, point ?? null, w, h);
      },
    },
  ]);
}

export function showInfo(doc: Doc) {
  const edited = get(editedDocs).has(doc.id);
  const parts = [doc.name, docKindLabel(doc.kind), formatBytes(doc.size), originTag(doc)];
  if (edited) parts.push("Edited");
  if (doc.pages) parts.push(`${doc.pages} pages`);
  showToast(`${parts.join(" · ")}. Kept in this browser.`);
}

/** Share… where the browser can share files (the system share sheet). */
export function canShareFiles(): boolean {
  if (typeof navigator === "undefined" || !("canShare" in navigator)) return false;
  try {
    return navigator.canShare({ files: [new File([""], "test.txt", { type: "text/plain" })] });
  } catch {
    return false;
  }
}

async function shareFile(doc: Doc) {
  try {
    const blob = await readDocBlob(doc);
    if (!blob) throw new Error("This file could not be read.");
    await navigator.share({ files: [new File([blob], doc.name, { type: blob.type })], title: doc.name });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    showToast(error instanceof Error ? error.message : "This file could not be shared.");
  }
}

export function confirmDelete(list: Doc[]) {
  const deletable = list.filter((doc) => doc.source !== "sample");
  if (!deletable.length) {
    showToast("Examples can't be deleted.");
    return;
  }
  const one = deletable.length === 1;
  askConfirm({
    title: "Delete from EditFiles",
    message: one
      ? `Delete “${deletable[0].name}” from EditFiles? Its windows close and it is removed from this browser. This can't be undone.`
      : `Delete ${deletable.length} files from EditFiles? Their windows close and they are removed from this browser. This can't be undone.`,
    confirm: "Delete",
    danger: true,
    run: async () => {
      try {
        for (const doc of deletable) await deleteDoc(doc.id);
        showToast(one ? `Deleted ${deletable[0].name}.` : `Deleted ${deletable.length} files.`);
      } catch (error) {
        showToast(error instanceof Error ? error.message : "The file could not be deleted.");
      }
    },
  });
}

/**
 * The shared file menu: Open · Download · Download original · Share… · — · Rename… ·
 * Duplicate · Add to / Remove from desktop · — · Revert to original · Get info · — ·
 * Delete from EditFiles…
 */
export function fileMenuItems(doc: Doc): MenuItem[] {
  const edited = get(editedDocs).has(doc.id);
  const onDesktop = doc.id in get(icons);
  const example = doc.source === "sample";
  return [
    { label: ACTIONS.openFile, icon: "open", action: () => openFile(doc) },
    { label: ACTIONS.download, icon: "download", action: () => void runDocCommand(doc, "download") },
    ...(edited ? [{ label: ACTIONS.downloadOriginal, icon: "download", action: () => void downloadOriginal(doc) }] : []),
    ...(canShareFiles() ? [{ label: "Share…", icon: "share", action: () => void shareFile(doc) }] : []),
    { separator: true },
    { label: ACTIONS.rename, icon: "tag", disabled: example, action: () => renameFile(doc) },
    { label: ACTIONS.duplicate, icon: "copy", action: () => void duplicateFile(doc) },
    onDesktop
      ? { label: ACTIONS.removeFromDesktop, icon: "close", action: () => removeFromDesktop(doc) }
      : { label: ACTIONS.addToDesktop, icon: "plus", action: () => addToDesktop(doc) },
    { separator: true },
    ...(edited ? [{ label: "Revert to original", icon: "undo", action: () => void runDocCommand(doc, "revert") }] : []),
    { label: ACTIONS.getInfo, icon: "info", action: () => showInfo(doc) },
    ...(example
      ? []
      : [{ separator: true }, { label: ACTIONS.deleteFromEditFiles, icon: "trash", danger: true, action: () => confirmDelete([doc]) }]),
  ];
}

// ---- Several files at once: the Files multi-select toolbar ----

export function openFiles(list: Doc[]) {
  for (const doc of list) openFile(doc);
}

export async function downloadFiles(list: Doc[]) {
  for (const doc of list) await runDocCommand(doc, "download");
}

/** Combine PDFs…: the selected PDFs, in Files order, into one new PDF. */
export async function combinePdfs(list: Doc[]) {
  const pdfs = list.filter((doc) => doc.kind === "pdf");
  if (pdfs.length < 2) {
    showToast("Select two or more PDFs to combine.");
    return;
  }
  showToast(`Combining ${pdfs.length} PDFs…`);
  try {
    const { mergePdfs } = await import("../pdf/pdfCore");
    const sources = await Promise.all(pdfs.map((doc) => readDocBytes(doc)));
    const output = await mergePdfs(sources);
    const blob = new Blob([output.slice().buffer as ArrayBuffer], { type: "application/pdf" });
    const doc = await addGeneratedDoc("Combined.pdf", blob, "pdf", "pdf");
    showToast(`Made ${doc.name} from ${pdfs.length} PDFs. The originals are unchanged.`, [
      { label: ACTIONS.openFile, run: () => openFile(doc) },
    ]);
  } catch (error) {
    showToast(error instanceof Error ? error.message : "These PDFs could not be combined.");
  }
}

/** Compress…: the selected files into one ZIP archive in Files. */
export async function compressFiles(list: Doc[]) {
  if (!list.length) return;
  showToast(`Compressing ${list.length} ${list.length === 1 ? "file" : "files"}…`);
  try {
    const { createArchive } = await import("./archiveCore");
    const entries = await Promise.all(
      list.map(async (doc) => ({ name: doc.name, bytes: await readDocBytes(doc), dir: false })),
    );
    const bytes = await createArchive("zip", entries);
    const name = list.length === 1 ? `${list[0].name.replace(/\.[^.]+$/, "")}.zip` : "Archive.zip";
    const doc = await addGeneratedDoc(name, new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/zip" }), "archive", "zip");
    showToast(`Made ${doc.name}.`, [{ label: ACTIONS.openFile, run: () => openFile(doc) }]);
  } catch (error) {
    showToast(error instanceof Error ? error.message : "The archive could not be made.");
  }
}

/** Batch…: opens Batch with the selected images, video, audio, text and spreadsheet files. */
export function startBatch(list: Doc[] = []) {
  const { w, h } = metrics();
  const batchable = new Set(["image", "media", "text", "table"]);
  const seed = list.filter((doc) => batchable.has(doc.kind)).map((doc) => `doc:${doc.id}`);
  if (list.length && !seed.length) showToast("Batch works on images, video and audio, text and spreadsheets.");
  openPage("batch", w, h, { seed });
}

/** Every file, for Search. */
export function allFiles(): Doc[] {
  return get(docs);
}
