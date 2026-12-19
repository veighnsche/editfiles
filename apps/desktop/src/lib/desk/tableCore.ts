import type { CombineOther, SheetTransformResult, TableData } from "./tableCoreWasm";
import type { ColumnStats, CombineOp, CombinePreview, TableFormat, TableOp, WriteOptions } from "../workspaces/transforms";
import { JobCancelledError, reportProgress, type JobOptions, type JobProgress } from "../workspaces/jobs";
import { reportError, reportWorkerError, trackEvent } from "./telemetry";

type WorkerRequest = { id: number } & RequestBody;

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  cancelled?: boolean;
}

interface WorkerProgress extends JobProgress {
  type: "progress";
  id: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  options?: JobOptions;
  timer?: ReturnType<typeof setTimeout>;
}

function isProgress(message: WorkerResponse | WorkerProgress): message is WorkerProgress {
  return (message as WorkerProgress).type === "progress";
}

let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, Pending>();
/** The open large-file session, so a hard worker stop can rebuild it. */
let lastSession: { file: Blob; extension: string } | null = null;
/** Whether the worker currently holds the index for `lastSession`. */
let sessionActive = false;

/** How long a cancelled job gets to stop between chunks before its worker is terminated. */
const CANCEL_GRACE_MS = 3000;

function settle(request: Pending) {
  if (request.timer) clearTimeout(request.timer);
  if (request.signal && request.onAbort) request.signal.removeEventListener("abort", request.onAbort);
}

function stopWorker(error: Error) {
  worker?.terminate();
  worker = null;
  sessionActive = false;
  const requests = [...pending.values()];
  pending.clear();
  for (const request of requests) {
    settle(request);
    request.reject(error);
  }
}

function ensureWorker(): Worker {
  if (worker) return worker;
  trackEvent("engine_load", "table");
  worker = new Worker(new URL("./table-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<WorkerResponse | WorkerProgress>) => {
    const message = event.data;
    const request = pending.get(message.id);
    if (!request) return;
    if (isProgress(message)) {
      if (request.options) reportProgress(request.options, { done: message.done, total: message.total, label: message.label });
      return;
    }
    pending.delete(message.id);
    settle(request);
    if (message.ok) request.resolve(message.result);
    else if (message.cancelled) request.reject(new JobCancelledError());
    else {
      const error = new Error(message.error || "The table could not be read.");
      reportError(error, { subsystem: "table", operation: "worker_op", kind: "table" });
      request.reject(error);
    }
  };
  worker.onerror = (event: ErrorEvent) => {
    reportWorkerError("table", event);
    stopWorker(new Error("The table engine stopped unexpectedly. Try again."));
  };
  worker.onmessageerror = (event: MessageEvent) => {
    reportWorkerError("table", event, "message_error");
  };
  return worker;
}

type RequestBody =
  | { op: "read"; bytes: Uint8Array; extension: string }
  | { op: "export"; bytes: Uint8Array; extension: string; sheet: number; edited: string[][] }
  | { op: "current"; bytes: Uint8Array; extension: string; sheet: number; base: string[][] | null; edited: string[][] }
  | { op: "transform-rows"; rows: string[][]; transform: TableOp }
  | { op: "write"; rows: string[][]; format: TableFormat; options: WriteOptions }
  | { op: "workbook"; sheets: [string, string[][]][]; options: WriteOptions }
  | { op: "typst-data"; rows: string[][]; options: WriteOptions }
  | { op: "stats"; rows: string[][]; header: boolean; decimalComma: boolean }
  | { op: "first-sheet"; bytes: Uint8Array; extension: string }
  | { op: "combine"; rows: string[][]; name: string; header: boolean; others: CombineOther[]; job: CombineOp; previewRows: number }
  | {
      op: "transform";
      bytes: Uint8Array;
      extension: string;
      sheet: number;
      base: string[][] | null;
      edited: string[][];
      transform: TableOp;
    }
  | { op: "session-open"; file: Blob; extension: string }
  | { op: "session-rows"; from: number; count: number }
  | { op: "session-save-patch"; patch: Record<string, string> }
  | { op: "session-close" }
  | { op: "abort"; target: number };

function send<T>(body: RequestBody, options?: JobOptions): Promise<T> {
  if (options?.signal?.aborted) return Promise.reject(new JobCancelledError());
  const instance = ensureWorker();
  const id = ++sequence;
  return new Promise<T>((resolve, reject) => {
    const request: Pending = {
      resolve: resolve as (value: unknown) => void,
      reject,
      signal: options?.signal,
      options,
    };
    if (options?.signal) {
      // 3.7: cancel really stops the work. The worker checks between chunks, so the record
      // index survives a cancelled job; a worker that does not stop in time is terminated.
      const onAbort = () => {
        try {
          instance.postMessage({ id: ++sequence, op: "abort", target: id });
        } catch {
          stopWorker(new JobCancelledError());
          return;
        }
        request.timer = setTimeout(() => {
          if (pending.has(id)) stopWorker(new JobCancelledError());
        }, CANCEL_GRACE_MS);
      };
      request.onAbort = onAbort;
      options.signal.addEventListener("abort", onAbort, { once: true });
    }
    pending.set(id, request);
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

/** One whole sheet written in `format`, in the table worker. */
export function writeRows(rows: string[][], format: TableFormat, options: WriteOptions): Promise<Uint8Array> {
  return send<Uint8Array>({ op: "write", rows, format, options });
}

/** Every sheet in one XLSX workbook, in the table worker. */
export function writeWorkbook(sheets: [string, string[][]][], options: WriteOptions): Promise<Uint8Array> {
  return send<Uint8Array>({ op: "workbook", sheets, options });
}

/** The JSON the Typst table template reads. */
export function typstTableData(rows: string[][], options: WriteOptions): Promise<string> {
  return send<string>({ op: "typst-data", rows, options });
}

/** Stats for each column of a whole sheet. */
export function columnStats(rows: string[][], header: boolean, decimalComma: boolean): Promise<ColumnStats[]> {
  return send<ColumnStats[]>({ op: "stats", rows, header, decimalComma });
}

/** Every row of the first sheet of another file, for Append and Merge. */
export function readFirstSheet(bytes: Uint8Array, extension: string): Promise<string[][]> {
  return send<string[][]>({ op: "first-sheet", bytes, extension });
}

/** A Combine dry run: each output's name, first rows and row count. */
export function combinePreview(rows: string[][], name: string, header: boolean, others: CombineOther[], job: CombineOp, previewRows = 20): Promise<CombinePreview> {
  return send<CombinePreview>({ op: "combine", rows, name, header, others, job, previewRows });
}

/** A Combine job's outputs: file name and every row. */
export function combineOutputs(rows: string[][], name: string, header: boolean, others: CombineOther[], job: CombineOp): Promise<[string, string[][]][]> {
  return send<[string, string[][]][]>({ op: "combine", rows, name, header, others, job, previewRows: 0 });
}

// ---------- large-file sessions (docs/LARGE_FILES_PLAN.md 3.4, Phase 3 lane 3C) ----------

export interface TableSessionSheet {
  name: string;
  rows: string[][];
  truncated: boolean;
  rowCount?: number;
  columnCount?: number;
}

export interface TableSessionData {
  format: string;
  sheets: TableSessionSheet[];
}

/**
 * Index a stored CSV/TSV in the table worker and return the first 200 × 30 rows, the row
 * count and the widest record's column count. `options.onProgress` reports the indexing,
 * and `options.signal` stops it between chunks (terminating the worker if it does not).
 */
export async function openTableSession(file: Blob, extension: string, options?: JobOptions): Promise<TableSessionData> {
  const data = await send<TableSessionData>({ op: "session-open", file, extension }, options);
  lastSession = { file, extension };
  sessionActive = true;
  return data;
}

/** Re-open the last file after a worker was terminated or its session was replaced. */
async function ensureTableSession(): Promise<void> {
  if (sessionActive || !lastSession) return;
  await send<TableSessionData>({ op: "session-open", file: lastSession.file, extension: lastSession.extension });
  sessionActive = true;
}

/** `count` rows from row `from` (0-based) of the open session, including the header row. */
export async function tableSessionRows(from: number, count: number): Promise<string[][]> {
  await ensureTableSession();
  return send<string[][]>({ op: "session-rows", from, count });
}

/**
 * Apply a patch ("row:column" to its new value) while streaming the source, and resolve
 * the patched file as a Blob. `options.signal` stops it between chunks, which throws a
 * JobCancelledError; nothing is written.
 */
export async function saveTablePatch(patch: Record<string, string>, options?: JobOptions): Promise<Blob> {
  await ensureTableSession();
  return send<Blob>({ op: "session-save-patch", patch }, options);
}

/** Release the session's file and index. */
export async function closeTableSession(): Promise<boolean> {
  lastSession = null;
  sessionActive = false;
  return send<boolean>({ op: "session-close" });
}
