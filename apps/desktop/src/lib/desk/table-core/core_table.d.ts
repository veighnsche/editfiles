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

export function batchTable(bytes: Uint8Array, extension: string, op: string): BatchFile;

/**
 * Stats for each column of a whole sheet, as JSON.
 */
export function columnStats(rows_json: string, header: boolean, decimal_comma: boolean): string;

/**
 * Run a Combine job. `others_json` is `[{ name, rows }]`. With `preview_rows` above 0 it
 * returns a CombinePreview; with 0, every output as `[fileName, rows]` for writeRows.
 */
export function combineTables(current_json: string, name: string, header: boolean, others_json: string, op_json: string, preview_rows: number): string;

/**
 * The whole sheet as it stands: the edited preview merged with `base_json` (the full rows
 * of an earlier transform, or "" for the source file).
 */
export function currentRows(bytes: Uint8Array, extension: string, sheet: number, base_json: string, edited_json: string): string;

/**
 * The first sheet of another file, every row, as JSON. For Append and Merge.
 */
export function readFirstSheet(bytes: Uint8Array, extension: string): string;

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

/**
 * The JSON the Typst table template reads, for Convert to PDF.
 */
export function typstTableData(rows_json: string, options_json: string): string;

/**
 * Write one whole sheet in `format` ("csv", "json", "xlsx", …). Returns the file's bytes.
 */
export function writeRows(rows_json: string, format: string, options_json: string): Uint8Array;

/**
 * Write every sheet into one XLSX workbook. `sheets_json` is `[[name, rows], …]`.
 */
export function writeWorkbook(sheets_json: string, options_json: string): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_batchfile_free: (a: number, b: number) => void;
    readonly batchTable: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly batchfile_bytes: (a: number) => [number, number];
    readonly batchfile_meta: (a: number) => [number, number];
    readonly columnStats: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly combineTables: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => [number, number, number, number];
    readonly currentRows: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly readFirstSheet: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly readTable: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly rowsForExport: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly start: () => void;
    readonly transformRows: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly transformSheet: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number, number];
    readonly typstTableData: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly writeRows: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly writeWorkbook: (a: number, b: number, c: number, d: number) => [number, number, number, number];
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
