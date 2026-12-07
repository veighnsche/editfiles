// The web archive worker (docs/LARGE_FILES_PLAN.md 4B).
//
// ZIP is read through zip.js's ranged `BlobReader`, so a 5 GB Zip64 archive is listed
// from its central directory only. TAR, TAR.GZ and GZ stream through
// `DecompressionStream` and a 512-byte-header parser. Neither path ever holds a whole
// archive (or a whole entry) in one buffer unless the caller asked for a Blob.
//
// Extraction streams each entry into the folder the user picked. A file is written under
// a temporary name and renamed when complete; Cancel aborts the writable and deletes the
// temporary file. Without a folder picker the worker builds a stored ZIP from blob parts
// and returns it for download.

import { BlobReader, BlobWriter, ZipReader } from "@zip.js/zip.js";
import {
  createArchive,
  extractArchive,
  listArchive,
  type ArchiveInput,
  type ExtractSummary,
  type ExtractedFile,
} from "./archiveCoreWasm";
import { formatBytes, formatCount } from "../format";

type Kind = "zip" | "tar" | "tar.gz" | "gz";

interface IndexEntry {
  name: string;
  size: number;
  dir: boolean;
  encrypted: boolean;
}

interface SessionState {
  kind: Kind;
  blob: Blob;
  name: string;
  format: string;
  index: IndexEntry[];
  expanded: number;
  encrypted: boolean;
}

interface WorkerRequest {
  id: number;
  op: string;
  [key: string]: unknown;
}

interface CancelRequest {
  op: "cancel";
  target: number;
}

interface ProgressEvent {
  id: number;
  event: "progress";
  progress: { done: number; total?: number; label: string };
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  cancelled?: boolean;
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest | CancelRequest>) => void) | null;
  postMessage: (message: WorkerResponse | ProgressEvent) => void;
}

interface StoredPart {
  name: string;
  blob: Blob;
}

const scope = self as unknown as WorkerScope;
const FIRST_PAGE = 1000;
const sessions = new Map<number, SessionState>();
/** A per-request stop flag. Each long job registers its own controller. */
const running = new Map<number, AbortController>();
/** Last progress time per request, so a 10,000-entry extraction does not flood the UI. */
const lastProgressAt = new Map<number, number>();

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortError(): DOMException {
  return new DOMException("Cancelled.", "AbortError");
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function progress(id: number, done: number, total: number | undefined, label: string): void {
  const now = Date.now();
  const last = lastProgressAt.get(id) ?? 0;
  const finished = total !== undefined && done >= total;
  if (!finished && now - last < 150) return;
  lastProgressAt.set(id, now);
  scope.postMessage({ id, event: "progress", progress: { done, total, label } });
}

function detectKind(name: string): Kind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
  if (lower.endsWith(".zip")) return "zip";
  if (lower.endsWith(".tar")) return "tar";
  if (lower.endsWith(".gz")) return "gz";
  return null;
}

function formatFor(kind: Kind, name: string): string {
  if (kind === "zip") return "ZIP";
  if (kind === "tar") return "TAR";
  if (kind === "gz") return "GZ";
  return name.toLowerCase().endsWith(".tar.gz") ? "TAR.GZ" : "TGZ";
}

function gzStem(name: string): string {
  const base = name.split("/").pop() || name;
  return base.replace(/\.gz$/i, "") || base;
}

function toPublic(entry: IndexEntry): { name: string; size: number; is_dir: boolean } {
  return { name: entry.name, size: entry.size, is_dir: entry.dir };
}

/** The same rules as core-archive's `safe_entry_name`. Returns a normalized relative path. */
function safeEntryName(raw: string): string | null {
  if (!raw || raw.startsWith("/") || raw.includes("\0") || raw.includes("\\")) return null;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." || part.includes(":")) return null;
    parts.push(part);
  }
  return parts.length ? parts.join("/") : null;
}

function matches(name: string, only?: string[]): boolean {
  if (!only?.length) return true;
  const clean = name.replace(/\/+$/, "");
  return only.some((raw) => {
    const selected = raw.replace(/\/+$/, "");
    return clean === selected || clean.startsWith(`${selected}/`);
  });
}

function selectionFor(index: IndexEntry[], only?: string[]): { files: number; bytes: number; encrypted: boolean } {
  let files = 0;
  let bytes = 0;
  let encrypted = false;
  for (const entry of index) {
    if (entry.dir || !matches(entry.name, only)) continue;
    files += 1;
    bytes += entry.size;
    if (entry.encrypted) encrypted = true;
  }
  return { files, bytes, encrypted };
}

// ------------------------------------------------------------------ ZIP (ranged)

async function buildZipSession(
  blob: Blob,
  name: string,
  id: number,
  signal: AbortSignal,
): Promise<SessionState> {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  const index: IndexEntry[] = [];
  let expanded = 0;
  let encrypted = false;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      throwIfAborted(signal);
      const dir = entry.directory === true;
      const size = Number(entry.uncompressedSize) || 0;
      index.push({ name: entry.filename, size, dir, encrypted: entry.encrypted === true });
      if (entry.encrypted) encrypted = true;
      if (!dir) expanded += size;
      if (index.length % 1000 === 0) {
        progress(id, index.length, undefined, `Reading the archive… ${formatCount(index.length)} entries`);
      }
    }
  } finally {
    await reader.close().catch(() => undefined);
  }
  return { kind: "zip", blob, name, format: formatFor("zip", name), index, expanded, encrypted };
}

// ------------------------------------------------------------------ TAR / GZ (streamed)

class StreamReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private chunk: Uint8Array | null = null;
  private at = 0;
  /** Bytes seen so far, for progress while the total is unknown. */
  bytesRead = 0;

  constructor(
    stream: ReadableStream<Uint8Array>,
    private readonly signal: AbortSignal,
  ) {
    this.reader = stream.getReader();
  }

  private async next(): Promise<boolean> {
    throwIfAborted(this.signal);
    const { done, value } = await this.reader.read();
    if (done || !value) {
      this.chunk = null;
      this.at = 0;
      return false;
    }
    this.chunk = value;
    this.at = 0;
    this.bytesRead += value.byteLength;
    return true;
  }

  async readExact(length: number): Promise<Uint8Array> {
    const out = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      if (!this.chunk || this.at >= this.chunk.length) {
        if (!(await this.next())) throw new Error("The archive ends unexpectedly.");
      }
      const take = Math.min(length - filled, this.chunk!.length - this.at);
      out.set(this.chunk!.subarray(this.at, this.at + take), filled);
      this.at += take;
      filled += take;
    }
    return out;
  }

  /** A 512-byte header, or null at a clean end of stream. */
  async readHeader(): Promise<Uint8Array | null> {
    const out = new Uint8Array(512);
    let filled = 0;
    while (filled < 512) {
      if (!this.chunk || this.at >= this.chunk.length) {
        if (!(await this.next())) {
          if (filled === 0) return null;
          throw new Error("The archive ends unexpectedly.");
        }
      }
      const take = Math.min(512 - filled, this.chunk!.length - this.at);
      out.set(this.chunk!.subarray(this.at, this.at + take), filled);
      this.at += take;
      filled += take;
    }
    return out;
  }

  /** A view of up to `max` bytes, or null at the end. The caller must consume it before the next read. */
  async readSome(max: number): Promise<Uint8Array | null> {
    if (!this.chunk || this.at >= this.chunk.length) {
      if (!(await this.next())) return null;
    }
    const take = Math.min(max, this.chunk!.length - this.at);
    const view = this.chunk!.subarray(this.at, this.at + take);
    this.at += take;
    return view;
  }

  async skip(length: number): Promise<void> {
    let left = length;
    while (left > 0) {
      const view = await this.readSome(left);
      if (!view) throw new Error("The archive ends unexpectedly.");
      left -= view.length;
    }
  }

  async cancel(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }
}

function sourceStream(blob: Blob, kind: Kind): ReadableStream<Uint8Array> {
  const stream = blob.stream();
  if (kind === "tar.gz" || kind === "gz") {
    return stream.pipeThrough(new DecompressionStream("gzip"));
  }
  return stream;
}

function cstring(bytes: Uint8Array, at: number, length: number): string {
  const stop = Math.min(bytes.length, at + length);
  let end = at;
  while (end < stop && bytes[end] !== 0) end += 1;
  return textDecoder.decode(bytes.subarray(at, end));
}

function tarSize(header: Uint8Array): number {
  const at = 124;
  if (header[at] & 0x80) {
    let value = 0;
    for (let index = at + 1; index < at + 12; index += 1) value = value * 256 + header[index];
    return value;
  }
  const text = cstring(header, at, 12).trim();
  if (!text) return 0;
  const value = Number.parseInt(text, 8);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function tarPathFromPax(data: Uint8Array): string | null {
  const text = textDecoder.decode(data);
  for (const record of text.split("\n")) {
    const space = record.indexOf(" ");
    if (space < 0) continue;
    const pair = record.slice(space + 1);
    const equals = pair.indexOf("=");
    if (equals < 0) continue;
    if (pair.slice(0, equals) === "path") return pair.slice(equals + 1);
  }
  return null;
}

function isZeroBlock(block: Uint8Array): boolean {
  for (const byte of block) if (byte !== 0) return false;
  return true;
}

interface TarVisitorEntry {
  name: string;
  size: number;
  dir: boolean;
  /** Read the entry's data into `sink`, then consume its padding. */
  read: (sink: (chunk: Uint8Array) => Promise<void> | void) => Promise<void>;
}

type TarVisitor = (entry: TarVisitorEntry) => Promise<boolean | void> | boolean | void;

async function scanTar(reader: StreamReader, signal: AbortSignal, visit: TarVisitor): Promise<void> {
  let longName: string | null = null;
  for (;;) {
    throwIfAborted(signal);
    const header = await reader.readHeader();
    if (!header || isZeroBlock(header)) return;

    const type = header[156];
    const size = tarSize(header);
    const padding = (512 - (size % 512)) % 512;
    let name = cstring(header, 0, 100);
    const prefix = cstring(header, 345, 155);
    if (prefix) name = `${prefix}/${name}`;

    if (type === 0x4c) {
      if (size > 1024 * 1024) {
        await reader.skip(size + padding);
        continue;
      }
      const data = await reader.readExact(size);
      longName = cstring(data, 0, data.length);
      await reader.skip(padding);
      continue;
    }
    if (type === 0x78) {
      if (size > 1024 * 1024) {
        await reader.skip(size + padding);
        continue;
      }
      const data = await reader.readExact(size);
      const path = tarPathFromPax(data);
      if (path) longName = path;
      await reader.skip(padding);
      continue;
    }
    if (type === 0x67) {
      await reader.skip(size + padding);
      continue;
    }
    if (longName) {
      name = longName;
      longName = null;
    }

    const dir = type === 0x35 || name.endsWith("/");
    // Hard links, symlinks and device nodes carry no extractable content.
    if (!dir && type !== 0 && type !== 0x30 && type !== 0x37) {
      await reader.skip(size + padding);
      continue;
    }

    let consumed = false;
    const read = async (sink: (chunk: Uint8Array) => Promise<void> | void): Promise<void> => {
      if (consumed) return;
      consumed = true;
      let left = size;
      while (left > 0) {
        throwIfAborted(signal);
        const chunk = await reader.readSome(Math.min(left, 1 << 20));
        if (!chunk) throw new Error("The archive ends unexpectedly.");
        await sink(chunk);
        left -= chunk.length;
      }
      await reader.skip(padding);
    };

    const stop = await visit({ name, size, dir, read });
    if (stop === false) {
      await reader.cancel();
      return;
    }
    if (!consumed) await reader.skip(size + padding);
  }
}

async function buildTarSession(
  blob: Blob,
  archiveName: string,
  kind: Kind,
  id: number,
  signal: AbortSignal,
): Promise<SessionState> {
  if (kind === "gz") {
    let size = 0;
    if (blob.size >= 4) {
      const tail = new Uint8Array(await blob.slice(blob.size - 4).arrayBuffer());
      size = (tail[0] | (tail[1] << 8) | (tail[2] << 16) | (tail[3] << 24)) >>> 0;
    }
    return {
      kind,
      blob,
      name: archiveName,
      format: formatFor(kind, archiveName),
      index: [{ name: gzStem(archiveName), size, dir: false, encrypted: false }],
      expanded: size,
      encrypted: false,
    };
  }

  const reader = new StreamReader(sourceStream(blob, kind), signal);
  const index: IndexEntry[] = [];
  let expanded = 0;
  let lastReport = 0;
  try {
    await scanTar(reader, signal, (entry) => {
      index.push({ name: entry.name, size: entry.size, dir: entry.dir, encrypted: false });
      if (!entry.dir) expanded += entry.size;
      if (index.length % 200 === 0 || reader.bytesRead - lastReport >= 32 * 1024 * 1024) {
        lastReport = reader.bytesRead;
        progress(id, reader.bytesRead, undefined, `Reading the archive… ${formatBytes(reader.bytesRead)}`);
      }
    });
  } finally {
    await reader.cancel();
  }
  progress(id, reader.bytesRead, undefined, `Reading the archive… ${formatBytes(reader.bytesRead)}`);
  return {
    kind,
    blob,
    name: archiveName,
    format: formatFor(kind, archiveName),
    index,
    expanded,
    encrypted: false,
  };
}

// ------------------------------------------------------------------ folder writes

async function ensureDirectory(root: FileSystemDirectoryHandle, safe: string): Promise<void> {
  let directory = root;
  for (const part of safe.split("/")) {
    if (!part) continue;
    directory = await directory.getDirectoryHandle(part, { create: true });
  }
}

/**
 * Write one entry under a hidden temporary name, then rename it. `fill` owns the writable
 * and must close it on success. Any failure removes the temporary file, so Cancel leaves
 * no partial file behind.
 */
async function writeStreamedFile(
  root: FileSystemDirectoryHandle,
  finalName: string,
  sessionId: number,
  fill: (writable: FileSystemWritableFileStream) => Promise<void>,
): Promise<void> {
  const tempName = `.${finalName}.efpart-${sessionId}`;
  const handle = await root.getFileHandle(tempName, { create: true });
  const writable = await handle.createWritable();
  try {
    await fill(writable);
  } catch (error) {
    try {
      await writable.abort();
    } catch {
      // Already closed or locked; the temporary file still has to go.
    }
    await root.removeEntry(tempName).catch(() => undefined);
    throw error;
  }
  try {
    await commitFile(root, handle, tempName, finalName);
  } catch (error) {
    await root.removeEntry(tempName).catch(() => undefined);
    throw error;
  }
}

type MovableFileHandle = FileSystemFileHandle & {
  move?: (parent: FileSystemDirectoryHandle, name?: string) => Promise<void>;
};

async function commitFile(
  root: FileSystemDirectoryHandle,
  handle: FileSystemFileHandle,
  tempName: string,
  finalName: string,
): Promise<void> {
  const movable = handle as MovableFileHandle;
  if (typeof movable.move === "function") {
    try {
      await movable.move(root, finalName);
      return;
    } catch {
      // Most likely the destination already exists on this browser.
      await root.removeEntry(finalName).catch(() => undefined);
      try {
        await movable.move(root, finalName);
        return;
      } catch {
        // Fall through to a streamed copy.
      }
    }
  }
  const target = await root.getFileHandle(finalName, { create: true });
  const writable = await target.createWritable();
  const source = await handle.getFile();
  await source.stream().pipeTo(writable);
  await root.removeEntry(tempName).catch(() => undefined);
}

// ------------------------------------------------------------------ extraction

async function extractZip(
  id: number,
  state: SessionState,
  only: string[] | undefined,
  directory: FileSystemDirectoryHandle | undefined,
  maxFiles: number,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ summary: ExtractSummary; blob?: Blob }> {
  const selection = selectionFor(state.index, only);
  if (selection.encrypted) throw new Error("This ZIP is password-protected. Unlock it first.");
  const parts: StoredPart[] = [];
  let files = 0;
  let bytes = 0;
  let skipped = 0;

  const reader = new ZipReader(new BlobReader(state.blob), { useWebWorkers: false });
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      throwIfAborted(signal);
      if (!matches(entry.filename, only)) continue;

      if (entry.directory) {
        const safe = safeEntryName(entry.filename.replace(/\/+$/, ""));
        if (!safe) continue;
        if (directory) {
          await ensureDirectory(directory, safe);
        } else {
          parts.push({ name: `${safe}/`, blob: new Blob([]) });
        }
        continue;
      }
      if (entry.encrypted) throw new Error("This ZIP is password-protected. Unlock it first.");
      const safe = safeEntryName(entry.filename);
      if (!safe) {
        skipped += 1;
        continue;
      }
      if (files >= maxFiles) throw new Error("This archive exceeds the extraction file limit.");
      const size = Number(entry.uncompressedSize) || 0;
      if (bytes + size > maxBytes) throw new Error("This archive exceeds the extraction size limit.");

      if (directory) {
        const segments = safe.split("/");
        const finalName = segments.pop()!;
        let parent = directory;
        for (const part of segments) parent = await parent.getDirectoryHandle(part, { create: true });
        await writeStreamedFile(parent, finalName, id, async (writable) => {
          await entry.getData(writable as unknown as WritableStream, { signal, useWebWorkers: false });
        });
        files += 1;
        bytes += size;
      } else {
        const blob = await entry.getData(new BlobWriter("application/octet-stream"), {
          signal,
          useWebWorkers: false,
        });
        parts.push({ name: safe, blob });
        files += 1;
        bytes += blob.size;
      }
      progress(id, files, selection.files, `Extracting ${formatCount(files)} of ${formatCount(selection.files)} ${selection.files === 1 ? "file" : "files"}`);
    }
  } finally {
    await reader.close().catch(() => undefined);
  }

  if (directory) return { summary: { files, bytes, skipped } };
  const blob = await buildStoredZip(parts, id, signal);
  return { summary: { files, bytes, skipped }, blob };
}

async function extractTar(
  id: number,
  state: SessionState,
  only: string[] | undefined,
  directory: FileSystemDirectoryHandle | undefined,
  maxFiles: number,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ summary: ExtractSummary; blob?: Blob }> {
  const selection = selectionFor(state.index, only);
  const parts: StoredPart[] = [];
  let files = 0;
  let bytes = 0;
  let skipped = 0;

  const reader = new StreamReader(sourceStream(state.blob, state.kind), signal);
  try {
    await scanTar(reader, signal, async (entry) => {
      if (entry.dir) {
        if (matches(entry.name, only)) {
          const safe = safeEntryName(entry.name.replace(/\/+$/, ""));
          if (safe) {
            if (directory) await ensureDirectory(directory, safe);
            else parts.push({ name: `${safe}/`, blob: new Blob([]) });
          }
        }
        return;
      }
      if (!matches(entry.name, only)) return;
      const safe = safeEntryName(entry.name);
      if (!safe) {
        skipped += 1;
        return;
      }
      if (files >= maxFiles) throw new Error("This archive exceeds the extraction file limit.");
      if (bytes + entry.size > maxBytes) throw new Error("This archive exceeds the extraction size limit.");

      let written = 0;
      if (directory) {
        const segments = safe.split("/");
        const finalName = segments.pop()!;
        let parent = directory;
        for (const part of segments) parent = await parent.getDirectoryHandle(part, { create: true });
        await writeStreamedFile(parent, finalName, id, async (writable) => {
          await entry.read(async (chunk) => {
            if (bytes + written + chunk.length > maxBytes) {
              throw new Error("This archive exceeds the extraction size limit.");
            }
            await writable.write(chunk as unknown as FileSystemWriteChunkType);
            written += chunk.length;
          });
          await writable.close();
        });
      } else {
        const chunks: BlobPart[] = [];
        await entry.read(async (chunk) => {
          if (bytes + written + chunk.length > maxBytes) {
            throw new Error("This archive exceeds the extraction size limit.");
          }
          written += chunk.length;
          chunks.push(chunk as unknown as BlobPart);
        });
        parts.push({ name: safe, blob: new Blob(chunks) });
      }
      files += 1;
      bytes += written;
      progress(id, files, selection.files, `Extracting ${formatCount(files)} of ${formatCount(selection.files)} ${selection.files === 1 ? "file" : "files"}`);
    });
  } finally {
    await reader.cancel();
  }

  if (directory) return { summary: { files, bytes, skipped } };
  const blob = await buildStoredZip(parts, id, signal);
  return { summary: { files, bytes, skipped }, blob };
}

async function extractGz(
  id: number,
  state: SessionState,
  directory: FileSystemDirectoryHandle | undefined,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ summary: ExtractSummary; blob?: Blob }> {
  const entry = state.index[0];
  const safe = safeEntryName(entry.name);
  const name = safe ?? (state.name.replace(/\.gz$/i, "") || "extracted");
  const reader = new StreamReader(sourceStream(state.blob, "gz"), signal);
  let written = 0;
  let blob: Blob | undefined;

  try {
    if (directory) {
      await writeStreamedFile(directory, name.split("/").pop() || name, id, async (writable) => {
        for (;;) {
          throwIfAborted(signal);
          const chunk = await reader.readSome(1 << 20);
          if (!chunk) break;
          if (written + chunk.length > maxBytes) throw new Error("This archive exceeds the extraction size limit.");
          await writable.write(chunk as unknown as FileSystemWriteChunkType);
          written += chunk.length;
          progress(id, written, undefined, `Extracting… ${formatBytes(written)}`);
        }
        await writable.close();
      });
    } else {
      const chunks: BlobPart[] = [];
      for (;;) {
        throwIfAborted(signal);
        const chunk = await reader.readSome(1 << 20);
        if (!chunk) break;
        if (written + chunk.length > maxBytes) throw new Error("This archive exceeds the extraction size limit.");
        written += chunk.length;
        chunks.push(chunk as unknown as BlobPart);
        progress(id, written, undefined, `Extracting… ${formatBytes(written)}`);
      }
      blob = new Blob(chunks);
    }
  } finally {
    await reader.cancel();
  }

  if (directory) return { summary: { files: 1, bytes: written, skipped: 0 } };
  const zip = await buildStoredZip([{ name, blob: blob ?? new Blob([]) }], id, signal);
  return { summary: { files: 1, bytes: written, skipped: 0 }, blob: zip };
}

// ------------------------------------------------------------------ stored ZIP

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc: number, chunk: Uint8Array): number {
  let value = crc;
  for (let index = 0; index < chunk.length; index += 1) {
    value = CRC_TABLE[(value ^ chunk[index]) & 0xff] ^ (value >>> 8);
  }
  return value;
}

async function blobCrc(blob: Blob, signal: AbortSignal): Promise<number> {
  const reader = blob.stream().getReader();
  let crc = 0xffffffff;
  for (;;) {
    throwIfAborted(signal);
    const { done, value } = await reader.read();
    if (done) break;
    if (value) crc = crc32Update(crc, value);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface PreparedPart extends StoredPart {
  crc: number;
  offset: number;
}

function localHeader(part: PreparedPart): Uint8Array {
  const name = textEncoder.encode(part.name);
  const bytes = new Uint8Array(30 + name.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true);
  view.setUint16(8, 0, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, 0, true);
  view.setUint32(14, part.crc, true);
  view.setUint32(18, part.blob.size, true);
  view.setUint32(22, part.blob.size, true);
  view.setUint16(26, name.length, true);
  view.setUint16(28, 0, true);
  bytes.set(name, 30);
  return bytes;
}

function centralHeader(part: PreparedPart): Uint8Array {
  const name = textEncoder.encode(part.name);
  const bytes = new Uint8Array(46 + name.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, 0, true);
  view.setUint16(14, 0, true);
  view.setUint32(16, part.crc, true);
  view.setUint32(20, part.blob.size, true);
  view.setUint32(24, part.blob.size, true);
  view.setUint16(28, name.length, true);
  view.setUint16(30, 0, true);
  view.setUint16(32, 0, true);
  view.setUint16(34, 0, true);
  view.setUint16(36, 0, true);
  view.setUint32(38, 0, true);
  view.setUint32(42, part.offset, true);
  bytes.set(name, 46);
  return bytes;
}

/** A stored (uncompressed) ZIP assembled from blob parts; no whole archive is copied. */
async function buildStoredZip(parts: StoredPart[], id: number, signal: AbortSignal): Promise<Blob> {
  const total = parts.reduce((sum, part) => sum + part.blob.size, 0);
  let done = 0;
  const prepared: PreparedPart[] = [];
  for (const part of parts) {
    throwIfAborted(signal);
    const crc = await blobCrc(part.blob, signal);
    prepared.push({ ...part, crc, offset: 0 });
    done += part.blob.size;
    progress(id, done, total, `Making the ZIP… ${formatBytes(done)} of ${formatBytes(total)}`);
  }

  const chunks: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const part of prepared) {
    part.offset = offset;
    const header = localHeader(part);
    chunks.push(header as unknown as BlobPart, part.blob as unknown as BlobPart);
    offset += header.byteLength + part.blob.size;
    central.push(centralHeader(part));
    if (offset >= 0xffffffff) throw new Error("This archive is too large for a downloaded ZIP.");
  }

  const centralBytes = new Uint8Array(central.reduce((sum, bytes) => sum + bytes.byteLength, 0));
  let at = 0;
  for (const bytes of central) {
    centralBytes.set(bytes, at);
    at += bytes.byteLength;
  }
  chunks.push(centralBytes as unknown as BlobPart);

  if (prepared.length >= 0xffff || centralBytes.byteLength >= 0xffffffff) {
    throw new Error("This archive is too large for a downloaded ZIP.");
  }
  const eocd = new Uint8Array(22);
  const view = new DataView(eocd.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(4, 0, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, prepared.length, true);
  view.setUint16(10, prepared.length, true);
  view.setUint32(12, centralBytes.byteLength, true);
  view.setUint32(16, offset, true);
  view.setUint16(20, 0, true);
  chunks.push(eocd as unknown as BlobPart);

  return new Blob(chunks, { type: "application/zip" });
}

// ------------------------------------------------------------------ single entry

async function openEntryFromSession(
  state: SessionState,
  name: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ name: string; blob: Blob }> {
  if (state.kind === "zip") {
    const reader = new ZipReader(new BlobReader(state.blob), { useWebWorkers: false });
    try {
      for await (const entry of reader.getEntriesGenerator()) {
        throwIfAborted(signal);
        if (entry.filename !== name || entry.directory) continue;
        if (entry.encrypted) throw new Error("This ZIP is password-protected. Unlock it first.");
        if (Number(entry.uncompressedSize) > maxBytes) {
          throw new Error("That file is too large to open here. Extract it from the desktop app instead.");
        }
        const blob = await entry.getData(new BlobWriter("application/octet-stream"), {
          signal,
          useWebWorkers: false,
        });
        return { name: entry.filename, blob };
      }
    } finally {
      await reader.close().catch(() => undefined);
    }
    throw new Error("That entry could not be extracted.");
  }

  if (state.kind === "gz") {
    if (state.index[0]?.size > maxBytes) {
      throw new Error("That file is too large to open here. Extract it from the desktop app instead.");
    }
    const reader = new StreamReader(sourceStream(state.blob, "gz"), signal);
    const chunks: BlobPart[] = [];
    let written = 0;
    try {
      for (;;) {
        throwIfAborted(signal);
        const chunk = await reader.readSome(1 << 20);
        if (!chunk) break;
        written += chunk.length;
        if (written > maxBytes) {
          throw new Error("That file is too large to open here. Extract it from the desktop app instead.");
        }
        chunks.push(chunk as unknown as BlobPart);
      }
    } finally {
      await reader.cancel();
    }
    return { name: state.index[0]?.name ?? gzStem(state.name), blob: new Blob(chunks) };
  }

  let found: { name: string; blob: Blob } | null = null;
  const reader = new StreamReader(sourceStream(state.blob, state.kind), signal);
  try {
    await scanTar(reader, signal, async (entry) => {
      if (entry.dir || entry.name !== name) return;
      if (entry.size > maxBytes) {
        throw new Error("That file is too large to open here. Extract it from the desktop app instead.");
      }
      const chunks: BlobPart[] = [];
      await entry.read(async (chunk) => {
        chunks.push(chunk as unknown as BlobPart);
      });
      found = { name: entry.name, blob: new Blob(chunks) };
      return false;
    });
  } finally {
    await reader.cancel();
  }
  if (!found) throw new Error("That entry could not be extracted.");
  return found;
}

// ------------------------------------------------------------------ request handling

async function openSession(request: WorkerRequest, signal: AbortSignal): Promise<unknown> {
  const blob = request.blob as Blob;
  const name = request.name as string;
  const kind = detectKind(name);
  if (!kind) throw new Error("This archive format is read in memory, not streamed.");
  const session = Number(request.session);
  const state =
    kind === "zip"
      ? await buildZipSession(blob, name, request.id, signal)
      : await buildTarSession(blob, name, kind, request.id, signal);
  throwIfAborted(signal);
  sessions.set(session, state);
  return {
    format: state.format,
    total: state.index.length,
    entries: state.index.slice(0, FIRST_PAGE).map(toPublic),
    expandedBytes: state.expanded,
    archiveBytes: state.blob.size,
    encrypted: state.encrypted,
  };
}

function stateFor(request: WorkerRequest): SessionState {
  const state = sessions.get(Number(request.session));
  if (!state) throw new Error("This archive is no longer open. Open it again.");
  return state;
}

async function handleLegacy(request: WorkerRequest, signal: AbortSignal): Promise<unknown> {
  if (request.op === "list") {
    return listArchive(request.bytes as Uint8Array, request.name as string);
  }
  if (request.op === "extract") {
    const files: ExtractedFile[] = [];
    let done = 0;
    const summary = await extractArchive(
      request.bytes as Uint8Array,
      request.name as string,
      Number(request.maxFiles),
      Number(request.maxBytes),
      (name, bytes, dir) => {
        if (signal.aborted) throw abortError();
        files.push({ name, bytes, dir });
        done += 1;
        progress(request.id, done, undefined, `Extracting ${formatCount(done)} files`);
      },
    );
    return { summary, files };
  }
  if (request.op === "create") {
    return createArchive(request.format as string, request.entries as ArchiveInput[]);
  }
  return undefined;
}

async function handle(request: WorkerRequest, signal: AbortSignal): Promise<unknown> {
  switch (request.op) {
    case "list":
    case "extract":
    case "create":
      return handleLegacy(request, signal);

    case "open":
      return openSession(request, signal);

    case "listPage": {
      const state = stateFor(request);
      const offset = Math.max(0, Number(request.offset) || 0);
      const count = Math.max(0, Number(request.count) || 0);
      return {
        entries: state.index.slice(offset, offset + count).map(toPublic),
        total: state.index.length,
      };
    }

    case "selection": {
      const state = stateFor(request);
      return selectionFor(state.index, request.only as string[] | undefined);
    }

    case "extractSession": {
      const state = stateFor(request);
      const only = request.only as string[] | undefined;
      const directory = request.directory as FileSystemDirectoryHandle | undefined;
      const maxFiles = Number(request.maxFiles) || 0;
      const maxBytes = Number(request.maxBytes) || 0;
      if (state.kind === "zip") {
        return extractZip(request.id, state, only, directory, maxFiles, maxBytes, signal);
      }
      if (state.kind === "gz") {
        return extractGz(request.id, state, directory, maxBytes, signal);
      }
      return extractTar(request.id, state, only, directory, maxFiles, maxBytes, signal);
    }

    case "openEntry": {
      const state = stateFor(request);
      return openEntryFromSession(
        state,
        request.name as string,
        Number(request.maxBytes) || 0,
        signal,
      );
    }

    case "closeSession":
      sessions.delete(Number(request.session));
      return true;

    default:
      throw new Error("Unsupported archive operation.");
  }
}

function isCancelMessage(message: WorkerRequest | CancelRequest): message is CancelRequest {
  return (message as CancelRequest).op === "cancel" && typeof (message as CancelRequest).target === "number";
}

scope.onmessage = (event) => {
  const message = event.data;
  if (isCancelMessage(message)) {
    running.get(message.target)?.abort();
    return;
  }
  const request = message;
  const controller = new AbortController();
  running.set(request.id, controller);
  void (async () => {
    try {
      const result = await handle(request, controller.signal);
      if (result === undefined && request.op !== "closeSession") {
        throw new Error("Unsupported archive operation.");
      }
      scope.postMessage({ id: request.id, ok: true, result });
    } catch (error) {
      const cancelled = controller.signal.aborted || (error as { name?: string } | null)?.name === "AbortError";
      if (cancelled) {
        scope.postMessage({ id: request.id, ok: false, cancelled: true, error: "Cancelled." });
      } else {
        scope.postMessage({ id: request.id, ok: false, error: messageOf(error) });
      }
    } finally {
      running.delete(request.id);
      lastProgressAt.delete(request.id);
    }
  })();
};
