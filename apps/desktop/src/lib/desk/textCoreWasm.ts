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
import { JobCancelledError, reportProgress, type JobOptions, type JobProgress } from "../workspaces/jobs";
import { reportError, reportWorkerError, trackEvent } from "./telemetry";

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

// ---------- large-text sessions (docs/LARGE_FILES_PLAN.md 3.4, Phase 3 lane 3C) ----------
//
// The worker builds a sparse line index over the stored file, so a file far larger than
// the editor can hold still opens and searches. Nothing here loads the file whole.

/** What `openLarge` reports: the file's size, line count, encoding and whether it is read-only. */
export interface LargeTextInfo {
  bytes: number;
  lines: number;
  encoding: string;
  lineEnding: "LF" | "CRLF";
  readOnly: boolean;
}

export interface TextSearchHit {
  /** 0-based line number. */
  line: number;
  preview: string;
}

interface TextWorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  cancelled?: boolean;
}

interface TextWorkerProgress extends JobProgress {
  type: "progress";
  id: number;
}

interface TextRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
  options?: JobOptions;
  timer?: ReturnType<typeof setTimeout>;
}

function isProgress(message: TextWorkerResponse | TextWorkerProgress): message is TextWorkerProgress {
  return (message as TextWorkerProgress).type === "progress";
}

let textWorker: Worker | null = null;
let textSequence = 0;
const textPending = new Map<number, TextRequest>();
/** The file of the last successful open, so a hard worker stop can rebuild the index. */
let lastFile: Blob | null = null;

/** How long a cancelled job gets to stop between chunks before its worker is terminated. */
const CANCEL_GRACE_MS = 3000;

function stopTextWorker(error: Error) {
  textWorker?.terminate();
  textWorker = null;
  const requests = [...textPending.values()];
  textPending.clear();
  for (const request of requests) {
    if (request.timer) clearTimeout(request.timer);
    if (request.signal && request.onAbort) request.signal.removeEventListener("abort", request.onAbort);
    request.reject(error);
  }
}

function textWorkerInstance(): Worker {
  if (textWorker) return textWorker;
  trackEvent("engine_load", "text");
  textWorker = new Worker(new URL("./text-worker.ts", import.meta.url), { type: "module" });
  textWorker.onmessage = (event: MessageEvent<TextWorkerResponse | TextWorkerProgress>) => {
    const message = event.data;
    const request = textPending.get(message.id);
    if (!request) return;
    if (isProgress(message)) {
      if (request.options) reportProgress(request.options, { done: message.done, total: message.total, label: message.label });
      return;
    }
    textPending.delete(message.id);
    if (request.timer) clearTimeout(request.timer);
    if (request.signal && request.onAbort) request.signal.removeEventListener("abort", request.onAbort);
    if (message.ok) request.resolve(message.result);
    else if (message.cancelled) request.reject(new JobCancelledError());
    else {
      const error = new Error(message.error || "This file could not be read.");
      reportError(error, { subsystem: "text", operation: "worker_op", kind: "text" });
      request.reject(error);
    }
  };
  textWorker.onerror = (event: ErrorEvent) => {
    reportWorkerError("text", event);
    stopTextWorker(new Error("The text engine stopped unexpectedly. Try again."));
  };
  textWorker.onmessageerror = (event: MessageEvent) => {
    reportWorkerError("text", event, "message_error");
  };
  return textWorker;
}

function textSend<T>(
  body:
    | { op: "open"; file: Blob }
    | { op: "lines"; from: number; count: number }
    | { op: "search"; query: string; maxHits: number }
    | { op: "close" }
    | { op: "abort"; target: number },
  options?: JobOptions,
): Promise<T> {
  if (options?.signal?.aborted) return Promise.reject(new JobCancelledError());
  const instance = textWorkerInstance();
  const id = ++textSequence;
  return new Promise<T>((resolve, reject) => {
    const request: TextRequest = {
      resolve: resolve as (value: unknown) => void,
      reject,
      signal: options?.signal,
      options,
    };
    if (options?.signal) {
      // 3.7: cancel really stops the work. The worker checks between chunks, which keeps
      // the line index for the next search; if it does not stop in time, it is terminated.
      const onAbort = () => {
        try {
          instance.postMessage({ id: ++textSequence, op: "abort", target: id });
        } catch {
          stopTextWorker(new JobCancelledError());
          return;
        }
        request.timer = setTimeout(() => {
          if (textPending.has(id)) stopTextWorker(new JobCancelledError());
        }, CANCEL_GRACE_MS);
      };
      request.onAbort = onAbort;
      options.signal.addEventListener("abort", onAbort, { once: true });
    }
    textPending.set(id, request);
    instance.postMessage({ id, ...body });
  });
}

/** Build the line index for a stored file, as a job, and describe it. */
export async function openLargeTextSession(file: Blob, options?: JobOptions): Promise<LargeTextInfo> {
  const info = await textSend<LargeTextInfo>({ op: "open", file }, options);
  lastFile = file;
  return info;
}

/** Re-open the last file after a worker was terminated, so a cancel never loses the index. */
async function ensureTextSession(): Promise<void> {
  if (textWorker || !lastFile) return;
  await textSend<LargeTextInfo>({ op: "open", file: lastFile });
}

/** `count` lines from line `from` (0-based) of the open session. */
export async function largeTextLines(from: number, count: number): Promise<string[]> {
  await ensureTextSession();
  return textSend<string[]>({ op: "lines", from, count });
}

/** Every line that contains `query`, case-insensitively, as a job with progress and Cancel. */
export async function searchLargeText(query: string, maxHits: number, options?: JobOptions): Promise<TextSearchHit[]> {
  await ensureTextSession();
  return textSend<TextSearchHit[]>({ op: "search", query, maxHits }, options);
}

/** Release the session's file and index. */
export async function closeLargeTextSession(): Promise<boolean> {
  lastFile = null;
  return textSend<boolean>({ op: "close" });
}
