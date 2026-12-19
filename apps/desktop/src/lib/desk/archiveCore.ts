// The web archive engine's main-thread face (docs/LARGE_FILES_PLAN.md 4B).
//
// ZIP, TAR and GZIP are streamed in the worker: the host hands it the stored `Blob`
// (a handle, not a copy) and the worker reads it in ranges or through
// `DecompressionStream`. The legacy byte-in/memory-out calls stay for the formats that
// still need the WASM core (7Z) and for the small generated archives other desks make.

import { JobCancelledError, type JobOptions } from "../workspaces/jobs";
import { reportError, reportWorkerError, trackEvent } from "./telemetry";

export interface ArchiveEntry {
  name: string;
  size: number;
  is_dir: boolean;
}

export interface ArchiveData {
  format: string;
  entries: ArchiveEntry[];
  truncated: boolean;
  /** Every entry in the archive, when the worker counted them without listing all. */
  total?: number;
}

export interface ExtractSummary {
  files: number;
  bytes: number;
  skipped: number;
}

export interface ExtractedFile {
  name: string;
  bytes: Uint8Array;
  dir: boolean;
}

export interface ArchiveInput {
  name: string;
  bytes: Uint8Array;
  dir: boolean;
}

export interface ArchiveListPage {
  entries: ArchiveEntry[];
  total: number;
}

/** What the worker learned while listing: enough to gate extraction before any bytes move. */
export interface ArchiveOpenInfo {
  format: string;
  total: number;
  /** The first page of the listing; `total` says how many there are. */
  entries: ArchiveEntry[];
  /** The sum of every file entry's uncompressed size. */
  expandedBytes: number;
  archiveBytes: number;
  /** True when at least one entry is encrypted (ZIP only). */
  encrypted: boolean;
}

export interface ArchiveSelection {
  files: number;
  bytes: number;
  encrypted: boolean;
}

export interface ArchiveExtractResult {
  summary: ExtractSummary;
  /** Present when no folder picker exists: a stored ZIP made from blob parts. */
  blob?: Blob;
}

export interface ArchiveExtractRequest extends JobOptions {
  only?: string[];
  /** Stream each entry into this folder (the picker's result). */
  directory?: FileSystemDirectoryHandle;
  /** Defense in depth: the worker stops if the selection grows past these. */
  maxFiles: number;
  maxBytes: number;
}

export interface ArchiveSession {
  readonly info: ArchiveOpenInfo;
  listPage(offset: number, count: number, options?: JobOptions): Promise<ArchiveListPage>;
  /** Count and total size of what `only` selects, before the picker opens. */
  selection(only?: string[]): Promise<ArchiveSelection>;
  extract(request: ArchiveExtractRequest): Promise<ArchiveExtractResult>;
  /** One entry as a Blob, for double-click. */
  openEntry(name: string, maxBytes: number, options?: JobOptions): Promise<{ name: string; blob: Blob }>;
  close(): void;
}

interface WorkerRequest {
  id: number;
  op: string;
  [key: string]: unknown;
}

interface WorkerProgress {
  id: number;
  event: "progress";
  progress: { done: number; total?: number; label: string };
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  cancelled?: boolean;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: JobOptions["onProgress"];
  cleanup?: () => void;
}

let worker: Worker | null = null;
let sequence = 0;
let lastSession = 0;
const pending = new Map<number, Pending>();

function ensureWorker(): Worker {
  if (worker) return worker;
  trackEvent("engine_load", "archive");
  worker = new Worker(new URL("./archive-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<WorkerResponse | WorkerProgress>) => {
    const response = event.data;
    if ("event" in response) {
      pending.get(response.id)?.onProgress?.(response.progress);
      return;
    }
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    request.cleanup?.();
    if (response.ok) {
      request.resolve(response.result);
    } else if (response.cancelled) {
      request.reject(new JobCancelledError());
    } else {
      const error = new Error(response.error || "The archive operation failed.");
      reportError(error, { subsystem: "archive", operation: "worker_op", kind: "archive" });
      request.reject(error);
    }
  };
  worker.onerror = (event: ErrorEvent) => {
    reportWorkerError("archive", event);
    const error = new Error("The archive engine stopped unexpectedly. Try again.");
    for (const request of pending.values()) {
      request.cleanup?.();
      request.reject(error);
    }
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  worker.onmessageerror = (event: MessageEvent) => {
    reportWorkerError("archive", event, "message_error");
  };
  return worker;
}

function request<T>(
  payload: Omit<WorkerRequest, "id">,
  transfer: Transferable[] = [],
  options?: JobOptions,
): Promise<T> {
  const instance = ensureWorker();
  const id = ++sequence;
  return new Promise<T>((resolve, reject) => {
    if (options?.signal?.aborted) {
      reject(new JobCancelledError());
      return;
    }
    const entry: Pending = {
      resolve: resolve as (value: unknown) => void,
      reject,
      onProgress: options?.onProgress,
    };
    const signal = options?.signal;
    if (signal) {
      const onAbort = () => instance.postMessage({ op: "cancel", target: id });
      signal.addEventListener("abort", onAbort, { once: true });
      entry.cleanup = () => signal.removeEventListener("abort", onAbort);
    }
    pending.set(id, entry);
    instance.postMessage({ id, ...payload }, transfer);
  });
}

class Session implements ArchiveSession {
  constructor(
    private readonly id: number,
    readonly info: ArchiveOpenInfo,
  ) {}

  listPage(offset: number, count: number, options?: JobOptions): Promise<ArchiveListPage> {
    return request<ArchiveListPage>(
      { op: "listPage", session: this.id, offset, count },
      [],
      options,
    );
  }

  selection(only?: string[]): Promise<ArchiveSelection> {
    return request<ArchiveSelection>({ op: "selection", session: this.id, only });
  }

  extract(requestOptions: ArchiveExtractRequest): Promise<ArchiveExtractResult> {
    return request<ArchiveExtractResult>(
      {
        op: "extractSession",
        session: this.id,
        only: requestOptions.only,
        directory: requestOptions.directory,
        maxFiles: requestOptions.maxFiles,
        maxBytes: requestOptions.maxBytes,
      },
      [],
      requestOptions,
    );
  }

  openEntry(name: string, maxBytes: number, options?: JobOptions): Promise<{ name: string; blob: Blob }> {
    return request<{ name: string; blob: Blob }>(
      { op: "openEntry", session: this.id, name, maxBytes },
      [],
      options,
    );
  }

  close(): void {
    const instance = ensureWorker();
    instance.postMessage({ id: ++sequence, op: "closeSession", session: this.id });
  }
}

/**
 * Open a ZIP, TAR, TAR.GZ or GZ as a worker session. The `Blob` is structured-cloned as a
 * handle: no range of it is read on this thread. Listing runs in the worker and reports
 * progress; `signal` stops it.
 */
export async function openArchive(
  blob: Blob,
  name: string,
  options?: JobOptions,
): Promise<{ session: ArchiveSession; info: ArchiveOpenInfo }> {
  const sessionId = ++lastSession;
  const info = await request<ArchiveOpenInfo>(
    { op: "open", session: sessionId, blob, name },
    [],
    options,
  );
  return { session: new Session(sessionId, info), info };
}

/** Legacy in-memory listing, still used for 7Z (and by generated-archive callers). */
export function listArchive(bytes: Uint8Array, name: string): Promise<ArchiveData> {
  return request<ArchiveData>({ op: "list", bytes, name }, [bytes.buffer as ArrayBuffer]);
}

/** Legacy in-memory extraction, still used for 7Z and RAR. */
export function extractArchive(
  bytes: Uint8Array,
  name: string,
  maxFiles: number,
  maxBytes: number,
  options?: JobOptions,
): Promise<{ summary: ExtractSummary; files: ExtractedFile[] }> {
  return request(
    { op: "extract", bytes, name, maxFiles, maxBytes },
    [bytes.buffer as ArrayBuffer],
    options,
  );
}

export function createArchive(format: string, entries: ArchiveInput[]): Promise<Uint8Array> {
  return request<Uint8Array>(
    { op: "create", format, entries },
    entries.map((entry) => entry.bytes.buffer as ArrayBuffer),
  );
}
