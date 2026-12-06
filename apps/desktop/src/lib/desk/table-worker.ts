import { readTable, rowsForExport } from "./tableCoreWasm";
import type { TableData } from "./tableCoreWasm";

type WorkerRequest =
  | { id: number; op: "read"; bytes: Uint8Array; extension: string }
  | { id: number; op: "export"; bytes: Uint8Array; extension: string; sheet: number; edited: string[][] };

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: TableData | string[][];
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse) => void;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

scope.onmessage = (event) => {
  const request = event.data;
  void (async () => {
    try {
      const result = request.op === "export"
        ? await rowsForExport(request.bytes, request.extension, request.sheet, request.edited)
        : await readTable(request.bytes, request.extension);
      scope.postMessage({ id: request.id, ok: true, result });
    } catch (error) {
      scope.postMessage({ id: request.id, ok: false, error: messageOf(error) });
    }
  })();
};
