import type { CombineOther, SheetTransformResult, TableData } from "./tableCoreWasm";
import type { ColumnStats, CombineOp, CombinePreview, TableFormat, TableOp, WriteOptions } from "../workspaces/transforms";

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
