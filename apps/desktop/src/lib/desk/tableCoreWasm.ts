import init, { readTable as wasmReadTable, rowsForExport as wasmRowsForExport } from "./table-core/core_table.js";
import { createWasmLoader } from "./wasm";

export interface TableSheet {
  name: string;
  rows: string[][];
  truncated: boolean;
}

export interface TableData {
  format: string;
  sheets: TableSheet[];
}

const load = createWasmLoader("desk-assets/table-core/core_table_bg.wasm", (url) =>
  init({ module_or_path: url }),
);

export async function readTable(bytes: Uint8Array, extension: string): Promise<TableData> {
  await load();
  return JSON.parse(wasmReadTable(bytes, extension)) as TableData;
}

export async function rowsForExport(
  bytes: Uint8Array,
  extension: string,
  sheet: number,
  edited: string[][],
): Promise<string[][]> {
  await load();
  return JSON.parse(wasmRowsForExport(bytes, extension, sheet, JSON.stringify(edited))) as string[][];
}
