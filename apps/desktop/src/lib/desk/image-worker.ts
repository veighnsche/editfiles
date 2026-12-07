import { compressPng, inspectImage, stripImageMetadata, transformImage, type ImageInfo, type TransformSpec } from "./imageCoreWasm";

interface InspectRequest {
  id: number;
  op: "inspect";
  bytes: Uint8Array;
  extension: string;
}

interface StripRequest {
  id: number;
  op: "strip";
  bytes: Uint8Array;
  extension: string;
}

interface CompressRequest {
  id: number;
  op: "compress-png";
  bytes: Uint8Array;
  extension: string;
  quality: number;
}

interface TransformRequest {
  id: number;
  op: "transform";
  bytes: Uint8Array;
  extension: string;
  spec: TransformSpec;
  format: string | null;
  quality: number;
}

type WorkerRequest = InspectRequest | StripRequest | TransformRequest | CompressRequest;

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: ImageInfo | Uint8Array | { bytes: Uint8Array; removed: string[] };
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
      if (request.op === "inspect") {
        const result = await inspectImage(request.bytes, request.extension);
        scope.postMessage({ id: request.id, ok: true, result });
        return;
      }
      if (request.op === "strip") {
        const result = await stripImageMetadata(request.bytes, request.extension);
        scope.postMessage({ id: request.id, ok: true, result }, [result.bytes.buffer as ArrayBuffer]);
        return;
      }
      if (request.op === "compress-png") {
        const result = await compressPng(request.bytes, request.extension, request.quality);
        scope.postMessage({ id: request.id, ok: true, result }, [result.buffer as ArrayBuffer]);
        return;
      }
      if (request.op === "transform") {
        const result = await transformImage(
          request.bytes,
          request.extension,
          request.spec,
          request.format,
          request.quality,
        );
        scope.postMessage({ id: request.id, ok: true, result }, [result.buffer as ArrayBuffer]);
        return;
      }
      throw new Error("Unsupported image operation.");
    } catch (error) {
      scope.postMessage({ id: request.id, ok: false, error: messageOf(error) });
    }
  })();
};
