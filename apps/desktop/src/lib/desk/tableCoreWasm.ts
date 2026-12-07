import init, {
  batchTable as wasmBatchTable,
  currentRows as wasmCurrentRows,
  readTable as wasmReadTable,
  rowsForExport as wasmRowsForExport,
  transformRows as wasmTransformRows,
  transformSheet as wasmTransformSheet,
  columnStats as wasmColumnStats,
  combineTables as wasmCombineTables,
  readFirstSheet as wasmReadFirstSheet,
  typstTableData as wasmTypstTableData,
  writeRows as wasmWriteRows,
  writeWorkbook as wasmWriteWorkbook,
} from "./table-core/core_table.js";
import type { ColumnStats, CombineOp, CombinePreview, TableFormat, TableOp, TransformSummary, WriteOptions } from "../workspaces/transforms";
import { createWasmLoader, type BatchFileResult } from "./wasm";

export interface TableSheet {
  name: string;
  rows: string[][];
  truncated: boolean;
}

export interface TableData {
  format: string;
  sheets: TableSheet[];
}

const load = createWasmLoader("desk-assets/table-core/core_table_bg.wasm", (url) =>
  init({ module_or_path: url }),
);

export async function readTable(bytes: Uint8Array, extension: string): Promise<TableData> {
  await load();
  return JSON.parse(wasmReadTable(bytes, extension)) as TableData;
}

export async function rowsForExport(
  bytes: Uint8Array,
  extension: string,
  sheet: number,
  edited: string[][],
): Promise<string[][]> {
  await load();
  return JSON.parse(wasmRowsForExport(bytes, extension, sheet, JSON.stringify(edited))) as string[][];
}

/** The whole sheet: the edited preview merged with `base` (an earlier transform's rows) or the source. */
export async function currentRows(
  bytes: Uint8Array,
  extension: string,
  sheet: number,
  base: string[][] | null,
  edited: string[][],
): Promise<string[][]> {
  await load();
  return JSON.parse(wasmCurrentRows(bytes, extension, sheet, base ? JSON.stringify(base) : "", JSON.stringify(edited))) as string[][];
}

export interface SheetTransformResult {
  rows: string[][];
  truncated: boolean;
  summary: TransformSummary;
  /** Every row of the result, when `rows` leaves some out. */
  full: string[][] | null;
}

export async function transformSheet(
  bytes: Uint8Array,
  extension: string,
  sheet: number,
  base: string[][] | null,
  edited: string[][],
  op: TableOp,
): Promise<SheetTransformResult> {
  await load();
  return JSON.parse(
    wasmTransformSheet(bytes, extension, sheet, base ? JSON.stringify(base) : "", JSON.stringify(edited), JSON.stringify(op)),
  ) as SheetTransformResult;
}

/** Run a transform on rows that are already the whole sheet. */
export async function transformRows(rows: string[][], op: TableOp): Promise<SheetTransformResult> {
  await load();
  return JSON.parse(wasmTransformRows(JSON.stringify(rows), JSON.stringify(op))) as SheetTransformResult;
}

/** One whole sheet written in `format`. */
export async function writeRows(rows: string[][], format: TableFormat, options: WriteOptions): Promise<Uint8Array> {
  await load();
  return wasmWriteRows(JSON.stringify(rows), format, JSON.stringify(options));
}

/** Every sheet in one XLSX workbook. */
export async function writeWorkbook(sheets: [string, string[][]][], options: WriteOptions): Promise<Uint8Array> {
  await load();
  return wasmWriteWorkbook(JSON.stringify(sheets), JSON.stringify(options));
}

/** The JSON the Typst table template reads. */
export async function typstTableData(rows: string[][], options: WriteOptions): Promise<string> {
  await load();
  return wasmTypstTableData(JSON.stringify(rows), JSON.stringify(options));
}

export async function columnStats(rows: string[][], header: boolean, decimalComma: boolean): Promise<ColumnStats[]> {
  await load();
  return JSON.parse(wasmColumnStats(JSON.stringify(rows), header, decimalComma)) as ColumnStats[];
}

/** Every row of the first sheet of another file, for Append and Merge. */
export async function readFirstSheet(bytes: Uint8Array, extension: string): Promise<string[][]> {
  await load();
  return JSON.parse(wasmReadFirstSheet(bytes, extension)) as string[][];
}

export interface CombineOther {
  name: string;
  rows: string[][];
}

/** A Combine dry run with the first `previewRows` rows of each output. */
export async function combinePreview(current: string[][], name: string, header: boolean, others: CombineOther[], op: CombineOp, previewRows: number): Promise<CombinePreview> {
  await load();
  return JSON.parse(wasmCombineTables(JSON.stringify(current), name, header, JSON.stringify(others), JSON.stringify(op), Math.max(1, previewRows))) as CombinePreview;
}

/** A Combine job's outputs: file name and every row. */
export async function combineOutputs(current: string[][], name: string, header: boolean, others: CombineOther[], op: CombineOp): Promise<[string, string[][]][]> {
  await load();
  return JSON.parse(wasmCombineTables(JSON.stringify(current), name, header, JSON.stringify(others), JSON.stringify(op), 0)) as [string, string[][]][];
}

/** One Batch output from the shared table engine; `changed` 0 means nothing to write. */
export async function batchTable(bytes: Uint8Array, extension: string, operation: string): Promise<BatchFileResult> {
  await load();
  const file = wasmBatchTable(bytes, extension, operation);
  try {
    return { bytes: file.bytes, ...(JSON.parse(file.meta) as Omit<BatchFileResult, "bytes">) };
  } finally {
    file.free();
  }
}
