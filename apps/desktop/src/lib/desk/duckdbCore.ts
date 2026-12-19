// Whole-table sort, filter and dedupe through DuckDB (docs/LARGE_FILES_PLAN.md Phase 3).
//
// The DuckDB WASM bundle is not imported here. `ensureWorker` creates `duckdb-worker.ts`
// only when the first whole-table operation runs, so opening a desk costs nothing.

import { JobCancelledError, type JobOptions } from "../workspaces/jobs";
import type { TableOp } from "../workspaces/transforms";
import { reportError, reportWorkerError, trackEvent } from "./telemetry";
import type {
  DuckDbProgress,
  DuckDbTransformRequest,
  DuckDbWorkerRequest,
  DuckDbWorkerResponse,
} from "./duckdbTypes";

export interface DuckDbTransformOptions extends JobOptions {
  header: boolean;
  delimiter: string;
  onProgress?: (progress: DuckDbProgress) => void;
}

export interface DuckDbTransformResult {
  /** The first 200 result rows, including the header row when `header` was true. */
  rows: string[][];
  /** Every data row in the result, not counting the header. */
  totalRows: number;
  summary: { changed: number; message: string };
  /** The whole result as a CSV, for a host that wants to add it as a new file. */
  csv: Blob;
}

interface ActiveTransform {
  resolve: (value: DuckDbTransformResult) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: DuckDbProgress) => void;
  cleanup: () => void;
  chunks: string[];
}

let worker: Worker | null = null;
let active: ActiveTransform | null = null;

function ensureWorker(): Worker {
  if (worker) return worker;
  trackEvent("engine_load", "duckdb");
  const instance = new Worker(new URL("./duckdb-worker.ts", import.meta.url), { type: "module" });
  worker = instance;
  instance.onmessage = (event: MessageEvent<DuckDbWorkerResponse>) => {
    const message = event.data;
    if (message.type === "progress") {
      active?.onProgress?.(message.progress);
      return;
    }
    if (message.type === "chunk") {
      active?.chunks.push(message.data);
      return;
    }
    const current = active;
    if (!current) return;
    active = null;
    current.cleanup();
    if (message.type === "done") {
      const csv = current.chunks.length
        ? new Blob(current.chunks, { type: "text/csv" })
        : message.result.csv instanceof Blob
          ? message.result.csv
          : new Blob([message.result.csv ?? new ArrayBuffer(0)], { type: "text/csv" });
      current.resolve({
        rows: message.result.rows,
        totalRows: message.result.totalRows,
        summary: message.result.summary,
        csv,
      });
    } else {
      const error = new Error(message.message);
      reportError(error, { subsystem: "duckdb", operation: "transform", kind: "table" });
      current.reject(error);
    }
  };
  instance.onerror = (event: ErrorEvent) => {
    reportWorkerError("duckdb", event);
    const current = active;
    active = null;
    if (current) {
      current.cleanup();
      current.reject(new Error("The table engine stopped unexpectedly. Try again."));
    }
    instance.terminate();
    if (worker === instance) worker = null;
  };
  instance.onmessageerror = (event: MessageEvent) => {
    reportWorkerError("duckdb", event, "message_error");
  };
  return instance;
}

function asFile(blob: Blob): File {
  if (typeof File !== "undefined" && blob instanceof File) return blob;
  return new File([blob], "input.csv", { type: blob.type || "text/csv" });
}

/** Whether DuckDB handles this operation. The other transforms stream row by row. */
function isWholeTableOp(op: TableOp): boolean {
  return (
    op.kind === "sort-rows" ||
    op.kind === "filter-rows" ||
    op.kind === "remove-duplicate-rows"
  );
}

function cancelActive(): void {
  const current = active;
  if (!current) return;
  active = null;
  current.cleanup();
  worker?.terminate();
  worker = null;
  current.reject(new JobCancelledError());
}

/**
 * Run one whole-table operation on `file` in DuckDB. Resolves with the first 200 rows, the
 * total row count, the summary and the complete CSV. Aborting `signal` terminates the
 * worker and rejects with `JobCancelledError`.
 */
export function duckdbTransform(
  file: Blob,
  op: TableOp,
  options: DuckDbTransformOptions,
): Promise<DuckDbTransformResult> {
  if (!isWholeTableOp(op)) return Promise.reject(new Error("Not available yet."));
  if (active) return Promise.reject(new Error("Another whole-table operation is running."));
  if (options.signal?.aborted) return Promise.reject(new JobCancelledError());
  return new Promise<DuckDbTransformResult>((resolve, reject) => {
    const onAbort = () => cancelActive();
    const cleanup = () => options.signal?.removeEventListener("abort", onAbort);
    active = { resolve, reject, onProgress: options.onProgress, cleanup, chunks: [] };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) {
      cancelActive();
      return;
    }
    let instance: Worker;
    try {
      instance = ensureWorker();
    } catch (error) {
      active = null;
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const request: DuckDbTransformRequest = {
      op,
      header: options.header,
      delimiter: options.delimiter,
      file: asFile(file),
    };
    const message: DuckDbWorkerRequest = { type: "transform", request };
    instance.postMessage(message);
  });
}
