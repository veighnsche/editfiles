import init, {
  batchText as wasmBatchText,
  convertStructured as wasmConvert,
  decodeTextBytes as wasmDecodeText,
  markdownHtml as wasmMarkdownHtml,
  markdownTypst as wasmMarkdownTypst,
  transformText as wasmTransformText,
  validateText as wasmValidate,
} from "./text-core/core_text.js";
import type { TextFormatId, TextOp, TextProblem, TransformSummary } from "../workspaces/transforms";
import { createWasmLoader, type BatchFileResult } from "./wasm";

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

/** The first problem in a JSON, NDJSON, YAML or XML file, or null when it is valid. */
export async function validateText(text: string, format: TextFormatId): Promise<TextProblem | null> {
  await load();
  return JSON.parse(wasmValidate(text, format)) as TextProblem | null;
}

/** Convert JSON, NDJSON, YAML or Markdown text to another format. */
export async function convertStructured(text: string, from: TextFormatId, to: TextFormatId, title: string): Promise<string> {
  await load();
  return wasmConvert(text, from, to, title);
}

/** The Markdown preview's HTML: raw HTML shown as text, no images from the web. */
export async function markdownHtml(text: string): Promise<string> {
  await load();
  return wasmMarkdownHtml(text);
}

/** Markdown as Typst markup, for the PDF template. */
export async function markdownTypst(text: string): Promise<string> {
  await load();
  return wasmMarkdownTypst(text);
}

/** One Batch output from the shared text engine; `changed` 0 means nothing to write. */
export async function batchText(bytes: Uint8Array, extension: string, operation: string): Promise<BatchFileResult> {
  await load();
  const file = wasmBatchText(bytes, extension, operation);
  try {
    return { bytes: file.bytes, ...(JSON.parse(file.meta) as Omit<BatchFileResult, "bytes">) };
  } finally {
    file.free();
  }
}
