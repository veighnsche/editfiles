import {
  createArchive,
  extractArchive,
  listArchive,
  type ArchiveData,
  type ArchiveInput,
  type ExtractSummary,
  type ExtractedFile,
} from "./archiveCoreWasm";

interface ListRequest {
  id: number;
  op: "list";
  bytes: Uint8Array;
  name: string;
}

interface ExtractRequest {
  id: number;
  op: "extract";
  bytes: Uint8Array;
  name: string;
  maxFiles: number;
  maxBytes: number;
}

interface CreateRequest {
  id: number;
  op: "create";
  format: string;
  entries: ArchiveInput[];
}

type WorkerRequest = ListRequest | ExtractRequest | CreateRequest;

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: ArchiveData | { summary: ExtractSummary; files: ExtractedFile[] } | Uint8Array;
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

scope.onmessage = (event) => {
  const request = event.data;
  void (async () => {
    try {
      if (request.op === "list") {
        const result = await listArchive(request.bytes, request.name);
        scope.postMessage({ id: request.id, ok: true, result });
        return;
      }
      if (request.op === "extract") {
        const files: ExtractedFile[] = [];
        const summary = await extractArchive(
          request.bytes,
          request.name,
          request.maxFiles,
          request.maxBytes,
          (name, bytes, dir) => files.push({ name, bytes, dir }),
        );
        scope.postMessage(
          { id: request.id, ok: true, result: { summary, files } },
          files.map((file) => file.bytes.buffer as ArrayBuffer),
        );
        return;
      }
      if (request.op === "create") {
        const bytes = await createArchive(request.format, request.entries);
        scope.postMessage({ id: request.id, ok: true, result: bytes }, [bytes.buffer as ArrayBuffer]);
        return;
      }
      throw new Error("Unsupported archive operation.");
    } catch (error) {
      scope.postMessage({ id: request.id, ok: false, error: messageOf(error) });
    }
  })();
};
