import {
  columnStats,
  combineOutputs,
  combinePreview,
  readFirstSheet,
  currentRows,
  readTable,
  rowsForExport,
  transformRows,
  transformSheet,
  typstTableData,
  writeRows,
  writeWorkbook,
} from "./tableCoreWasm";
import type { CombineOp, TableFormat, TableOp, WriteOptions } from "../workspaces/transforms";
import type { CombineOther } from "./tableCoreWasm";

type WorkerRequest =
  | { id: number; op: "read"; bytes: Uint8Array; extension: string }
  | { id: number; op: "export"; bytes: Uint8Array; extension: string; sheet: number; edited: string[][] }
  | { id: number; op: "current"; bytes: Uint8Array; extension: string; sheet: number; base: string[][] | null; edited: string[][] }
  | { id: number; op: "transform-rows"; rows: string[][]; transform: TableOp }
  | { id: number; op: "write"; rows: string[][]; format: TableFormat; options: WriteOptions }
  | { id: number; op: "workbook"; sheets: [string, string[][]][]; options: WriteOptions }
  | { id: number; op: "typst-data"; rows: string[][]; options: WriteOptions }
  | { id: number; op: "stats"; rows: string[][]; header: boolean; decimalComma: boolean }
  | { id: number; op: "first-sheet"; bytes: Uint8Array; extension: string }
  | { id: number; op: "combine"; rows: string[][]; name: string; header: boolean; others: CombineOther[]; job: CombineOp; previewRows: number }
  | {
      id: number;
      op: "transform";
      bytes: Uint8Array;
      extension: string;
      sheet: number;
      base: string[][] | null;
      edited: string[][];
      transform: TableOp;
    };

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse) => void;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function run(request: WorkerRequest): Promise<unknown> {
  switch (request.op) {
    case "export":
      return rowsForExport(request.bytes, request.extension, request.sheet, request.edited);
    case "current":
      return currentRows(request.bytes, request.extension, request.sheet, request.base, request.edited);
    case "transform":
      return transformSheet(request.bytes, request.extension, request.sheet, request.base, request.edited, request.transform);
    case "transform-rows":
      return transformRows(request.rows, request.transform);
    case "write":
      return writeRows(request.rows, request.format, request.options);
    case "workbook":
      return writeWorkbook(request.sheets, request.options);
    case "typst-data":
      return typstTableData(request.rows, request.options);
    case "stats":
      return columnStats(request.rows, request.header, request.decimalComma);
    case "first-sheet":
      return readFirstSheet(request.bytes, request.extension);
    case "combine":
      return request.previewRows > 0
        ? combinePreview(request.rows, request.name, request.header, request.others, request.job, request.previewRows)
        : combineOutputs(request.rows, request.name, request.header, request.others, request.job);
    default:
      return readTable(request.bytes, request.extension);
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  void (async () => {
    try {
      scope.postMessage({ id: request.id, ok: true, result: await run(request) });
    } catch (error) {
      scope.postMessage({ id: request.id, ok: false, error: messageOf(error) });
    }
  })();
};
