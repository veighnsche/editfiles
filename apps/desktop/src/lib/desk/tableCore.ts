import type { TableData } from "./tableCoreWasm";

interface WorkerRequest {
  id: number;
  bytes: Uint8Array;
  extension: string;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: TableData;
  error?: string;
}

interface Pending {
  resolve: (value: TableData) => void;
  reject: (error: Error) => void;
}

let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, Pending>();

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./table-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const response = event.data;
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.ok && response.result) request.resolve(response.result);
    else request.reject(new Error(response.error || "The table could not be read."));
  };
  worker.onerror = () => {
    const error = new Error("The table engine stopped unexpectedly. Try again.");
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

export function readTable(bytes: Uint8Array, extension: string): Promise<TableData> {
  const instance = ensureWorker();
  const id = ++sequence;
  return new Promise<TableData>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    instance.postMessage({ id, bytes, extension } satisfies WorkerRequest, [bytes.buffer as ArrayBuffer]);
  });
}
