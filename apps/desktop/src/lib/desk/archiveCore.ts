import type {
  ArchiveData,
  ArchiveInput,
  ExtractSummary,
  ExtractedFile,
} from "./archiveCoreWasm";

interface WorkerRequest {
  id: number;
  op: "list" | "extract" | "create";
  bytes?: Uint8Array;
  name?: string;
  format?: string;
  entries?: ArchiveInput[];
  maxFiles?: number;
  maxBytes?: number;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: ArchiveData | { summary: ExtractSummary; files: ExtractedFile[] } | Uint8Array;
  error?: string;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, Pending>();

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./archive-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const response = event.data;
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.ok) request.resolve(response.result);
    else request.reject(new Error(response.error || "The archive operation failed."));
  };
  worker.onerror = () => {
    const error = new Error("The archive engine stopped unexpectedly. Try again.");
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

function request<T>(payload: Omit<WorkerRequest, "id">, transfer: Transferable[]): Promise<T> {
  const instance = ensureWorker();
  const id = ++sequence;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    instance.postMessage({ id, ...payload }, transfer);
  });
}

export function listArchive(bytes: Uint8Array, name: string): Promise<ArchiveData> {
  return request<ArchiveData>({ op: "list", bytes, name }, [bytes.buffer as ArrayBuffer]);
}

export function extractArchive(
  bytes: Uint8Array,
  name: string,
  maxFiles: number,
  maxBytes: number,
): Promise<{ summary: ExtractSummary; files: ExtractedFile[] }> {
  return request(
    { op: "extract", bytes, name, maxFiles, maxBytes },
    [bytes.buffer as ArrayBuffer],
  );
}

export function createArchive(format: string, entries: ArchiveInput[]): Promise<Uint8Array> {
  return request<Uint8Array>(
    { op: "create", format, entries },
    entries.map((entry) => entry.bytes.buffer as ArrayBuffer),
  );
}
