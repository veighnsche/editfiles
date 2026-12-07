// RAR via libarchive.js. The browser has no streaming RAR reader, so this path takes the
// whole archive and every extracted file in memory. The web host caps it at the shared
// archive open limit (512 MB) and the extraction caps; it never pretends to stream.
import { Archive } from "libarchive.js";
import { wasmAssetUrl } from "./wasm";
import type { ArchiveData, ExtractSummary, ExtractedFile } from "./archiveCoreWasm";

let initialized = false;

function ensureInit() {
  if (initialized) return;
  Archive.init({
    workerUrl: wasmAssetUrl("desk-assets/archive-core/libarchive/worker-bundle.js"),
  });
  initialized = true;
}

function safeName(raw: string): string | null {
  if (!raw || raw.startsWith("/") || raw.includes("\0") || raw.includes("\\")) return null;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." || part.includes(":")) return null;
    parts.push(part);
  }
  return parts.length ? parts.join("/") : null;
}

async function open(bytes: Uint8Array, name: string) {
  ensureInit();
  const file = new File([bytes.slice().buffer as ArrayBuffer], name, { type: "application/vnd.rar" });
  const archive = await Archive.open(file);
  const encrypted = await archive.hasEncryptedData();
  if (encrypted) {
    await archive.close();
    throw new Error("This RAR is password-protected. Unlock it first.");
  }
  return archive;
}

export async function listRar(bytes: Uint8Array, name: string): Promise<ArchiveData> {
  const archive = await open(bytes, name);
  try {
    const items = await archive.getFilesArray();
    const entries = [];
    for (const item of items) {
      const file = item.file;
      const entryName = `${item.path ?? ""}${file.name}`.replace(/\\/g, "/");
      if (!entryName) continue;
      entries.push({ name: entryName.replace(/\/+/g, "/"), size: file.size, is_dir: false });
      if (entries.length >= 1000) break;
    }
    return { format: "RAR", entries, truncated: items.length > entries.length };
  } finally {
    await archive.close();
  }
}

export async function extractRar(
  bytes: Uint8Array,
  name: string,
  maxFiles: number,
  maxBytes: number,
): Promise<{ summary: ExtractSummary; files: ExtractedFile[] }> {
  const archive = await open(bytes, name);
  try {
    const items = await archive.getFilesArray();
    if (items.length > maxFiles) {
      throw new Error("This archive exceeds the extraction file limit.");
    }
    let total = 0;
    for (const item of items) total += item.file.size;
    if (total > maxBytes) {
      throw new Error("This archive exceeds the extraction size limit.");
    }

    const tree = (await archive.extractFiles()) as Record<string, unknown>;
    const files: ExtractedFile[] = [];
    let skipped = 0;
    let copied = 0;

    const walk = async (node: Record<string, unknown>, prefix: string) => {
      for (const [key, value] of Object.entries(node)) {
        if (value instanceof File) {
          const safe = safeName(`${prefix}${key}`.replace(/\\/g, "/").replace(/\/+/g, "/"));
          if (!safe) {
            skipped += 1;
            continue;
          }
          const data = new Uint8Array(await value.arrayBuffer());
          if (copied + data.length > maxBytes) {
            throw new Error("This archive exceeds the extraction size limit.");
          }
          copied += data.length;
          files.push({ name: safe, bytes: data, dir: false });
        } else if (value && typeof value === "object") {
          await walk(value as Record<string, unknown>, `${prefix}${key}/`);
        }
      }
    };

    await walk(tree, "");
    return { summary: { files: files.length, bytes: copied, skipped }, files };
  } finally {
    await archive.close().catch(() => undefined);
  }
}
