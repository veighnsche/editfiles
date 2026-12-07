// Copies one file into the desk's OPFS folder without holding it in memory.
// Safari only exposes createSyncAccessHandle (and no createWritable) in workers, so this is
// also the only way to write large files into OPFS there.

interface WriteRequest {
  type: "write";
  id: string;
  file: Blob;
}

interface AbortRequest {
  type: "abort";
}

type WorkerRequest = WriteRequest | AbortRequest;

type WorkerResponse =
  | { type: "progress"; written: number; total: number }
  | { type: "done" }
  | { type: "error"; message: string; name?: string; aborted?: boolean; unsupported?: boolean };

interface SyncAccessHandle {
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

interface WritableHandle {
  createSyncAccessHandle?: () => Promise<SyncAccessHandle>;
  createWritable?: () => Promise<WritableStream<Uint8Array>>;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse) => void;
};

const DIRECTORY = "editfiles";
const PROGRESS_EVERY_MS = 100;

let aborted = false;
let stopCopy: (() => void) | null = null;

function post(message: WorkerResponse) {
  scope.postMessage(message);
}

function abortError(): DOMException {
  return new DOMException("The copy was cancelled.", "AbortError");
}

function createProgress(total: number) {
  let written = 0;
  let last = 0;
  return {
    add(bytes: number) {
      written += bytes;
      const now = Date.now();
      if (now - last >= PROGRESS_EVERY_MS) {
        last = now;
        post({ type: "progress", written, total });
      }
    },
    flush() {
      post({ type: "progress", written, total });
    },
  };
}

async function copyWithSyncHandle(handle: WritableHandle, file: Blob) {
  const access = await handle.createSyncAccessHandle!();
  const progress = createProgress(file.size);
  let offset = 0;
  try {
    access.truncate(0);
    const reader = file.stream().getReader();
    stopCopy = () => void reader.cancel().catch(() => undefined);
    for (;;) {
      if (aborted) {
        await reader.cancel().catch(() => undefined);
        throw abortError();
      }
      const { done, value } = await reader.read();
      if (done) break;
      let chunkOffset = 0;
      while (chunkOffset < value.byteLength) {
        const written = access.write(value.subarray(chunkOffset), { at: offset + chunkOffset });
        if (written <= 0) throw new Error("Browser storage refused to save this file.");
        chunkOffset += written;
      }
      offset += value.byteLength;
      progress.add(value.byteLength);
    }
    // A cancelled reader ends the stream as if it were finished.
    if (aborted) throw abortError();
    access.flush();
    progress.flush();
  } finally {
    access.close();
  }
}

async function copyWithWritable(handle: WritableHandle, file: Blob) {
  const writable = await handle.createWritable!();
  const progress = createProgress(file.size);
  const controller = new AbortController();
  stopCopy = () => controller.abort();
  if (aborted) controller.abort();
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      progress.add(chunk.byteLength);
      out.enqueue(chunk);
    },
  });
  try {
    await file.stream().pipeThrough(counter).pipeTo(writable, { signal: controller.signal });
  } catch (error) {
    if (aborted) throw abortError();
    throw error;
  }
  progress.flush();
}

async function write(id: string, file: Blob) {
  let directory: FileSystemDirectoryHandle | null = null;
  try {
    const root = await navigator.storage.getDirectory();
    directory = await root.getDirectoryHandle(DIRECTORY, { create: true });
    if (aborted) throw abortError();
    const handle = (await directory.getFileHandle(id, { create: true })) as unknown as WritableHandle;
    // Ask the handle, not the prototype: WebKit exposes OPFS in a worker without
    // defining FileSystemFileHandle as a global there.
    const sync = typeof handle.createSyncAccessHandle === "function";
    const stream = typeof handle.createWritable === "function";
    if (!sync && !stream) {
      await directory.removeEntry(id).catch(() => undefined);
      post({ type: "error", message: "This browser cannot write files from a worker.", unsupported: true });
      return;
    }
    if (sync) await copyWithSyncHandle(handle, file);
    else await copyWithWritable(handle, file);
    post({ type: "done" });
  } catch (error) {
    // Never leave a partial file behind: it would shadow a good copy on read.
    await directory?.removeEntry(id).catch(() => undefined);
    const name = (error as { name?: string } | null)?.name;
    post({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
      name,
      aborted: aborted || name === "AbortError",
    });
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  if (request.type === "abort") {
    aborted = true;
    stopCopy?.();
    return;
  }
  void write(request.id, request.file);
};
