import type { ImageInfo, TransformSpec } from "./imageCoreWasm";
export { CORE_INPUT_FORMATS, CORE_OUTPUT_FORMATS } from "./imageCoreWasm";

interface WorkerRequest {
  id: number;
  op: "inspect" | "transform" | "strip" | "compress-png";
  bytes: Uint8Array;
  extension: string;
  spec?: TransformSpec;
  format?: string | null;
  quality?: number;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: ImageInfo | Uint8Array;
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
  worker = new Worker(new URL("./image-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const response = event.data;
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.ok) request.resolve(response.result);
    else request.reject(new Error(response.error || "The image operation failed."));
  };
  worker.onerror = () => {
    const error = new Error("The image engine stopped unexpectedly. Try again.");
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

export function inspectImage(bytes: Uint8Array, extension: string): Promise<ImageInfo> {
  const copy = new Uint8Array(bytes);
  return request<ImageInfo>({ op: "inspect", bytes: copy, extension }, [copy.buffer as ArrayBuffer]);
}

export function stripImageMetadata(
  bytes: Uint8Array,
  extension: string,
): Promise<{ bytes: Uint8Array; removed: string[] }> {
  const copy = new Uint8Array(bytes);
  return request<{ bytes: Uint8Array; removed: string[] }>({ op: "strip", bytes: copy, extension }, [copy.buffer as ArrayBuffer]);
}

export function transformImage(
  bytes: Uint8Array,
  extension: string,
  spec: TransformSpec,
  format: string | null,
  quality = 84,
): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes);
  return request<Uint8Array>(
    { op: "transform", bytes: copy, extension, spec, format, quality },
    [copy.buffer as ArrayBuffer],
  );
}

/** Compress tool for PNG: a palette PNG at `quality`. */
export function compressPng(bytes: Uint8Array, extension: string, quality: number): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes);
  return request<Uint8Array>({ op: "compress-png", bytes: copy, extension, quality }, [copy.buffer as ArrayBuffer]);
}
