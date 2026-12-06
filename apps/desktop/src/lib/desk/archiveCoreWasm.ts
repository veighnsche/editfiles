import init, {
  archiveFormat,
  createArchive as wasmCreateArchive,
  extractArchive as wasmExtractArchive,
  listArchive as wasmListArchive,
} from "./archive-core/core_archive.js";
import { createWasmLoader } from "./wasm";

export interface ArchiveEntry {
  name: string;
  size: number;
  is_dir: boolean;
}

export interface ArchiveData {
  format: string;
  entries: ArchiveEntry[];
  truncated: boolean;
}

export interface ExtractSummary {
  files: number;
  bytes: number;
  skipped: number;
}

export interface ExtractedFile {
  name: string;
  bytes: Uint8Array;
  dir: boolean;
}

export interface ArchiveInput {
  name: string;
  bytes: Uint8Array;
  dir: boolean;
}

const load = createWasmLoader("desk-assets/archive-core/core_archive_bg.wasm", (url) =>
  init({ module_or_path: url }),
);

export async function archiveFormatFor(name: string): Promise<string | null> {
  await load();
  return archiveFormat(name) ?? null;
}

export async function listArchive(bytes: Uint8Array, name: string): Promise<ArchiveData> {
  await load();
  return JSON.parse(wasmListArchive(bytes, name)) as ArchiveData;
}

export async function extractArchive(
  bytes: Uint8Array,
  name: string,
  maxFiles: number,
  maxBytes: number,
  onEntry: (name: string, data: Uint8Array, isDir: boolean) => void,
): Promise<ExtractSummary> {
  await load();
  const summary = wasmExtractArchive(bytes, name, maxFiles, maxBytes, (entryName: string, data: Uint8Array, isDir: boolean) => {
    onEntry(String(entryName), new Uint8Array(data), Boolean(isDir));
  });
  return JSON.parse(summary) as ExtractSummary;
}

export async function createArchive(format: string, entries: ArchiveInput[]): Promise<Uint8Array> {
  await load();
  return wasmCreateArchive(
    format,
    entries.map((entry) => ({
      name: entry.name,
      bytes: entry.bytes,
      dir: entry.dir,
    })),
  );
}
