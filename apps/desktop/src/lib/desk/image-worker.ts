import {
  compressPng,
  inspectImage,
  stripImageMetadata,
  transformImage,
  type ImageInfo,
  type ImageSource,
  type PreviewResult,
  type TransformResult,
  type TransformSpec,
} from "./imageCoreWasm";
import { PREVIEW_MAX_SIDE } from "../workspaces/image/limits";

interface InspectRequest {
  id: number;
  op: "inspect";
  bytes: Uint8Array;
  extension: string;
}

interface PreviewRequest {
  id: number;
  op: "preview";
  blob: Blob;
  width: number;
  height: number;
  maxSide: number;
}

interface RasterizeRequest {
  id: number;
  op: "rasterize";
  blob: Blob;
  maxSide: number;
}

interface StripRequest {
  id: number;
  op: "strip";
  source: ImageSource;
  extension: string;
}

interface CompressRequest {
  id: number;
  op: "compress-png";
  source: ImageSource;
  extension: string;
  quality: number;
}

interface TransformRequest {
  id: number;
  op: "transform";
  source: ImageSource;
  extension: string;
  spec: TransformSpec;
  format: string | null;
  quality: number;
  previewSide: number;
}

type WorkerRequest =
  | InspectRequest
  | PreviewRequest
  | RasterizeRequest
  | StripRequest
  | TransformRequest
  | CompressRequest;

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?:
    | ImageInfo
    | PreviewResult
    | Uint8Array
    | { bytes: Uint8Array; removed: string[] }
    | { bytes: Uint8Array; width: number; height: number }
    | TransformResult;
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function mimeFor(extension: string): string {
  switch (extension.toLowerCase()) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "gif":
      return "image/gif";
    case "bmp":
      return "image/bmp";
    case "tif":
    case "tiff":
      return "image/tiff";
    default:
      return "application/octet-stream";
  }
}

async function sourceBytes(source: ImageSource): Promise<Uint8Array> {
  if (source.bytes) return source.bytes;
  if (source.blob) return new Uint8Array(await source.blob.arrayBuffer());
  throw new Error("This image is no longer available.");
}

async function sourceBlob(source: ImageSource, extension: string): Promise<Blob> {
  if (source.blob) return source.blob;
  const bytes = await sourceBytes(source);
  return new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeFor(extension) });
}

/**
 * Decode at a bounded size in the worker. The browser's resizeWidth decodes straight to the
 * preview size where it can, so a 300 MP file never becomes a 300 MP bitmap in the page
 * (docs/LARGE_FILES_PLAN.md 4C).
 */
async function previewOf(
  blob: Blob,
  width: number,
  height: number,
  maxSide: number,
): Promise<PreviewResult> {
  if (!(width > 0) || !(height > 0)) {
    // The header could not be read by the core; measure the image in the worker instead.
    const probe = await createImageBitmap(blob);
    width = probe.width;
    height = probe.height;
    probe.close();
  }
  const scale = Math.min(1, maxSide / Math.max(width, height, 1));
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, {
      resizeWidth: targetWidth,
      resizeHeight: targetHeight,
      resizeQuality: "high",
    });
  } catch {
    // An older browser may not resize during decode; the full decode still happens in the
    // worker, never on the page's main thread.
    bitmap = await createImageBitmap(blob);
  }
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(targetWidth, targetHeight);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not prepare the preview.");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
    bitmap.close();
    const image = await canvas.convertToBlob({ type: "image/png" });
    return { image, width: targetWidth, height: targetHeight };
  }
  return { image: bitmap, width: targetWidth, height: targetHeight };
}

async function rasterizeOf(blob: Blob, maxSide: number): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height, 1));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  if (typeof OffscreenCanvas === "undefined") {
    bitmap.close();
    throw new Error("This browser cannot rasterize this image.");
  }
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not prepare the image.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const png = await canvas.convertToBlob({ type: "image/png" });
  return { bytes: new Uint8Array(await png.arrayBuffer()), width, height };
}

/** SVG and AVIF are decoded by the browser, then edited as PNG in the WASM core. */
async function prepared(
  source: ImageSource,
  extension: string,
): Promise<{ bytes: Uint8Array; extension: string }> {
  const ext = extension.toLowerCase();
  if (ext === "svg" || ext === "avif") {
    const raster = await rasterizeOf(await sourceBlob(source, extension), PREVIEW_MAX_SIDE);
    return { bytes: raster.bytes, extension: "png" };
  }
  return { bytes: await sourceBytes(source), extension: ext };
}

async function transformRequest(request: TransformRequest): Promise<TransformResult> {
  const source = await prepared(request.source, request.extension);
  const output = request.format ?? (source.extension === "jpeg" ? "jpg" : source.extension);
  const bytes = await transformImage(
    source.bytes,
    source.extension,
    request.spec,
    output,
    request.quality,
  );
  const info = await inspectImage(bytes, output);
  let preview: PreviewResult | null = null;
  if (info.width > request.previewSide || info.height > request.previewSide) {
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeFor(output) });
    preview = await previewOf(blob, info.width, info.height, request.previewSide);
  }
  return { bytes, width: info.width, height: info.height, format: output, preview };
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
      if (request.op === "preview") {
        const result = await previewOf(request.blob, request.width, request.height, request.maxSide);
        const transfer: Transferable[] =
          result.image instanceof ImageBitmap ? [result.image] : [];
        scope.postMessage({ id: request.id, ok: true, result }, transfer);
        return;
      }
      if (request.op === "rasterize") {
        const result = await rasterizeOf(request.blob, request.maxSide);
        scope.postMessage({ id: request.id, ok: true, result }, [result.bytes.buffer as ArrayBuffer]);
        return;
      }
      if (request.op === "strip") {
        const bytes = await sourceBytes(request.source);
        const result = await stripImageMetadata(bytes, request.extension);
        scope.postMessage({ id: request.id, ok: true, result }, [result.bytes.buffer as ArrayBuffer]);
        return;
      }
      if (request.op === "compress-png") {
        const source = await prepared(request.source, request.extension);
        const result = await compressPng(source.bytes, source.extension, request.quality);
        scope.postMessage({ id: request.id, ok: true, result }, [result.buffer as ArrayBuffer]);
        return;
      }
      if (request.op === "transform") {
        const result = await transformRequest(request);
        const transfer: Transferable[] = [result.bytes.buffer as ArrayBuffer];
        if (result.preview?.image instanceof ImageBitmap) transfer.push(result.preview.image);
        scope.postMessage({ id: request.id, ok: true, result }, transfer);
        return;
      }
      throw new Error("Unsupported image operation.");
    } catch (error) {
      scope.postMessage({ id: request.id, ok: false, error: messageOf(error) });
    }
  })();
};
