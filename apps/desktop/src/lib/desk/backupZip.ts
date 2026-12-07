// A stored (uncompressed) ZIP, written and read without holding a file in memory.
// Backup v2 uses it because every payload is already compressed or is a media file:
// stored entries let a 3 GB desk become a Blob whose parts point at the OPFS files.

import { checkJob, reportProgress, type JobOptions } from "../workspaces/jobs.ts";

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

export interface StoredZipPart {
  name: string;
  blob: Blob;
}

interface PreparedPart extends StoredZipPart {
  crc: number;
  size: number;
  offset: number;
}

const encoder = new TextEncoder();
const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;

function u16(view: DataView, at: number, value: number) {
  view.setUint16(at, value, true);
}

function u32(view: DataView, at: number, value: number) {
  view.setUint32(at, value >>> 0, true);
}

function u64(view: DataView, at: number, value: number) {
  view.setBigUint64(at, BigInt(Math.max(0, Math.floor(value))), true);
}

async function crcOf(blob: Blob, options: JobOptions | undefined, done: number, total: number): Promise<number> {
  const reader = blob.stream().getReader();
  let crc = 0xffffffff;
  let read = 0;
  for (;;) {
    checkJob(options?.signal);
    const { done: ended, value } = await reader.read();
    if (ended) break;
    crc = crc32Update(crc, value);
    read += value.byteLength;
    reportProgress(options, {
      done: done + read,
      total,
      label: "Preparing the backup…",
    });
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function localHeader(part: PreparedPart): Uint8Array {
  const name = encoder.encode(part.name);
  const extraLength = 20;
  const bytes = new Uint8Array(30 + name.length + extraLength);
  const view = new DataView(bytes.buffer);
  u32(view, 0, LOCAL_SIG);
  u16(view, 4, 45);
  u16(view, 6, 0x0800);
  u16(view, 8, 0);
  u16(view, 10, 0);
  u16(view, 12, 0x0021);
  u32(view, 14, part.crc);
  u32(view, 18, 0xffffffff);
  u32(view, 22, 0xffffffff);
  u16(view, 26, name.length);
  u16(view, 28, extraLength);
  bytes.set(name, 30);
  const extra = 30 + name.length;
  u16(view, extra, 0x0001);
  u16(view, extra + 2, 16);
  u64(view, extra + 4, part.size);
  u64(view, extra + 12, part.size);
  return bytes;
}

function centralHeader(part: PreparedPart): Uint8Array {
  const name = encoder.encode(part.name);
  const extraLength = 28;
  const bytes = new Uint8Array(46 + name.length + extraLength);
  const view = new DataView(bytes.buffer);
  u32(view, 0, CENTRAL_SIG);
  u16(view, 4, 45);
  u16(view, 6, 45);
  u16(view, 8, 0x0800);
  u16(view, 10, 0);
  u16(view, 12, 0);
  u16(view, 14, 0x0021);
  u32(view, 16, part.crc);
  u32(view, 20, 0xffffffff);
  u32(view, 24, 0xffffffff);
  u16(view, 28, name.length);
  u16(view, 30, extraLength);
  u16(view, 32, 0);
  u16(view, 34, 0);
  u16(view, 36, 0);
  u32(view, 38, 0);
  u32(view, 42, 0xffffffff);
  bytes.set(name, 46);
  const extra = 46 + name.length;
  u16(view, extra, 0x0001);
  u16(view, extra + 2, 24);
  u64(view, extra + 4, part.size);
  u64(view, extra + 12, part.size);
  u64(view, extra + 20, part.offset);
  return bytes;
}

/**
 * Build a stored ZIP from `parts`. Each file's CRC is streamed, then the Blob is assembled
 * from headers and the original Blob objects, so memory stays flat. Zip64 records are used
 * for every entry, so a 5 GB file and a 3 GB desk are both valid.
 */
export async function storedZip(parts: StoredZipPart[], options: JobOptions = {}): Promise<Blob> {
  const total = parts.reduce((sum, part) => sum + part.blob.size, 0);
  let done = 0;
  const prepared: PreparedPart[] = [];
  for (const part of parts) {
    checkJob(options.signal);
    const crc = await crcOf(part.blob, options, done, total);
    prepared.push({ ...part, crc, size: part.blob.size, offset: 0 });
    done += part.blob.size;
  }
  checkJob(options.signal);

  const chunks: BlobPart[] = [];
  let offset = 0;
  const central: Uint8Array[] = [];
  for (const part of prepared) {
    part.offset = offset;
    const header = localHeader(part);
    chunks.push(header as unknown as BlobPart, part.blob as unknown as BlobPart);
    offset += header.byteLength + part.size;
    central.push(centralHeader(part));
  }

  const centralBytes = new Uint8Array(central.reduce((sum, bytes) => sum + bytes.byteLength, 0));
  let at = 0;
  for (const bytes of central) {
    centralBytes.set(bytes, at);
    at += bytes.byteLength;
  }
  const centralOffset = offset;
  chunks.push(centralBytes as unknown as BlobPart);

  const needsZip64 = centralOffset >= 0xffffffff || centralBytes.byteLength >= 0xffffffff || prepared.length >= 0xffff;
  if (needsZip64) {
    const zip64 = new Uint8Array(56);
    const view = new DataView(zip64.buffer);
    u32(view, 0, ZIP64_EOCD_SIG);
    u64(view, 4, 44);
    u16(view, 12, 45);
    u16(view, 14, 45);
    u32(view, 16, 0);
    u32(view, 20, 0);
    u64(view, 24, prepared.length);
    u64(view, 32, prepared.length);
    u64(view, 40, centralBytes.byteLength);
    u64(view, 48, centralOffset);
    const locator = new Uint8Array(20);
    const locatorView = new DataView(locator.buffer);
    u32(locatorView, 0, ZIP64_LOCATOR_SIG);
    u32(locatorView, 4, 0);
    u64(locatorView, 8, centralOffset + centralBytes.byteLength);
    u32(locatorView, 16, 1);
    chunks.push(zip64 as unknown as BlobPart, locator as unknown as BlobPart);
  }

  const eocd = new Uint8Array(22);
  const view = new DataView(eocd.buffer);
  u32(view, 0, EOCD_SIG);
  u16(view, 4, 0);
  u16(view, 6, 0);
  u16(view, 8, needsZip64 ? 0xffff : prepared.length);
  u16(view, 10, needsZip64 ? 0xffff : prepared.length);
  u32(view, 12, needsZip64 ? 0xffffffff : centralBytes.byteLength);
  u32(view, 16, needsZip64 ? 0xffffffff : centralOffset);
  u16(view, 20, 0);
  chunks.push(eocd as unknown as BlobPart);

  reportProgress(options, { done: total, total, label: "Making the backup…" });
  return new Blob(chunks, { type: "application/zip" });
}

export interface ZipEntry {
  name: string;
  blob: Blob;
  size: number;
}

async function readAt(file: Blob, start: number, length: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, start + length).arrayBuffer());
}

interface CentralRecord {
  name: string;
  size: number;
  method: number;
  localOffset: number;
}

function parseZip64Extra(extra: Uint8Array, needs: { size: boolean; offset: boolean }): { size?: number; offset?: number } {
  let at = 0;
  while (at + 4 <= extra.length) {
    const view = new DataView(extra.buffer, extra.byteOffset + at, extra.byteLength - at);
    const id = view.getUint16(0, true);
    const length = view.getUint16(2, true);
    if (id === 0x0001) {
      let cursor = 4;
      const result: { size?: number; offset?: number } = {};
      if (needs.size && cursor + 8 <= 4 + length) {
        result.size = Number(view.getBigUint64(cursor, true));
        cursor += 8;
        // The compressed size follows the uncompressed size; both are present here.
        if (cursor + 8 <= 4 + length) cursor += 8;
      }
      if (needs.offset && cursor + 8 <= 4 + length) {
        result.offset = Number(view.getBigUint64(cursor, true));
      }
      return result;
    }
    at += 4 + length;
  }
  return {};
}

/**
 * Read the central directory of a stored ZIP made by `storedZip`. Only the requested
 * entries are sliced out; a 3 GB backup never becomes one ArrayBuffer.
 */
export async function readStoredZip(file: Blob, wanted: string[], options: JobOptions = {}): Promise<Map<string, ZipEntry>> {
  if (file.size < 22) throw new Error("That backup is empty.");
  const tailSize = Math.min(file.size, 66_000);
  const tail = await readAt(file, file.size - tailSize, tailSize);
  let eocdAt = -1;
  for (let index = tail.length - 22; index >= 0; index -= 1) {
    if (tail[index] === 0x50 && tail[index + 1] === 0x4b && tail[index + 2] === 0x05 && tail[index + 3] === 0x06) {
      eocdAt = index;
      break;
    }
  }
  if (eocdAt < 0) throw new Error("That file is not an EditFiles backup.");
  const eocd = new DataView(tail.buffer, tail.byteOffset + eocdAt, 22);
  let count = eocd.getUint16(10, true);
  let centralSize = eocd.getUint32(12, true);
  let centralOffset = eocd.getUint32(16, true);
  const eocdAbsolute = file.size - tailSize + eocdAt;
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    const locator = new DataView(await readAt(file, eocdAbsolute - 20, 20).then((bytes) => bytes.buffer));
    if (locator.getUint32(0, true) !== ZIP64_LOCATOR_SIG) throw new Error("That backup has an invalid ZIP64 directory.");
    const zip64Offset = Number(locator.getBigUint64(8, true));
    const zip64 = new DataView(await readAt(file, zip64Offset, 56).then((bytes) => bytes.buffer));
    if (zip64.getUint32(0, true) !== ZIP64_EOCD_SIG) throw new Error("That backup has an invalid ZIP64 record.");
    count = Number(zip64.getBigUint64(32, true));
    centralSize = Number(zip64.getBigUint64(40, true));
    centralOffset = Number(zip64.getBigUint64(48, true));
  }
  const directory = await readAt(file, centralOffset, centralSize);
  const records = new Map<string, CentralRecord>();
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    checkJob(options.signal);
    if (at + 46 > directory.length) throw new Error("That backup's directory is damaged.");
    const view = new DataView(directory.buffer, directory.byteOffset + at, directory.byteLength - at);
    if (view.getUint32(0, true) !== CENTRAL_SIG) throw new Error("That backup's directory is damaged.");
    const flags = view.getUint16(8, true);
    const method = view.getUint16(10, true);
    const compressed = view.getUint32(20, true);
    const uncompressed = view.getUint32(24, true);
    const nameLength = view.getUint16(28, true);
    const extraLength = view.getUint16(30, true);
    const commentLength = view.getUint16(32, true);
    const localOffset = view.getUint32(42, true);
    const name = new TextDecoder().decode(directory.subarray(at + 46, at + 46 + nameLength));
    const extra = directory.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
    const zip64 = parseZip64Extra(extra, {
      size: compressed === 0xffffffff || uncompressed === 0xffffffff,
      offset: localOffset === 0xffffffff,
    });
    if (flags & 1) throw new Error("That backup is encrypted.");
    records.set(name, {
      name,
      size: zip64.size ?? uncompressed,
      method,
      localOffset: zip64.offset ?? localOffset,
    });
    at += 46 + nameLength + extraLength + commentLength;
  }

  const entries = new Map<string, ZipEntry>();
  for (const name of wanted) {
    const record = records.get(name);
    if (!record) continue;
    checkJob(options.signal);
    if (record.method !== 0) throw new Error("That backup uses an unsupported compression method.");
    const local = await readAt(file, record.localOffset, 30);
    const view = new DataView(local.buffer);
    if (view.getUint32(0, true) !== LOCAL_SIG) throw new Error("That backup's file entry is damaged.");
    const nameLength = view.getUint16(26, true);
    const extraLength = view.getUint16(28, true);
    const start = record.localOffset + 30 + nameLength + extraLength;
    entries.set(name, { name, size: record.size, blob: file.slice(start, start + record.size) });
  }
  return entries;
}
