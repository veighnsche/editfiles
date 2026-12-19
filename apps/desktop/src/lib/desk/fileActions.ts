// One file menu for every file surface on the desk (desktop icon, Files row, window title),
// in one order, plus the actions that work on several files at once (docs/REDESIGN.md 1.2).

import { get } from "svelte/store";
import type { Doc } from "./types";
import type { MenuItem } from "./menu";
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
import { createNew, openNewChooser } from "./create";
import { BLANK_OPTIONS, TEMPLATE_OPTIONS } from "../newChoices";
import { reportError, trackEvent } from "./telemetry";

function metrics() {
  return get(deskMetrics);
}

/** Where a file came from, for its tag in Files. */
export function originTag(doc: Doc): string {
  if (doc.source === "sample") return "Example";
  if (doc.link) return "Linked";
  if (doc.sessionOnly) return "This session";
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
    reportError(error, { subsystem: "storage", operation: "duplicate_file", kind: doc.kind, ext: doc.ext });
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
    reportError(error, { subsystem: "share", operation: "share_file", kind: doc.kind, ext: doc.ext });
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
        reportError(error, { subsystem: "storage", operation: "delete_file" });
        showToast(error instanceof Error ? error.message : "The file could not be deleted.");
      }
    },
  });
}

/**
 * The shared file menu, in 3 groups (2 for examples), docs/VISUAL_AUDIT.md 2.11 §5:
 * Open · Download · Download Original · Share… · — · Rename… · Duplicate ·
 * Add to / Remove from Desktop · Revert to Original · Get Info · — · Delete from EditFiles….
 * Pass `open: false` for the window title's file menu, which has no Open.
 */
export function fileMenuItems(doc: Doc, options: { open?: boolean } = {}): MenuItem[] {
  const edited = get(editedDocs).has(doc.id);
  const onDesktop = doc.id in get(icons);
  const example = doc.source === "sample";
  return [
    ...(options.open === false ? [] : [{ label: ACTIONS.openFile, action: () => openFile(doc) }]),
    { label: ACTIONS.download, icon: "download", action: () => void runDocCommand(doc, "download") },
    ...(edited ? [{ label: ACTIONS.downloadOriginal, action: () => void downloadOriginal(doc) }] : []),
    ...(canShareFiles() ? [{ label: "Share…", icon: "share", action: () => void shareFile(doc) }] : []),
    { separator: true },
    { label: ACTIONS.rename, icon: "tag", disabled: example, action: () => renameFile(doc) },
    { label: ACTIONS.duplicate, action: () => void duplicateFile(doc) },
    onDesktop
      ? { label: ACTIONS.removeFromDesktop, action: () => removeFromDesktop(doc) }
      : { label: ACTIONS.addToDesktop, action: () => addToDesktop(doc) },
    ...(edited ? [{ label: ACTIONS.revert, action: () => void runDocCommand(doc, "revert") }] : []),
    { label: ACTIONS.getInfo, icon: "info", action: () => showInfo(doc) },
    ...(example
      ? []
      : [{ separator: true }, { label: ACTIONS.deleteFromEditFiles, icon: "trash", danger: true, action: () => confirmDelete([doc]) }]),
  ];
}

/** Files multi-select: Open · Download · Batch… · Combine PDFs… · Compress Files… · — · Delete from EditFiles…. */
export function multiFileMenuItems(list: Doc[]): MenuItem[] {
  return [
    { label: ACTIONS.openFile, action: () => openFiles(list) },
    { label: ACTIONS.download, icon: "download", action: () => void downloadFiles(list) },
    { label: ACTIONS.batch, icon: "stack", action: () => startBatch(list) },
    {
      label: ACTIONS.combinePdfs,
      icon: "combine",
      disabled: list.filter((doc) => doc.kind === "pdf").length < 2,
      action: () => void combinePdfs(list),
    },
    { label: ACTIONS.compressFiles, icon: "compress", action: () => void compressFiles(list) },
    { separator: true },
    { label: ACTIONS.deleteFromEditFiles, icon: "trash", danger: true, action: () => confirmDelete(list) },
  ];
}

/** The file types a blank file or template has an icon of its own for; others get a spacer. */
const NEW_ICONS = new Set(["file-text", "file-csv", "file-pdf", "file-doc", "file-xls", "file-image", "file-code", "file-html"]);

/** New… · — · Text Document · Spreadsheet · PDF Document · templates (2.11 §7). */
export function newMenuItems(): MenuItem[] {
  return [
    { label: ACTIONS.new, icon: "plus", shortcut: "Alt N", action: openNewChooser },
    { separator: true },
    ...[...BLANK_OPTIONS, ...TEMPLATE_OPTIONS].map((option) => ({
      label: option.menuLabel ?? option.label,
      icon: NEW_ICONS.has(option.icon) ? option.icon : undefined,
      action: () => void createNew(option.id),
    })),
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
    trackEvent("pdf_combine", "files", pdfs.length);
    showToast(`Made ${doc.name} from ${pdfs.length} PDFs. The originals are unchanged.`, [
      { label: ACTIONS.openFile, run: () => openFile(doc) },
    ]);
  } catch (error) {
    reportError(error, { subsystem: "pdf", operation: "combine_pdfs", kind: "pdf", ext: "pdf" });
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
    trackEvent("archive_action", "compress", list.length);
    showToast(`Made ${doc.name}.`, [{ label: ACTIONS.openFile, run: () => openFile(doc) }]);
  } catch (error) {
    reportError(error, { subsystem: "archive", operation: "compress_files", kind: "archive", ext: "zip" });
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
