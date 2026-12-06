import { readTable } from "./tableCoreWasm";
import type { TableData } from "./tableCoreWasm";

interface WorkerRequest {
  id: number;
  bytes: Uint8Array;
  extension: string;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: TableData;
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
      const result = await readTable(request.bytes, request.extension);
      scope.postMessage({ id: request.id, ok: true, result });
    } catch (error) {
      scope.postMessage({ id: request.id, ok: false, error: messageOf(error) });
    }
  })();
};
