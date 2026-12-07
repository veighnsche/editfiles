import type { TableOp, TransformSummary } from "../workspaces/transforms";

/** One progress line from the DuckDB worker. */
export interface DuckDbProgress {
  done: number;
  total?: number;
  label: string;
}

/** What duckdbCore sends to duckdb-worker: the stored Blob and the whole-table op. */
export interface DuckDbTransformRequest {
  op: TableOp;
  header: boolean;
  delimiter: string;
  file: File;
}

/** The worker's result. `csv` is an ArrayBuffer for small results and a File for OPFS ones. */
export interface DuckDbTransformValue {
  rows: string[][];
  totalRows: number;
  summary: TransformSummary;
  /** Small results carry the whole CSV; large ones stream chunks instead. */
  csv?: ArrayBuffer | Blob;
}

export type DuckDbWorkerRequest = { type: "transform"; request: DuckDbTransformRequest };

export type DuckDbWorkerResponse =
  | { type: "progress"; progress: DuckDbProgress }
  | { type: "chunk"; data: string }
  | { type: "done"; result: DuckDbTransformValue }
  | { type: "failed"; message: string };
