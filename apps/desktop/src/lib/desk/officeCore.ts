interface WorkerRequest {
  id: number;
  bytes: Uint8Array;
  extension: string;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: string;
  error?: string;
}

interface Pending {
  resolve: (value: string) => void;
  reject: (error: Error) => void;
}

let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, Pending>();

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./office-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const response = event.data;
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.ok && typeof response.result === "string") request.resolve(response.result);
    else request.reject(new Error(response.error || "This document could not be read."));
  };
  worker.onerror = () => {
    const error = new Error("The document engine stopped unexpectedly. Try again.");
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

export function readDocumentText(bytes: Uint8Array, extension: string): Promise<string> {
  const instance = ensureWorker();
  const id = ++sequence;
  return new Promise<string>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    instance.postMessage({ id, bytes, extension } satisfies WorkerRequest, [bytes.buffer as ArrayBuffer]);
  });
}
