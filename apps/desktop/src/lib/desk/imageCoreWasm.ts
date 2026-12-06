import init, {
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

export const CORE_OUTPUT_FORMATS = new Set(["avif", "bmp", "tiff", "gif", "ico"]);
export const CORE_INPUT_FORMATS = new Set([
  "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif", "ico",
]);

export async function stripImageMetadata(bytes: Uint8Array, extension: string): Promise<Uint8Array> {
  await load();
  return wasmStripImageMetadata(bytes, extension);
}
