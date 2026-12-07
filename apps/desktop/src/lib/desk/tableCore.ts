import type { SheetTransformResult, TableData } from "./tableCoreWasm";
import type { TableOp } from "../workspaces/transforms";

type WorkerRequest = { id: number } & RequestBody;

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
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

type RequestBody =
  | { op: "read"; bytes: Uint8Array; extension: string }
  | { op: "export"; bytes: Uint8Array; extension: string; sheet: number; edited: string[][] }
  | { op: "current"; bytes: Uint8Array; extension: string; sheet: number; base: string[][] | null; edited: string[][] }
  | { op: "transform-rows"; rows: string[][]; transform: TableOp }
  | {
      op: "transform";
      bytes: Uint8Array;
      extension: string;
      sheet: number;
      base: string[][] | null;
      edited: string[][];
      transform: TableOp;
    };

function send<T>(body: RequestBody): Promise<T> {
  const instance = ensureWorker();
  const id = ++sequence;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    instance.postMessage({ id, ...body } satisfies WorkerRequest, "bytes" in body ? [body.bytes.buffer as ArrayBuffer] : []);
  });
}

export function readTable(bytes: Uint8Array, extension: string): Promise<TableData> {
  return send<TableData>({ op: "read", bytes, extension });
}

/** Edited preview rows merged with every row and column the preview did not load. */
export function rowsForExport(
  bytes: Uint8Array,
  extension: string,
  sheet: number,
  edited: string[][],
): Promise<string[][]> {
  return send<string[][]>({ op: "export", bytes, extension, sheet, edited });
}

/** The whole sheet: the edited preview merged with `base` (an earlier transform's rows) or the source. */
export function currentRows(
  bytes: Uint8Array,
  extension: string,
  sheet: number,
  base: string[][] | null,
  edited: string[][],
): Promise<string[][]> {
  return send<string[][]>({ op: "current", bytes, extension, sheet, base, edited });
}

/** Run a transform on the whole sheet, in the table worker. */
export function transformSheet(
  bytes: Uint8Array,
  extension: string,
  sheet: number,
  base: string[][] | null,
  edited: string[][],
  transform: TableOp,
): Promise<SheetTransformResult> {
  return send<SheetTransformResult>({ op: "transform", bytes, extension, sheet, base, edited, transform });
}

/** Run a transform on rows that are already the whole sheet, in the table worker. */
export function transformRows(rows: string[][], transform: TableOp): Promise<SheetTransformResult> {
  return send<SheetTransformResult>({ op: "transform-rows", rows, transform });
}
