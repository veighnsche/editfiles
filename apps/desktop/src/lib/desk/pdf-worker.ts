import {
  compressPdf,
  countPdfPages,
  extractPdfPages,
  mergePdfs,
  rotatePdfPages,
  splitPdf,
} from "./pdfCoreWasm";

interface WorkerRequest {
  id: number;
  op: "count" | "extract" | "merge" | "rotate" | "split" | "compress";
  bytes?: Uint8Array;
  sources?: Uint8Array[];
  pages?: number[];
  degrees?: number;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: Uint8Array | Uint8Array[] | number;
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function transferred(value: Uint8Array | Uint8Array[] | number): Transferable[] {
  if (typeof value === "number") return [];
  const pages = Array.isArray(value) ? value : [value];
  return [...new Set(pages.map((page) => page.buffer as ArrayBuffer))];
}

scope.onmessage = (event) => {
  const request = event.data;
  void (async () => {
    try {
      let result: Uint8Array | Uint8Array[] | number;
      if (request.op === "count" && request.bytes) {
        result = await countPdfPages(request.bytes);
      } else if (request.op === "extract" && request.bytes) {
        result = await extractPdfPages(request.bytes, request.pages ?? []);
      } else if (request.op === "merge" && request.sources) {
        result = await mergePdfs(request.sources);
      } else if (request.op === "rotate" && request.bytes) {
        result = await rotatePdfPages(request.bytes, request.pages ?? [], request.degrees ?? 0);
      } else if (request.op === "split" && request.bytes) {
        result = await splitPdf(request.bytes);
      } else if (request.op === "compress" && request.bytes) {
        result = await compressPdf(request.bytes);
      } else {
        throw new Error("Unsupported PDF operation.");
      }
      scope.postMessage({ id: request.id, ok: true, result }, transferred(result));
    } catch (error) {
      scope.postMessage({ id: request.id, ok: false, error: messageOf(error) });
    }
  })();
};
