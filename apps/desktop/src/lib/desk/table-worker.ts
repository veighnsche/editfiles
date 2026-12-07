import { currentRows, readTable, rowsForExport, transformRows, transformSheet } from "./tableCoreWasm";
import type { TableOp } from "../workspaces/transforms";

type WorkerRequest =
  | { id: number; op: "read"; bytes: Uint8Array; extension: string }
  | { id: number; op: "export"; bytes: Uint8Array; extension: string; sheet: number; edited: string[][] }
  | { id: number; op: "current"; bytes: Uint8Array; extension: string; sheet: number; base: string[][] | null; edited: string[][] }
  | { id: number; op: "transform-rows"; rows: string[][]; transform: TableOp }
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
