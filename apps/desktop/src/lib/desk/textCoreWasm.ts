import init, { decodeTextBytes as wasmDecodeText, transformText as wasmTransformText } from "./text-core/core_text.js";
import type { TextOp, TransformSummary } from "../workspaces/transforms";
import { createWasmLoader } from "./wasm";

const load = createWasmLoader("desk-assets/text-core/core_text_bg.wasm", (url) =>
  init({ module_or_path: url }),
);

export async function decodeTextBytes(bytes: Uint8Array): Promise<string> {
  await load();
  return wasmDecodeText(bytes);
}

export async function transformText(text: string, op: TextOp): Promise<{ text: string; summary: TransformSummary }> {
  await load();
  return JSON.parse(wasmTransformText(text, JSON.stringify(op))) as { text: string; summary: TransformSummary };
}
