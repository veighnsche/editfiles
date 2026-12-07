/* tslint:disable */
/* eslint-disable */

/**
 * One Batch output: `bytes` and `meta` (JSON: extension, changed, message).
 */
export class BatchFile {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly bytes: Uint8Array;
    readonly meta: string;
}

export function batchText(bytes: Uint8Array, extension: string, op: string): BatchFile;

/**
 * Convert JSON, NDJSON, YAML or Markdown to another format (see structured::convert).
 */
export function convertStructured(text: string, from: string, to: string, title: string): string;

export function decodeTextBytes(bytes: Uint8Array): string;

/**
 * The Markdown preview: HTML for the body, with raw HTML shown as text and no web images.
 */
export function markdownHtml(text: string): string;

/**
 * Markdown as Typst markup, for the PDF template.
 */
export function markdownTypst(text: string): string;

export function start(): void;

/**
 * Run a text transform; `op_json` is a `TextOp`. Returns `{ "text", "summary" }` as JSON.
 */
export function transformText(text: string, op_json: string): string;

/**
 * The first problem in `text` as `{ message, line, column }` JSON, or "null" when it is valid.
 */
export function validateText(text: string, format: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_batchfile_free: (a: number, b: number) => void;
    readonly batchText: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly batchfile_bytes: (a: number) => [number, number];
    readonly batchfile_meta: (a: number) => [number, number];
    readonly convertStructured: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly decodeTextBytes: (a: number, b: number) => [number, number, number, number];
    readonly markdownHtml: (a: number, b: number) => [number, number];
    readonly markdownTypst: (a: number, b: number) => [number, number];
    readonly start: () => void;
    readonly transformText: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly validateText: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
