// The web archive host (docs/LARGE_FILES_PLAN.md 4B).
//
// ZIP, TAR, TAR.GZ and GZ are streamed from the stored `Blob` by the archive worker: no
// whole archive is read on this thread, a 5 GB Zip64 archive lists through ranged reads,
// and extraction goes straight into the folder the user picks. 7Z and RAR have no
// streaming reader in the browser, so they keep the in-memory cap and say so by refusing
// above it rather than pretending to stream.

import type { Doc } from "../../desk/types";
import { addGeneratedDoc, deskMetrics, openDoc } from "../../desk/state";
import { kindForExtension } from "../../desk/fileTypes";
import { openMenu } from "../../desk/menu";
import { readDocBlob } from "../../desk/storage";
import { downloadOriginal } from "../../desk/files";
import {
  extractArchive as extractArchiveBytes,
  listArchive as listArchiveBytes,
  openArchive,
  type ArchiveSession,
} from "../../desk/archiveCore";
import type { ExtractedFile } from "../../desk/archiveCoreWasm";
import { extractRar, listRar } from "../../desk/rarCore";
import { trackEvent, wrapHostErrors } from "../../desk/telemetry";
import {
  formatBytes,
} from "../../format";
import {
  openLimit,
  operationLimit,
  storageMessage,
  tooLargeAtOpen,
  tooLargeForOperation,
} from "../../limits";
import type { JobOptions } from "../../workspaces/jobs";
import type { ArchiveData, ArchiveEntry, ArchiveHost } from "../../workspaces/contracts";
import { get } from "svelte/store";

/** 7Z and RAR are read whole: this is the browser's in-memory cap for them. */
const MAX_MEMORY_ARCHIVE_BYTES = 512 * 1024 * 1024;
/** Extraction caps come from the shared limits file, never from a literal here. */
const MAX_EXTRACT_BYTES = operationLimit("archive.extractBytes", "web") ?? 1024 * 1024 * 1024;
const MAX_ZIP_EXTRACT_BYTES = operationLimit("archive.extractZip", "web") ?? 4 * 1024 * 1024 * 1024;
const MAX_EXTRACT_FILES = operationLimit("archive.extractFiles", "web") ?? 10_000;
/** A high ratio only refuses a real bomb, and only past this much output. */
const EXTREME_RATIO = 1000;
const RATIO_THRESHOLD = 256 * 1024 * 1024;

type StreamingKind = "zip" | "tar" | "tar.gz" | "gz";

interface DirectoryPickerWindow {
  showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<FileSystemDirectoryHandle>;
}

function streamingKind(name: string): StreamingKind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
  if (lower.endsWith(".zip")) return "zip";
  if (lower.endsWith(".tar")) return "tar";
  if (lower.endsWith(".gz")) return "gz";
  return null;
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function outputStem(name: string): string {
  return name.replace(/\.(tar\.gz|tgz|zip|tar|gz|7z|rar)$/i, "") || "archive";
}

async function freeSpaceBytes(): Promise<number | null> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (typeof estimate?.quota === "number" && typeof estimate?.usage === "number") {
      return Math.max(0, estimate.quota - estimate.usage);
    }
  } catch {
    // No storage estimate: there is nothing safe to compare against.
  }
  return null;
}

async function chooseDirectory(): Promise<FileSystemDirectoryHandle | null> {
  const picker = (window as unknown as DirectoryPickerWindow).showDirectoryPicker;
  if (!picker) return null;
  try {
    return await picker.call(window, { mode: "readwrite" });
  } catch (error) {
    // The user dismissing the panel is a real cancel: nothing has started.
    if ((error as { name?: string } | null)?.name === "AbortError") throw error;
    // A browser that exposes the API but blocks it falls back to the ZIP download.
    return null;
  }
}

async function writeDirectory(root: FileSystemDirectoryHandle, files: ExtractedFile[]): Promise<void> {
  for (const file of files) {
    const parts = file.name.split("/").filter(Boolean);
    if (!parts.length) continue;
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      directory = await directory.getDirectoryHandle(part, { create: true });
    }
    if (file.dir) {
      await directory.getDirectoryHandle(parts[parts.length - 1], { create: true });
      continue;
    }
    const handle = await directory.getFileHandle(parts[parts.length - 1], { create: true });
    const writable = await handle.createWritable();
    await writable.write(new Blob([file.bytes as unknown as BlobPart]));
    await writable.close();
  }
}

function tooManyFiles(): string {
  return tooLargeForOperation({
    operation: "archive.extractFiles",
    host: "web",
    cap: MAX_EXTRACT_FILES,
  });
}

function tooManyBytes(cap = MAX_EXTRACT_BYTES, zip = false): string {
  return tooLargeForOperation({
    operation: zip ? "archive.extractZip" : "archive.extractBytes",
    host: "web",
    cap,
    nextStep: "Open it in the desktop app.",
  });
}

export function createWebArchiveHost(doc: Doc): ArchiveHost {
  const streamed = streamingKind(doc.name) !== null;
  const isRar = doc.ext === "rar" || doc.name.toLowerCase().endsWith(".rar");
  let session: ArchiveSession | null = null;
  let sessionPromise: Promise<ArchiveSession> | null = null;
  let memoryEntries: ArchiveEntry[] | null = null;

  function resetSession(): void {
    session?.close();
    session = null;
    sessionPromise = null;
    memoryEntries = null;
  }

  function memoryGate(): void {
    if (doc.size > MAX_MEMORY_ARCHIVE_BYTES) {
      throw new Error(tooLargeAtOpen({ kind: "archive", size: doc.size, host: "web" }));
    }
  }

  /** Read a 7Z/RAR whole, after checking the Blob's real size (a link's record may be stale). */
  async function readMemoryBytes(): Promise<Uint8Array> {
    const blob = await readDocBlob(doc);
    if (!blob) throw new Error("This archive could not be read.");
    if (blob.size > MAX_MEMORY_ARCHIVE_BYTES) {
      throw new Error(tooLargeAtOpen({ kind: "archive", size: blob.size, host: "web" }));
    }
    return new Uint8Array(await blob.arrayBuffer());
  }

  /** Gate an extraction from the index alone, before the picker and before any entry is read. */
  async function gateSelection(selection: { files: number; bytes: number; encrypted: boolean }): Promise<void> {
    if (selection.encrypted) throw new Error("This ZIP is password-protected. Unlock it first.");
    if (selection.files > MAX_EXTRACT_FILES) throw new Error(tooManyFiles());
    const zip = /zip/i.test(session?.info?.format ?? "");
    const bytesCap = zip ? MAX_ZIP_EXTRACT_BYTES : MAX_EXTRACT_BYTES;
    if (selection.bytes > bytesCap) throw new Error(tooManyBytes(bytesCap, zip));
    const info = session?.info;
    const ratio = info && info.archiveBytes > 0 ? selection.bytes / info.archiveBytes : 0;
    if (ratio >= EXTREME_RATIO && selection.bytes >= RATIO_THRESHOLD) {
      throw new Error(tooLargeForOperation({
        operation: "archive.extractBytes",
        host: "web",
        cap: MAX_EXTRACT_BYTES,
        nextStep: "It expands far beyond its compressed size, so it may not be safe to extract.",
      }));
    }
    const free = await freeSpaceBytes();
    if (free !== null && selection.bytes > free) {
      throw new Error(storageMessage({ name: doc.name, size: selection.bytes, free }));
    }
  }

  async function ensureSession(options?: JobOptions): Promise<ArchiveSession> {
    if (session) return session;
    if (sessionPromise) return sessionPromise;
    sessionPromise = (async () => {
      const blob = await readDocBlob(doc);
      if (!blob) throw new Error("This archive could not be read.");
      const opened = await openArchive(blob, doc.name, options);
      session = opened.session;
      return opened.session;
    })();
    try {
      return await sessionPromise;
    } catch (error) {
      sessionPromise = null;
      throw error;
    }
  }

  /** Extract 7Z or RAR in memory: short archives, capped at the browser's memory limit. */
  async function extractMemory(
    only: string[] | undefined,
    job: JobOptions = {},
  ): Promise<{ files: ExtractedFile[]; summary: { files: number; bytes: number; skipped: number } }> {
    memoryGate();
    const bytes = await readMemoryBytes();
    const result = isRar
      ? await extractRar(bytes, doc.name, MAX_EXTRACT_FILES, MAX_EXTRACT_BYTES)
      : await extractArchiveBytes(bytes, doc.name, MAX_EXTRACT_FILES, MAX_EXTRACT_BYTES, job);
    if (!only?.length) return result;
    const keep = (name: string) => {
      const clean = name.replace(/\/+$/, "");
      return only.some((raw) => {
        const selected = raw.replace(/\/+$/, "");
        return clean === selected || clean.startsWith(`${selected}/`);
      });
    };
    return { ...result, files: result.files.filter((file) => keep(file.name)) };
  }

  async function listMemory(): Promise<ArchiveData> {
    memoryGate();
    const bytes = await readMemoryBytes();
    const data = isRar
      ? await listRar(bytes, doc.name)
      : await listArchiveBytes(bytes, doc.name);
    memoryEntries = data.entries;
    return {
      format: data.format,
      entries: data.entries,
      truncated: data.truncated,
      total: data.truncated ? undefined : data.entries.length,
    };
  }

  async function extractStreaming(
    only: string[] | undefined,
    job: JobOptions,
  ): Promise<string> {
    const active = await ensureSession();
    const selection = await active.selection(only);
    await gateSelection(selection);
    if (!selection.files) return "This archive has no files to extract.";

    const root = await chooseDirectory();
    if (root) {
      const result = await active.extract({
        only,
        directory: root,
        maxFiles: MAX_EXTRACT_FILES,
        maxBytes: MAX_EXTRACT_BYTES,
        signal: job.signal,
        onProgress: job.onProgress,
      });
      let message = `Extracted ${result.summary.files} file${result.summary.files === 1 ? "" : "s"} (${formatBytes(result.summary.bytes)}) into ${root.name}.`;
      if (result.summary.skipped) {
        message += ` ${result.summary.skipped} unsafe entr${result.summary.skipped === 1 ? "y was" : "ies were"} skipped.`;
      }
      return message;
    }

    const result = await active.extract({
      only,
      maxFiles: MAX_EXTRACT_FILES,
      maxBytes: MAX_EXTRACT_BYTES,
      signal: job.signal,
      onProgress: job.onProgress,
    });
    if (!result.blob) return "This archive has no files to extract.";
    const name = `${outputStem(doc.name)}.zip`;
    downloadBlob(result.blob, name);
    let message = `This browser has no folder picker. Saved ${result.summary.files} extracted file${result.summary.files === 1 ? "" : "s"} as ${name}.`;
    if (result.summary.skipped) {
      message += ` ${result.summary.skipped} unsafe entr${result.summary.skipped === 1 ? "y was" : "ies were"} skipped.`;
    }
    return message;
  }

  async function extractMemoryToDestination(
    only: string[] | undefined,
    job: JobOptions,
  ): Promise<string> {
    memoryGate();
    const root = await chooseDirectory();
    const result = await extractMemory(only, job);
    if (!result.files.length) {
      return result.summary.skipped
        ? "No safe files could be extracted from this archive."
        : "This archive has no files to extract.";
    }
    if (root) {
      await writeDirectory(root, result.files);
      let message = `Extracted ${result.files.length} file${result.files.length === 1 ? "" : "s"} into ${root.name}.`;
      if (result.summary.skipped) {
        message += ` ${result.summary.skipped} unsafe entr${result.summary.skipped === 1 ? "y was" : "ies were"} skipped.`;
      }
      return message;
    }
    const { createArchive } = await import("../../desk/archiveCore");
    const zip = await createArchive("zip", result.files.map((file) => ({
      name: file.name,
      bytes: file.bytes,
      dir: file.dir,
    })));
    const name = `${outputStem(doc.name)}.zip`;
    downloadBlob(new Blob([zip as unknown as BlobPart], { type: "application/zip" }), name);
    let message = `This browser has no folder picker. Saved ${result.files.length} extracted file${result.files.length === 1 ? "" : "s"} as ${name}.`;
    if (result.summary.skipped) {
      message += ` ${result.summary.skipped} unsafe entr${result.summary.skipped === 1 ? "y was" : "ies were"} skipped.`;
    }
    return message;
  }

  return wrapHostErrors("archive", {
    async list(options: JobOptions = {}): Promise<ArchiveData> {
      resetSession();
      const kind = streamingKind(doc.name);
      if (!kind) return listMemory();
      const active = await ensureSession(options);
      const info = active.info;
      return {
        format: info.format,
        entries: info.entries,
        truncated: info.total > info.entries.length,
        total: info.total,
      };
    },

    async listPage(offset: number, count: number): Promise<{ entries: ArchiveEntry[]; total: number }> {
      if (session) return session.listPage(offset, count);
      if (memoryEntries) {
        return { entries: memoryEntries.slice(offset, offset + count), total: memoryEntries.length };
      }
      return { entries: [], total: 0 };
    },

    async extract(options: { only?: string[]; ask?: boolean } & JobOptions = {}): Promise<string> {
      const job: JobOptions = { signal: options.signal, onProgress: options.onProgress };
      const kind = streamingKind(doc.name);
      const summary = !kind ? await extractMemoryToDestination(options.only, job) : await extractStreaming(options.only, job);
      trackEvent("archive_action", "extract");
      return summary;
    },

    async openEntry(name: string): Promise<void> {
      const kind = streamingKind(doc.name);
      if (!kind) {
        const result = await extractMemory([name]);
        const file = result.files.find((item) => !item.dir);
        if (!file) throw new Error("That entry could not be extracted.");
        await openGenerated(file.name, new Blob([file.bytes as unknown as BlobPart]));
        trackEvent("archive_action", "open_entry");
        return;
      }
      const active = await ensureSession();
      const selection = await active.selection([name]);
      if (!selection.files) throw new Error("That entry could not be extracted.");
      await gateSelection(selection);
      const entry = await active.openEntry(name, MAX_EXTRACT_BYTES);
      await openGenerated(entry.name, entry.blob);
      trackEvent("archive_action", "open_entry");
    },

    async saveCopy(): Promise<void> {
      await downloadOriginal(doc);
    },

    showMenu(x, y, items) {
      openMenu(x, y, items);
    },

    // Only the streamed formats can really stop. 7Z and RAR finish in memory, so the
    // workspace must not offer a Cancel button that only hides the work.
    cancellableList: streamed,
    cancellableExtract: streamed,

    dispose(): void {
      resetSession();
    },
  } as ArchiveHost & {
    dispose(): void;
    cancellableList: boolean;
    cancellableExtract: boolean;
  }, { kind: doc.kind, ext: doc.ext });
}

async function openGenerated(name: string, blob: Blob): Promise<void> {
  const base = name.split("/").pop() || name;
  const ext = base.split(".").pop()?.toLowerCase() ?? "";
  const kind = kindForExtension(ext);
  if (!kind) throw new Error(`EditFiles can't open .${ext} files. Use Extract All to save it.`);
  const added = await addGeneratedDoc(base, blob, kind, ext);
  const { w, h } = get(deskMetrics);
  openDoc(added.id, w, h);
}
