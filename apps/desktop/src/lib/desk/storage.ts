import type { Doc, Workspace } from "./types";

const DB_NAME = "editfiles-desk";
const DB_VERSION = 1;
const DOCS = "docs";
const WORKSPACE = "workspace";
const WORKING = "working";
const BLOBS = "blobs";

let dbPromise: Promise<IDBDatabase> | null = null;
let opfsRoot: Promise<FileSystemDirectoryHandle> | null = null;
let opfsUnavailable = false;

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
  return dbPromise;
}

async function withStore<T>(
  store: string,
  mode: IDBTransactionMode,
  run: (objectStore: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | null> {
  if (!hasBrowserStorage()) return null;
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const objectStore = tx.objectStore(store);
      const request = run(objectStore);
      if (request) {
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
      }
      tx.oncomplete = () => {
        if (!request) resolve(null);
      };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return null;
  }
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

async function writeBlobOpfs(id: string, blob: Blob): Promise<boolean> {
  const directory = await opfsDirectory();
  if (!directory) return false;
  try {
    const handle = await directory.getFileHandle(id, { create: true });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return true;
  } catch {
    opfsUnavailable = true;
    return false;
  }
}

async function readBlobOpfs(id: string): Promise<Blob | null> {
  const directory = await opfsDirectory();
  if (!directory) return null;
  try {
    const handle = await directory.getFileHandle(id);
    return await handle.getFile();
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
  const docs = await withStore<Doc[]>(DOCS, "readonly", (store) => store.getAll());
  return docs ?? [];
}

export async function saveDoc(doc: Doc): Promise<void> {
  const { ...meta } = doc;
  await withStore(DOCS, "readwrite", (store) => store.put(meta));
}

export async function removeDoc(id: string): Promise<void> {
  await withStore(DOCS, "readwrite", (store) => store.delete(id));
  await deleteBlob(id);
}

export async function saveDocBlob(id: string, blob: Blob): Promise<void> {
  const written = await writeBlobOpfs(id, blob);
  if (!written) {
    await withStore(BLOBS, "readwrite", (store) => store.put(blob, id));
  }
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
  const opfs = await readBlobOpfs(doc.id);
  if (opfs) return opfs;
  return withStore<Blob>(BLOBS, "readonly", (store) => store.get(doc.id));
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
  await deleteBlobOpfs(id);
  await withStore(BLOBS, "readwrite", (store) => store.delete(id));
}

export async function loadWorkspace(): Promise<Workspace | null> {
  const record = await withStore<{ key: string; value: Workspace }>(WORKSPACE, "readonly", (store) => store.get("main"));
  return record?.value ?? null;
}

export async function saveWorkspace(workspace: Workspace): Promise<void> {
  await withStore(WORKSPACE, "readwrite", (store) => store.put({ key: "main", value: workspace }));
}

export async function clearWorkspace(): Promise<void> {
  await withStore(WORKSPACE, "readwrite", (store) => store.delete("main"));
}

export interface WorkingCopy {
  docId: string;
  kind: "text" | "table";
  text?: string;
  rows?: string[][];
  delimiter?: string;
  sheets?: { name: string; rows: string[][]; truncated: boolean }[];
  activeSheet?: number;
  format?: string;
  updatedAt: number;
}

export async function loadWorking(docId: string): Promise<WorkingCopy | null> {
  return withStore<WorkingCopy>(WORKING, "readonly", (store) => store.get(docId));
}

export async function saveWorking(copy: WorkingCopy): Promise<void> {
  await withStore(WORKING, "readwrite", (store) => store.put(copy));
}

export async function listWorking(): Promise<WorkingCopy[]> {
  const working = await withStore<WorkingCopy[]>(WORKING, "readonly", (store) => store.getAll());
  return working ?? [];
}

export async function clearWorking(): Promise<void> {
  await withStore(WORKING, "readwrite", (store) => store.clear());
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
