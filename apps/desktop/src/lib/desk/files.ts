import { get, writable } from "svelte/store";
import { deskMetrics, importFiles, importSummary, type ImportResult } from "./state";
import type { JobOptions, JobProgress } from "../workspaces/jobs";
import { showToast } from "./ui";
import { editedDocs } from "./edited";
import { ACCEPT_ATTRIBUTE } from "./fileTypes";

export function selectFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.accept = accept;
    input.style.display = "none";
    document.body.appendChild(input);
    const finish = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.onchange = () => finish([...(input.files ?? [])]);
    input.addEventListener("cancel", () => finish([]), { once: true });
    input.click();
  });
}

/** The one import job on the desk, so every entry point shows the same progress and Cancel. */
export interface ImportJob {
  active: boolean;
  label: string;
  done: number;
  total?: number;
}

export const importJob = writable<ImportJob>({ active: false, label: "", done: 0 });

let controller: AbortController | null = null;

/** Cancel the copy that is running. Files that finished before it stay on the desk. */
export function cancelImportJob(): void {
  controller?.abort();
}

/**
 * Copy `files` in, with progress and Cancel. Every Open, drop and Add Files path goes through
 * here so no entry point can start an un-cancellable copy.
 */
export async function runImport(
  files: File[],
  mode: "open" | "desktop",
  point?: { x: number; y: number } | null,
): Promise<ImportResult | null> {
  if (controller) {
    showToast("Files are still being added.");
    return null;
  }
  const current = new AbortController();
  controller = current;
  importJob.set({ active: true, label: "Adding files…", done: 0, total: files.length });
  const metrics = get(deskMetrics);
  const options: JobOptions = {
    signal: current.signal,
    onProgress: (progress: JobProgress) => {
      importJob.set({ active: true, label: progress.label, done: progress.done, total: progress.total });
    },
  };
  try {
    const result = await importFiles(files, {
      mode,
      point,
      deskW: metrics.w,
      deskH: metrics.h,
      ...options,
    });
    showToast(importSummary(result, mode));
    return result;
  } catch (error) {
    showToast(error instanceof Error ? error.message : "The files could not be added.");
    return null;
  } finally {
    controller = null;
    importJob.set({ active: false, label: "", done: 0 });
  }
}

export async function pickFiles(mode: "open" | "desktop", point?: { x: number; y: number } | null) {
  const files = await selectFiles(ACCEPT_ATTRIBUTE, true);
  if (!files.length) return;
  await runImport(files, mode, point);
}

export async function downloadOriginal(doc: import("./types").Doc): Promise<void> {
  const { readDocBlob } = await import("./storage");
  const blob = await readDocBlob(doc);
  if (!blob) {
    showToast("This file could not be read.");
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = doc.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  showToast(
    get(editedDocs).has(doc.id)
      ? `Downloaded the original ${doc.name}, without your edits.`
      : `Downloaded ${doc.name}.`,
  );
}
