import type { Doc, Workspace } from "./types";
import { checkJob, isJobCancelled, JobCancelledError, reportProgress, type JobOptions } from "../workspaces/jobs";
import { reportError, reportWorkerError } from "./telemetry";

const DB_NAME = "editfiles-desk";
const DB_VERSION = 1;
const DOCS = "docs";
const WORKSPACE = "workspace";
const WORKING = "working";
const BLOBS = "blobs";

let dbPromise: Promise<IDBDatabase> | null = null;
let opfsRoot: Promise<FileSystemDirectoryHandle> | null = null;
// Set only when OPFS itself cannot be opened. A single failed write (for example a quota
// error) must never stop reads of files that are already stored there.
let opfsUnavailable = false;
// Only the tab holding the desk writer lock may change stored data. Every write below
// refuses until the desk has claimed that lock, so a blocked second tab can never
// overwrite the live tab's files or layout.
let writable = false;
// Safari and Firefox: a file too large to copy is kept as a File for this tab only.
const sessionFiles = new Map<string, File>();

export function keepSessionFile(id: string, file: File) {
  sessionFiles.set(id, file);
}

export function forgetSessionFile(id: string) {
  sessionFiles.delete(id);
}

export function hasSessionFile(id: string): boolean {
  return sessionFiles.has(id);
}

export class StorageWriteError extends Error {}

export const NOT_WRITER_MESSAGE =
  "EditFiles is open in another tab. Close that tab, then reload this one to make changes here.";

export function setStorageWritable(value: boolean) {
  writable = value;
}

export function isStorageWritable(): boolean {
  return writable;
}

function assertWritable() {
  if (!writable) throw new StorageWriteError(NOT_WRITER_MESSAGE);
}

function quotaMessage(error: unknown): string {
  const name = (error as { name?: string } | null)?.name ?? "";
  return name === "QuotaExceededError"
    ? "Browser storage is full. Remove some files from the desk, or use the desktop app for large files."
    : "Browser storage refused to save this file.";
}

function hasBrowserStorage(): boolean {
  return typeof window !== "undefined" && typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DOCS)) db.createObjectStore(DOCS, { keyPath: "id" });
      if (!db.objectStoreNames.contains(WORKSPACE)) db.createObjectStore(WORKSPACE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(WORKING)) db.createObjectStore(WORKING, { keyPath: "docId" });
      if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  // Let a later call retry after a failed open instead of caching the failure.
  dbPromise.catch((error) => {
    dbPromise = null;
    reportError(error, { subsystem: "storage", operation: "idb_open" });
  });
  return dbPromise;
}

/** Read from one store. Read failures resolve to null so callers can fall back. */
async function readStore<T>(
  store: string,
  run: (objectStore: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  if (!hasBrowserStorage()) return null;
  try {
    const db = await openDb();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(store, "readonly");
      const request = run(tx.objectStore(store));
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return null;
  }
}

/**
 * Write to one or more stores in a single transaction. Resolves only once the transaction
 * has committed (quota is often enforced at commit) and throws a StorageWriteError otherwise.
 */
async function writeStores(
  stores: string | string[],
  run: (tx: IDBTransaction) => void,
): Promise<void> {
  assertWritable();
  if (!hasBrowserStorage()) throw new StorageWriteError("This browser has no storage for the desk.");
  let db: IDBDatabase;
  try {
    db = await openDb();
  } catch (error) {
    throw new StorageWriteError(quotaMessage(error));
  }
  await new Promise<void>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(stores, "readwrite");
      run(tx);
    } catch (error) {
      reject(new StorageWriteError(quotaMessage(error)));
      return;
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new StorageWriteError(quotaMessage(tx.error)));
    tx.onabort = () => reject(new StorageWriteError(quotaMessage(tx.error)));
  });
}

async function opfsDirectory(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory || opfsUnavailable) return null;
  if (!opfsRoot) {
    opfsRoot = navigator.storage.getDirectory().then(async (root) => root.getDirectoryHandle("editfiles", { create: true }));
  }
  try {
    return await opfsRoot;
  } catch {
    opfsUnavailable = true;
    return null;
  }
}

function opfsCanWrite(): boolean {
  // Some Safari versions expose OPFS but not createWritable on the main thread. Detect that
  // before creating a file handle, so no empty file is left behind.
  return typeof FileSystemFileHandle !== "undefined"
    && typeof (FileSystemFileHandle.prototype as { createWritable?: unknown }).createWritable === "function";
}

async function writeBlobOpfs(id: string, blob: Blob): Promise<boolean> {
  if (!opfsCanWrite()) return false;
  const directory = await opfsDirectory();
  if (!directory) return false;
  try {
    const handle = await directory.getFileHandle(id, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(blob);
      await writable.close();
    } catch (error) {
      await writable.abort?.().catch(() => undefined);
      throw error;
    }
    return true;
  } catch {
    // Never leave a partial or empty file: it would shadow the IndexedDB copy on read.
    await directory.removeEntry(id).catch(() => undefined);
    return false;
  }
}

async function readBlobOpfs(id: string, expectedSize?: number): Promise<Blob | null> {
  const directory = await opfsDirectory();
  if (!directory) return null;
  try {
    const handle = await directory.getFileHandle(id);
    const file = await handle.getFile();
    // An empty or short file is a leftover from a failed write, not the stored document.
    if (expectedSize !== undefined && expectedSize > 0 && file.size !== expectedSize) return null;
    return file;
  } catch {
    return null;
  }
}

async function deleteBlobOpfs(id: string): Promise<void> {
  const directory = await opfsDirectory();
  if (!directory) return;
  try {
    await directory.removeEntry(id);
  } catch {
    /* already absent */
  }
}

export async function listDocs(): Promise<Doc[]> {
  const docs = await readStore<Doc[]>(DOCS, (store) => store.getAll());
  return docs ?? [];
}

export async function saveDoc(doc: Doc): Promise<void> {
  const { ...meta } = doc;
  await writeStores(DOCS, (tx) => tx.objectStore(DOCS).put(meta));
}

export async function removeDoc(id: string, blobKey?: string): Promise<void> {
  await writeStores(DOCS, (tx) => tx.objectStore(DOCS).delete(id));
  forgetSessionFile(id);
  await deleteBlob(blobKey ?? id);
}

/** Store a document's bytes. Throws a StorageWriteError when nothing could be stored. */
export async function saveDocBlob(id: string, blob: Blob): Promise<void> {
  assertWritable();
  const written = await writeBlobOpfs(id, blob);
  if (written) {
    // Drop any older IndexedDB copy so the two stores never disagree.
    await writeStores(BLOBS, (tx) => tx.objectStore(BLOBS).delete(id)).catch(() => undefined);
    return;
  }
  await writeStores(BLOBS, (tx) => tx.objectStore(BLOBS).put(blob, id));
}

type WorkerOutcome =
  | { status: "done" }
  | { status: "aborted" }
  | { status: "unavailable" }
  | { status: "error"; name?: string };

/** How long a cancelled copy gets to clean up before its worker is stopped. */
const WORKER_ABORT_GRACE_MS = 5000;

function writeBlobViaWorker(id: string, blob: Blob, options: JobOptions): Promise<WorkerOutcome> {
  if (typeof Worker === "undefined") return Promise.resolve({ status: "unavailable" });
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./opfs-worker.ts", import.meta.url), { type: "module" });
    } catch {
      resolve({ status: "unavailable" });
      return;
    }
    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: WorkerOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      options.signal?.removeEventListener("abort", onAbort);
      worker.terminate();
      resolve(outcome);
    };
    const onAbort = () => {
      worker.postMessage({ type: "abort" });
      graceTimer = setTimeout(() => finish({ status: "aborted" }), WORKER_ABORT_GRACE_MS);
    };
    worker.onmessage = (event: MessageEvent<{ type: string; written?: number; total?: number; name?: string; aborted?: boolean; unsupported?: boolean }>) => {
      const message = event.data;
      if (message.type === "progress") {
        reportProgress(options, { done: message.written ?? 0, total: message.total, label: "" });
      } else if (message.type === "done") {
        finish({ status: "done" });
      } else if (message.type === "error") {
        if (message.aborted) finish({ status: "aborted" });
        else if (message.unsupported) finish({ status: "unavailable" });
        else finish({ status: "error", name: message.name });
      }
    };
    worker.onerror = (event: ErrorEvent) => {
      reportWorkerError("storage", event, "opfs_worker_crash");
      finish({ status: "unavailable" });
    };
    if (options.signal?.aborted) {
      finish({ status: "aborted" });
      return;
    }
    options.signal?.addEventListener("abort", onAbort, { once: true });
    worker.postMessage({ type: "write", id, file: blob });
  });
}

/**
 * Store a document's bytes without holding them in memory, reporting bytes written as
 * `done` of `total`. OPFS goes through a worker (Safari only allows a sync access handle
 * there); without one it falls back to a main-thread write, and to IndexedDB only when OPFS
 * is not available. Cancelling removes the partial file and throws a JobCancelledError.
 */
export async function saveDocBlobStreamed(id: string, blob: Blob, options: JobOptions = {}): Promise<void> {
  assertWritable();
  checkJob(options.signal);
  if (await opfsDirectory()) {
    const outcome = await writeBlobViaWorker(id, blob, options);
    if (outcome.status === "done") {
      await writeStores(BLOBS, (tx) => tx.objectStore(BLOBS).delete(id)).catch(() => undefined);
      return;
    }
    if (outcome.status === "aborted") {
      await deleteBlobOpfs(id);
      throw new JobCancelledError();
    }
    if (outcome.status === "error" && outcome.name === "QuotaExceededError") {
      await deleteBlobOpfs(id);
      throw new StorageWriteError(quotaMessage({ name: outcome.name }));
    }
    await deleteBlobOpfs(id);
  }
  try {
    checkJob(options.signal);
    const written = await writeBlobOpfs(id, blob);
    if (written) {
      checkJob(options.signal);
      await writeStores(BLOBS, (tx) => tx.objectStore(BLOBS).delete(id)).catch(() => undefined);
      return;
    }
    await writeStores(BLOBS, (tx) => tx.objectStore(BLOBS).put(blob, id));
    checkJob(options.signal);
  } catch (error) {
    if (isJobCancelled(error)) await deleteBlob(id).catch(() => undefined);
    throw error;
  }
}

type PermissionHandle = FileSystemFileHandle & {
  queryPermission?: (descriptor: { mode: "read" }) => Promise<PermissionState>;
  requestPermission?: (descriptor: { mode: "read" }) => Promise<PermissionState>;
};

async function linkedFile(doc: Doc): Promise<Blob> {
  const handle = doc.link as PermissionHandle | undefined;
  if (!handle) throw new Error("This linked file is no longer available.");
  // OPFS handles and some test handles have no permission API; they are already readable.
  if (!handle.queryPermission) return handle.getFile();
  let permission: PermissionState = await handle.queryPermission({ mode: "read" }).catch(() => "prompt");
  if (permission !== "granted") {
    permission = await handle.requestPermission?.({ mode: "read" }).catch(() => "denied") ?? "denied";
  }
  if (permission !== "granted") {
    throw new Error("EditFiles needs permission to read this linked file again. Choose it from Files to reconnect.");
  }
  return handle.getFile();
}

export async function readDocBlob(doc: Doc): Promise<Blob | null> {
  if (doc.source === "sample") {
    if (!doc.src) return null;
    try {
      const response = await fetch(doc.src);
      if (!response.ok) return null;
      return await response.blob();
    } catch {
      return null;
    }
  }
  if (doc.link) {
    try {
      return await linkedFile(doc);
    } catch (error) {
      throw error instanceof Error ? error : new Error("This linked file could not be read.");
    }
  }
  if (doc.sessionOnly) {
    return sessionFiles.get(doc.id) ?? null;
  }
  const key = doc.blobKey ?? doc.id;
  const opfs = await readBlobOpfs(key, doc.size);
  if (opfs) return opfs;
  return readStore<Blob>(BLOBS, (store) => store.get(key));
}

export async function readDocBytes(doc: Doc): Promise<Uint8Array> {
  const blob = await readDocBlob(doc);
  if (!blob) throw new Error("This file could not be read.");
  return new Uint8Array(await blob.arrayBuffer());
}

export async function readDocText(doc: Doc): Promise<string> {
  const blob = await readDocBlob(doc);
  if (!blob) throw new Error("This file could not be read.");
  return blob.text();
}

export async function readDocUrl(doc: Doc): Promise<string> {
  if (doc.source === "sample" && doc.src) return doc.src;
  const blob = await readDocBlob(doc);
  if (!blob) throw new Error("This file could not be read.");
  return URL.createObjectURL(blob);
}

export async function deleteBlob(id: string): Promise<void> {
  assertWritable();
  await deleteBlobOpfs(id);
  await writeStores(BLOBS, (tx) => tx.objectStore(BLOBS).delete(id));
}

export async function loadWorkspace(): Promise<Workspace | null> {
  const record = await readStore<{ key: string; value: Workspace }>(WORKSPACE, (store) => store.get("main"));
  return record?.value ?? null;
}

export async function saveWorkspace(workspace: Workspace): Promise<void> {
  await writeStores(WORKSPACE, (tx) => tx.objectStore(WORKSPACE).put({ key: "main", value: workspace }));
}

export async function clearWorkspace(): Promise<void> {
  await writeStores(WORKSPACE, (tx) => tx.objectStore(WORKSPACE).delete("main"));
}

export interface WorkingCopy {
  docId: string;
  kind: "text" | "table" | "pdf";
  text?: string;
  /** A PDF with page edits, as base64, for a v1 backup or an older record. */
  data?: string;
  /** A PDF with page edits, stored as an OPFS blob (N7). */
  blobKey?: string;
  rows?: string[][];
  delimiter?: string;
  sheets?: { name: string; rows: string[][]; truncated: boolean; base?: string | null }[];
  /** Full rows of transformed sheets, by the id in a sheet's `base`. */
  bases?: Record<string, string[][]>;
  activeSheet?: number;
  format?: string;
  /** False when the working copy matches the imported file. */
  edited?: boolean;
  updatedAt: number;
}

export async function loadWorking(docId: string): Promise<WorkingCopy | null> {
  return readStore<WorkingCopy>(WORKING, (store) => store.get(docId));
}

export async function saveWorking(copy: WorkingCopy): Promise<void> {
  await writeStores(WORKING, (tx) => tx.objectStore(WORKING).put(copy));
}

export async function removeWorking(docId: string): Promise<void> {
  const copy = await loadWorking(docId);
  await writeStores(WORKING, (tx) => tx.objectStore(WORKING).delete(docId));
  if (copy?.blobKey) await deleteBlob(copy.blobKey).catch(() => undefined);
}

/** Keep a PDF working copy as an OPFS blob, so it is not base64 in IndexedDB (N7). */
export async function saveWorkingBlob(
  docId: string,
  blob: Blob,
  options: JobOptions = {},
  key = `working-${docId}`,
): Promise<void> {
  await saveDocBlobStreamed(key, blob, options);
  await saveWorking({ docId, kind: "pdf", blobKey: key, edited: true, updatedAt: Date.now() });
}

/** Read a PDF working copy, from OPFS or an older base64 record. */
export async function readWorkingBlob(docId: string): Promise<Blob | null> {
  const copy = await loadWorking(docId);
  if (copy?.kind !== "pdf") return null;
  if (copy.blobKey) {
    const key = copy.blobKey;
    const opfs = await readBlobOpfs(key);
    if (opfs) return opfs;
    return readStore<Blob>(BLOBS, (store) => store.get(key));
  }
  if (!copy.data) return null;
  const binary = atob(copy.data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes as unknown as BlobPart], { type: "application/pdf" });
}

export async function listWorking(): Promise<WorkingCopy[]> {
  const working = await readStore<WorkingCopy[]>(WORKING, (store) => store.getAll());
  return working ?? [];
}

export async function clearWorking(): Promise<void> {
  await writeStores(WORKING, (tx) => tx.objectStore(WORKING).clear());
}

/**
 * Replace every stored document, working copy and the layout in one IndexedDB transaction,
 * so a restore either fully commits or leaves the current desk exactly as it was.
 * `blobs` are written to IndexedDB inside the same transaction; OPFS copies of the old
 * documents are removed only after the commit succeeded.
 */
export async function replaceAllStored(next: {
  docs: Doc[];
  blobs: Map<string, Blob>;
  working: WorkingCopy[];
  workspace: Workspace;
}): Promise<void> {
  const previous = await listDocs();
  await writeStores([DOCS, BLOBS, WORKING, WORKSPACE], (tx) => {
    const docsStore = tx.objectStore(DOCS);
    const blobsStore = tx.objectStore(BLOBS);
    const workingStore = tx.objectStore(WORKING);
    docsStore.clear();
    blobsStore.clear();
    workingStore.clear();
    for (const doc of next.docs) docsStore.put(doc);
    for (const [id, blob] of next.blobs) blobsStore.put(blob, id);
    for (const copy of next.working) workingStore.put(copy);
    tx.objectStore(WORKSPACE).put({ key: "main", value: next.workspace });
  });
  const kept = new Set(next.docs.map((doc) => doc.id));
  for (const doc of previous) {
    if (!kept.has(doc.id)) await deleteBlobOpfs(doc.id);
  }
  // A restored id may still have an old OPFS file; remove it so the new IndexedDB blob wins.
  for (const id of kept) await deleteBlobOpfs(id);
}

/**
 * Swap docs, working records and the layout in one transaction, leaving OPFS blobs alone.
 * A v2 restore writes its files to fresh `restore-…` keys first, then points the records at
 * them here; a crash before this transaction leaves the old desk whole.
 */
export async function replaceMetadataStored(next: {
  docs: Doc[];
  working: WorkingCopy[];
  workspace: Workspace;
  clearIndexedBlobs?: boolean;
}): Promise<void> {
  const previousDocs = await listDocs();
  const previousWorking = await listWorking();
  const stores = next.clearIndexedBlobs ? [DOCS, BLOBS, WORKING, WORKSPACE] : [DOCS, WORKING, WORKSPACE];
  await writeStores(stores, (tx) => {
    const docsStore = tx.objectStore(DOCS);
    const workingStore = tx.objectStore(WORKING);
    docsStore.clear();
    workingStore.clear();
    if (next.clearIndexedBlobs) tx.objectStore(BLOBS).clear();
    for (const doc of next.docs) docsStore.put(doc);
    for (const copy of next.working) workingStore.put(copy);
    tx.objectStore(WORKSPACE).put({ key: "main", value: next.workspace });
  });
  const kept = new Set(next.docs.flatMap((doc) => [doc.blobKey, doc.link ? undefined : doc.id]).filter(Boolean));
  for (const doc of previousDocs) {
    const key = doc.blobKey ?? doc.id;
    if (!kept.has(key)) await deleteBlobOpfs(key);
  }
  for (const copy of previousWorking) {
    if (copy.blobKey && !next.working.some((item) => item.blobKey === copy.blobKey)) {
      await deleteBlobOpfs(copy.blobKey);
    }
  }
}

/** Remove files a restore staged but never committed. Called once at boot. */
export async function cleanStaging(): Promise<void> {
  const directory = await opfsDirectory();
  if (!directory) return;
  try {
    const docs = await listDocs();
    const working = await listWorking();
    const keep = new Set(
      [...docs.map((doc) => doc.blobKey), ...working.map((copy) => copy.blobKey)].filter(
        (key): key is string => typeof key === "string",
      ),
    );
    const names: string[] = [];
    for await (const [name] of directory.entries()) {
      if (name.startsWith("restore-") && !keep.has(name)) names.push(name);
    }
    for (const name of names) await directory.removeEntry(name).catch(() => undefined);
  } catch {
    // A staging cleanup is best effort.
  }
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) return null;
  try {
    const estimate = await navigator.storage.estimate();
    return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 };
  } catch {
    return null;
  }
}
