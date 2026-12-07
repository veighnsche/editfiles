/* tslint:disable */
/* eslint-disable */

/**
 * The whole sheet as it stands: the edited preview merged with `base_json` (the full rows
 * of an earlier transform, or "" for the source file).
 */
export function currentRows(bytes: Uint8Array, extension: string, sheet: number, base_json: string, edited_json: string): string;

export function readTable(bytes: Uint8Array, extension: string): string;

export function rowsForExport(bytes: Uint8Array, extension: string, sheet: number, edited_json: string): string;

export function start(): void;

/**
 * Run a transform on rows that are the whole sheet (it was loaded in full). Returns
 * `{ rows, truncated, summary, full }` like `transformSheet`.
 */
export function transformRows(rows_json: string, op_json: string): string;

/**
 * Run a transform on a whole sheet. Returns `{ rows, truncated, summary, full }` as JSON,
 * where `full` is null unless the preview leaves part of the result out.
 */
export function transformSheet(bytes: Uint8Array, extension: string, sheet: number, base_json: string, edited_json: string, op_json: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly currentRows: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly readTable: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly rowsForExport: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly start: () => void;
    readonly transformRows: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly transformSheet: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number, number];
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
