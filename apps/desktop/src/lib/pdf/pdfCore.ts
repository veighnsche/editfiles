import { reportError, reportWorkerError, trackEvent } from "../desk/telemetry";

interface WorkerRequest {
  id: number;
  op: "count" | "extract" | "merge" | "rotate" | "split" | "compress";
  bytes?: Uint8Array;
  sources?: Uint8Array[];
  pages?: number[];
  degrees?: number;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: Uint8Array | Uint8Array[] | number;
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
  trackEvent("engine_load", "pdf");
  worker = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const response = event.data;
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.ok) request.resolve(response.result);
    else {
      const error = new Error(response.error || "The PDF operation failed.");
      reportError(error, { subsystem: "pdf", operation: "worker_op", kind: "pdf" });
      request.reject(error);
    }
  };
  worker.onerror = (event: ErrorEvent) => {
    reportWorkerError("pdf", event);
    const error = new Error("The PDF engine stopped unexpectedly. Try again.");
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  worker.onmessageerror = (event: MessageEvent) => {
    reportWorkerError("pdf", event, "message_error");
  };
  return worker;
}

function request<T>(
  op: WorkerRequest["op"],
  payload: Omit<WorkerRequest, "id" | "op">,
  transfer: Transferable[],
): Promise<T> {
  const instance = ensureWorker();
  const id = ++sequence;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    instance.postMessage({ id, op, ...payload }, transfer);
  });
}

export async function countPdfPages(bytes: Uint8Array): Promise<number> {
  return request<number>("count", { bytes }, [bytes.buffer as ArrayBuffer]);
}

export async function extractPdfPages(bytes: Uint8Array, pages: number[]): Promise<Uint8Array> {
  return request<Uint8Array>("extract", { bytes, pages }, [bytes.buffer as ArrayBuffer]);
}

export async function mergePdfs(sources: Uint8Array[]): Promise<Uint8Array> {
  return request<Uint8Array>(
    "merge",
    { sources },
    [...new Set(sources.map((source) => source.buffer as ArrayBuffer))],
  );
}

export async function rotatePdfPages(bytes: Uint8Array, pages: number[], degrees: number): Promise<Uint8Array> {
  return request<Uint8Array>("rotate", { bytes, pages, degrees }, [bytes.buffer as ArrayBuffer]);
}

export async function splitPdf(bytes: Uint8Array): Promise<Uint8Array[]> {
  return request<Uint8Array[]>("split", { bytes }, [bytes.buffer as ArrayBuffer]);
}

export async function compressPdf(bytes: Uint8Array): Promise<Uint8Array> {
  return request<Uint8Array>("compress", { bytes }, [bytes.buffer as ArrayBuffer]);
}
