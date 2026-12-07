import init, {
  compressPng as wasmCompressPng,
  imageMetadataKinds as wasmImageMetadataKinds,
  inspectImage as wasmInspectImage,
  stripImageMetadata as wasmStripImageMetadata,
  transformImage as wasmTransformImage,
} from "./image-core/core_image.js";
import { createWasmLoader } from "./wasm";

export interface ImageInfo {
  format: string;
  width: number;
  height: number;
  alpha: boolean;
}

/** A working image in the worker: bytes already in hand, or the stored Blob to read there. */
export interface ImageSource {
  bytes?: Uint8Array;
  blob?: Blob;
}

export interface PreviewResult {
  image: Blob | ImageBitmap;
  width: number;
  height: number;
}

export interface TransformResult {
  bytes: Uint8Array;
  width: number;
  height: number;
  format: string;
  preview: PreviewResult | null;
}

export interface TransformSpec {
  kind: "none" | "resize" | "crop" | "rotate";
  width?: number;
  height?: number;
  preserve?: boolean;
  x?: number;
  y?: number;
  quarter_turns?: number;
  flip_horizontal?: boolean;
  flip_vertical?: boolean;
}

const load = createWasmLoader("desk-assets/image-core/core_image_bg.wasm", (url) =>
  init({ module_or_path: url }),
);

export async function inspectImage(bytes: Uint8Array, extension: string): Promise<ImageInfo> {
  await load();
  return JSON.parse(wasmInspectImage(bytes, extension)) as ImageInfo;
}

export async function transformImage(
  bytes: Uint8Array,
  extension: string,
  spec: TransformSpec,
  format: string | null,
  quality = 84,
): Promise<Uint8Array> {
  await load();
  return wasmTransformImage(bytes, extension, JSON.stringify(spec), format, quality);
}

/** Compress tool for PNG: a palette PNG at `quality` (256, 128 or 64 colours). */
export async function compressPng(bytes: Uint8Array, extension: string, quality: number): Promise<Uint8Array> {
  await load();
  return wasmCompressPng(bytes, extension, quality);
}

export const CORE_OUTPUT_FORMATS = new Set(["avif", "bmp", "tiff", "gif", "ico"]);
export const CORE_INPUT_FORMATS = new Set([
  "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif", "ico",
]);

export async function stripImageMetadata(
  bytes: Uint8Array,
  extension: string,
): Promise<{ bytes: Uint8Array; removed: string[] }> {
  await load();
  const kinds = wasmImageMetadataKinds(bytes, extension);
  return { bytes: wasmStripImageMetadata(bytes, extension), removed: kinds ? kinds.split(",") : [] };
}
