/* tslint:disable */
/* eslint-disable */

export function compressPdf(bytes: Uint8Array): Uint8Array;

export function extractPdfPages(bytes: Uint8Array, pages: Uint32Array): Uint8Array;

export function mergePdfs(sources: Array<any>): Uint8Array;

export function pdfPageCount(bytes: Uint8Array): number;

export function rotatePdfPages(bytes: Uint8Array, pages: Uint32Array, degrees: bigint): Uint8Array;

export function splitPdf(bytes: Uint8Array): Array<any>;

export function start(): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly compressPdf: (a: number, b: number) => [number, number, number, number];
    readonly extractPdfPages: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly mergePdfs: (a: any) => [number, number, number, number];
    readonly pdfPageCount: (a: number, b: number) => [number, number, number];
    readonly rotatePdfPages: (a: number, b: number, c: number, d: number, e: bigint) => [number, number, number, number];
    readonly splitPdf: (a: number, b: number) => [number, number, number];
    readonly start: () => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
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
