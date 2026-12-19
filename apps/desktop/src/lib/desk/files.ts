import { get, writable } from "svelte/store";
import { deskMetrics, importFiles, importSummary, type ImportResult } from "./state";
import type { JobOptions, JobProgress } from "../workspaces/jobs";
import { showToast } from "./ui";
import { editedDocs } from "./edited";
import { ACCEPT_ATTRIBUTE } from "./fileTypes";
import { reportError, trackEvent } from "./telemetry";

export interface PickedFile {
  file: File;
  handle: FileSystemFileHandle | null;
}

/** Chromium can hand back a handle, so a big file never has to be copied into storage. */
export async function selectFilesWithHandles(multiple = true): Promise<PickedFile[]> {
  const picker = (window as unknown as {
    showOpenFilePicker?: (options: { multiple: boolean }) => Promise<FileSystemFileHandle[]>;
  }).showOpenFilePicker;
  if (picker && !navigator.webdriver) {
    try {
      const handles = await picker({ multiple });
      return await Promise.all(
        handles.map(async (handle) => ({ file: await handle.getFile(), handle })),
      );
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "AbortError") return [];
      // Fall back to the input if the picker is blocked by a policy.
    }
  }
  const files = await selectFiles(ACCEPT_ATTRIBUTE, multiple);
  return files.map((file) => ({ file, handle: null }));
}

/** Files from a drop, with Chromium handles when the browser offers them. */
export async function dropFiles(dataTransfer: DataTransfer): Promise<PickedFile[]> {
  const items = [...dataTransfer.items].filter((item) => item.kind === "file");
  const withHandles = items.some(
    (item) => typeof (item as DataTransferItem & { getAsFileSystemHandle?: unknown }).getAsFileSystemHandle === "function",
  );
  if (withHandles) {
    const picked: PickedFile[] = [];
    for (const item of items) {
      const handle = await (item as DataTransferItem & {
        getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
      }).getAsFileSystemHandle?.().catch(() => null);
      if (handle?.kind === "file") {
        picked.push({ file: await (handle as FileSystemFileHandle).getFile(), handle: handle as FileSystemFileHandle });
      } else {
        const file = item.getAsFile();
        if (file) picked.push({ file, handle: null });
      }
    }
    return picked;
  }
  return [...dataTransfer.files].map((file) => ({ file, handle: null }));
}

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
  links?: (FileSystemFileHandle | null)[],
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
      ...(links ? { links } : {}),
    });
    showToast(importSummary(result, mode));
    return result;
  } catch (error) {
    reportError(error, { subsystem: "import", operation: "run_import" });
    showToast(error instanceof Error ? error.message : "The files could not be added.");
    return null;
  } finally {
    controller = null;
    importJob.set({ active: false, label: "", done: 0 });
  }
}

export async function pickFiles(mode: "open" | "desktop", point?: { x: number; y: number } | null) {
  const picked = await selectFilesWithHandles(true);
  if (!picked.length) return;
  await runImport(
    picked.map((item) => item.file),
    mode,
    point,
    picked.map((item) => item.handle),
  );
}

export async function downloadOriginal(doc: import("./types").Doc): Promise<void> {
  const { readDocBlob } = await import("./storage");
  let blob: Blob | null;
  try {
    blob = await readDocBlob(doc);
  } catch (error) {
    reportError(error, { subsystem: "storage", operation: "download_original", kind: doc.kind, ext: doc.ext });
    showToast(error instanceof Error ? error.message : "This file could not be read.");
    return;
  }
  if (!blob) {
    reportError(new Error("Missing document blob on downloadOriginal"), { subsystem: "storage", operation: "download_original", kind: doc.kind, ext: doc.ext });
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
  trackEvent("file_export", `download:${doc.kind}`);
  showToast(
    get(editedDocs).has(doc.id)
      ? `Downloaded the original ${doc.name}, without your edits.`
      : `Downloaded ${doc.name}.`,
  );
}
