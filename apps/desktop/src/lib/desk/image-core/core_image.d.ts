/* tslint:disable */
/* eslint-disable */

export function compressPng(bytes: Uint8Array, extension: string, quality: number): Uint8Array;

/**
 * What `stripImageMetadata` would remove, comma separated ("exif,xmp"); empty when nothing.
 */
export function imageMetadataKinds(bytes: Uint8Array, extension: string): string;

export function inspectImage(bytes: Uint8Array, extension: string): string;

export function start(): void;

export function stripImageMetadata(bytes: Uint8Array, extension: string): Uint8Array;

export function transformImage(bytes: Uint8Array, extension: string, spec: string, format: string | null | undefined, quality: number): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly compressPng: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly imageMetadataKinds: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly inspectImage: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly start: () => void;
    readonly stripImageMetadata: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly transformImage: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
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
