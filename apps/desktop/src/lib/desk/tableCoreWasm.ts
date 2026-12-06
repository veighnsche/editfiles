import init, { readTable as wasmReadTable } from "./table-core/core_table.js";

export interface TableSheet {
  name: string;
  rows: string[][];
  truncated: boolean;
}

export interface TableData {
  format: string;
  sheets: TableSheet[];
}

let loading: Promise<void> | null = null;

function wasmUrl(): string {
  const asset = "desk-assets/table-core/core_table_bg.wasm";
  const base = import.meta.env.BASE_URL;
  if (base.startsWith("http")) return `${base.replace(/\/?$/, "/")}${asset}`;
  if (base.startsWith("/")) return `${base.replace(/\/?$/, "/")}${asset}`;
  const path = self.location.pathname;
  const marker = path.indexOf("/_app/");
  const root = marker >= 0 ? path.slice(0, marker + 1) : "/";
  return `${self.location.origin}${root}${asset}`;
}

async function load(): Promise<void> {
  if (!loading) {
    loading = init({ module_or_path: wasmUrl() }).then(() => undefined).catch((error) => {
      loading = null;
      throw error;
    });
  }
  await loading;
}

export async function readTable(bytes: Uint8Array, extension: string): Promise<TableData> {
  await load();
  return JSON.parse(wasmReadTable(bytes, extension)) as TableData;
}
