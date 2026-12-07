// Large-spreadsheet sessions over a stored file, off the main thread
// (docs/LARGE_FILES_PLAN.md 3.4, 3.6, Phase 3 lane 3C).
//
// A CSV or TSV is indexed with the same sparse record index the Rust core builds
// (`crates/core-table/src/index.rs`): a record boundary is a newline outside quotes, and
// the byte offset of every 1024th record is kept. Rows come from `Blob.slice` at those
// offsets. Saving a patch streams the source record by record and writes a new Blob, so
// neither the whole file nor the whole output sits in the JS heap.
//
// Workbooks (XLSX, XLS, ODS) have no streaming reader in the WASM core yet, so they keep
// the bounded whole-file read the preview used before.

import {
  columnStats,
  combineOutputs,
  combinePreview,
  readFirstSheet,
  currentRows,
  readTable,
  rowsForExport,
  transformRows,
  transformSheet,
  typstTableData,
  writeRows,
  writeWorkbook,
} from "./tableCoreWasm";
import { formatCount } from "../format";
import type { CombineOp, TableFormat, TableOp, WriteOptions } from "../workspaces/transforms";
import type { CombineOther } from "./tableCoreWasm";

/** The chunk size for indexing, reading and saving. */
const CHUNK = 4 * 1024 * 1024;
/** The sparse stride, shared with the Rust index. */
const STRIDE = 1024;
/** How much of the file is read to detect its encoding. */
const HEAD = 64 * 1024;
/** How many bytes of output Uint8Array parts are held before they become a Blob. */
const FLUSH = 16 * 1024 * 1024;

type EncodingKind = "utf8" | "utf16le" | "utf16be" | "legacy";

interface TableEncoding {
  kind: EncodingKind;
  decoderLabel: string;
  bom: number;
}

interface RecordIndex {
  offsets: number[];
  recordCount: number;
  columns: number;
}

interface TableSession {
  file: Blob;
  size: number;
  extension: string;
  delimiter: number;
  delimiterText: string;
  encoding: TableEncoding;
  index: RecordIndex;
}

type WorkerRequest =
  | { id: number; op: "read"; bytes: Uint8Array; extension: string }
  | { id: number; op: "export"; bytes: Uint8Array; extension: string; sheet: number; edited: string[][] }
  | { id: number; op: "current"; bytes: Uint8Array; extension: string; sheet: number; base: string[][] | null; edited: string[][] }
  | { id: number; op: "transform-rows"; rows: string[][]; transform: TableOp }
  | { id: number; op: "write"; rows: string[][]; format: TableFormat; options: WriteOptions }
  | { id: number; op: "workbook"; sheets: [string, string[][]][]; options: WriteOptions }
  | { id: number; op: "typst-data"; rows: string[][]; options: WriteOptions }
  | { id: number; op: "stats"; rows: string[][]; header: boolean; decimalComma: boolean }
  | { id: number; op: "first-sheet"; bytes: Uint8Array; extension: string }
  | { id: number; op: "combine"; rows: string[][]; name: string; header: boolean; others: CombineOther[]; job: CombineOp; previewRows: number }
  | {
      id: number;
      op: "transform";
      bytes: Uint8Array;
      extension: string;
      sheet: number;
      base: string[][] | null;
      edited: string[][];
      transform: TableOp;
    }
  | { id: number; op: "session-open"; file: Blob; extension: string }
  | { id: number; op: "session-rows"; from: number; count: number }
  | { id: number; op: "session-save-patch"; patch: Record<string, string> }
  | { id: number; op: "session-close" }
  | { id: number; op: "abort"; target: number };

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  cancelled?: boolean;
}

interface WorkerProgress {
  type: "progress";
  id: number;
  done: number;
  total: number;
  label: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse | WorkerProgress) => void;
};

let session: TableSession | null = null;
let lastReport = 0;
// Jobs the main thread asked to stop; checked between chunks so the index survives.
const cancelled = new Set<number>();

class Cancelled extends Error {}

function checkCancelled(id: number) {
  if (cancelled.has(id)) throw new Cancelled("Cancelled.");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reportProgress(id: number, done: number, total: number, label: string, force = false) {
  const now = Date.now();
  if (!force && done < total && now - lastReport < 150) return;
  lastReport = now;
  scope.postMessage({ type: "progress", id, done, total, label });
}

async function readChunk(file: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

function looksLikeUtf8(bytes: Uint8Array): boolean {
  let end = bytes.length;
  for (let back = 1; back <= 4 && end - back >= 0; back += 1) {
    const byte = bytes[end - back];
    if ((byte & 0xc0) === 0x80) continue;
    const needed = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    if (needed > back) end -= back;
    break;
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end));
    return true;
  } catch {
    return false;
  }
}

function detectEncoding(head: Uint8Array): TableEncoding {
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
    return { kind: "utf8", decoderLabel: "utf-8", bom: 3 };
  }
  if (head[0] === 0xff && head[1] === 0xfe) {
    return { kind: "utf16le", decoderLabel: "utf-16le", bom: 2 };
  }
  if (head[0] === 0xfe && head[1] === 0xff) {
    return { kind: "utf16be", decoderLabel: "utf-16be", bom: 2 };
  }
  if (looksLikeUtf8(head)) return { kind: "utf8", decoderLabel: "utf-8", bom: 0 };
  return { kind: "legacy", decoderLabel: "windows-1252", bom: 0 };
}

function isUtf16(encoding: TableEncoding): boolean {
  return encoding.kind === "utf16le" || encoding.kind === "utf16be";
}

/** The record index state machine from `crates/core-table/src/index.rs`. */
interface ScanState {
  inQuotes: boolean;
  quotePending: boolean;
  fields: number;
  recordStarted: boolean;
  recordCount: number;
  columns: number;
}

function newScan(): ScanState {
  return { inQuotes: false, quotePending: false, fields: 1, recordStarted: false, recordCount: 0, columns: 0 };
}

/** Feed one byte (or one UTF-16 code unit when `unit` is true). `after` is the absolute
 * byte offset after it, where the next record would start. */
function scanUnit(
  state: ScanState,
  value: number,
  delimiter: number,
  after: number,
  offsets: number[],
) {
  if (state.quotePending) {
    state.quotePending = false;
    if (value === 0x22) {
      state.recordStarted = true;
      return;
    }
    state.inQuotes = false;
  }
  if (value === 0x22) {
    if (state.inQuotes) state.quotePending = true;
    else state.inQuotes = true;
    state.recordStarted = true;
    return;
  }
  if (state.inQuotes) {
    state.recordStarted = true;
    return;
  }
  if (value === delimiter) {
    state.fields += 1;
    state.recordStarted = true;
  } else if (value === 0x0a) {
    state.recordCount += 1;
    if (state.recordCount % STRIDE === 0) offsets.push(after);
    state.columns = Math.max(state.columns, state.fields);
    state.fields = 1;
    state.recordStarted = false;
  } else if (value !== 0x0d) {
    state.recordStarted = true;
  }
}

async function buildRecordIndex(
  file: Blob,
  size: number,
  delimiter: number,
  encoding: TableEncoding,
  id: number,
): Promise<RecordIndex> {
  const offsets = [0];
  const state = newScan();
  let position = encoding.bom;

  if (isUtf16(encoding)) {
    const little = encoding.kind === "utf16le";
    let pending: number | null = null;
    let unitsSeen = 0;
    while (position < size) {
      checkCancelled(id);
      const end = Math.min(position + CHUNK, size);
      const chunk = await readChunk(file, position, end);
      let index = 0;
      if (pending !== null && chunk.length > 0) {
        const value = little ? pending | (chunk[0] << 8) : (pending << 8) | chunk[0];
        unitsSeen += 1;
        scanUnit(state, value, delimiter, encoding.bom + unitsSeen * 2, offsets);
        pending = null;
        index = 1;
      }
      for (; index + 1 < chunk.length; index += 2) {
        const value = little ? chunk[index] | (chunk[index + 1] << 8) : (chunk[index] << 8) | chunk[index + 1];
        unitsSeen += 1;
        scanUnit(state, value, delimiter, encoding.bom + unitsSeen * 2, offsets);
      }
      if (index < chunk.length) pending = chunk[index];
      position = end;
      reportProgress(id, position - encoding.bom, Math.max(1, size - encoding.bom), `Indexing… ${formatCount(state.recordCount)} rows`);
    }
  } else {
    while (position < size) {
      checkCancelled(id);
      const end = Math.min(position + CHUNK, size);
      const chunk = await readChunk(file, position, end);
      const base = position;
      for (let index = 0; index < chunk.length; index += 1) {
        scanUnit(state, chunk[index], delimiter, base + index + 1, offsets);
      }
      position = end;
      reportProgress(id, position - encoding.bom, Math.max(1, size - encoding.bom), `Indexing… ${formatCount(state.recordCount)} rows`);
    }
  }

  if (state.recordStarted) {
    state.recordCount += 1;
    state.columns = Math.max(state.columns, state.fields);
  }
  return { offsets, recordCount: state.recordCount, columns: state.columns };
}

/** Parse CSV records from decoded text, keeping every complete record. */
class CsvParser {
  private fields: string[] = [];
  private field = "";
  private inQuotes = false;
  private afterQuote = false;
  private started = false;

  constructor(private readonly delimiter: string) {}

  push(text: string, emit: (row: string[]) => void) {
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (char !== "\r") this.started = true;
      if (this.afterQuote) {
        this.afterQuote = false;
        if (char === '"') {
          this.field += '"';
          continue;
        }
        this.inQuotes = false;
      }
      if (this.inQuotes) {
        if (char === '"') this.afterQuote = true;
        else this.field += char;
        continue;
      }
      if (char === '"') {
        this.inQuotes = true;
        continue;
      }
      if (char === this.delimiter) {
        this.fields.push(this.field);
        this.field = "";
        continue;
      }
      if (char === "\n") {
        this.fields.push(this.field);
        const row = this.fields;
        this.fields = [];
        this.field = "";
        this.started = false;
        emit(row);
        continue;
      }
      if (char === "\r") continue;
      this.field += char;
    }
  }

  finish(emit: (row: string[]) => void) {
    if (!this.started) return;
    this.fields.push(this.field);
    const row = this.fields;
    this.fields = [];
    this.field = "";
    this.started = false;
    emit(row);
  }
}

function decode(bytes: Uint8Array, encoding: TableEncoding): string {
  return new TextDecoder(encoding.decoderLabel).decode(bytes);
}

async function sessionRows(from: number, count: number, id: number): Promise<string[][]> {
  if (!session || count <= 0) return [];
  const start = Math.max(0, Math.floor(from));
  if (start >= session.index.recordCount) return [];
  const block = Math.floor(start / STRIDE);
  const nearest = session.index.offsets[block];
  if (nearest === undefined) return [];
  const skip = start % STRIDE;
  const rows: string[][] = [];
  const parser = new CsvParser(session.delimiterText);
  const decoder = new TextDecoder(session.encoding.decoderLabel);
  let seen = 0;
  let position = nearest;
  const emit = (row: string[]) => {
    if (seen >= skip && rows.length < count) rows.push(row);
    seen += 1;
  };
  while (position < session.size && rows.length < count) {
    checkCancelled(id);
    const end = Math.min(position + CHUNK, session.size);
    const chunk = await readChunk(session.file, position, end);
    parser.push(decoder.decode(chunk, { stream: true }), emit);
    position = end;
  }
  if (rows.length < count) parser.finish(emit);
  return rows;
}

async function sessionOpen(file: Blob, extension: string, id: number) {
  const size = file.size;
  if (size === 0) throw new Error("This file is empty.");
  const ext = extension.trim().replace(/^\./, "").toLowerCase();
  if (ext !== "csv" && ext !== "tsv") {
    throw new Error("Row paging is only available for CSV and TSV files.");
  }
  const delimiterText = ext === "tsv" ? "\t" : ",";
  const delimiter = delimiterText.charCodeAt(0);
  const head = await readChunk(file, 0, Math.min(size, HEAD));
  const encoding = detectEncoding(head);
  const index = await buildRecordIndex(file, size, delimiter, encoding, id);
  session = { file, size, extension: ext, delimiter, delimiterText, encoding, index };
  const rows = (await sessionRows(0, 200, id)).map((row) => row.slice(0, 30));
  reportProgress(id, size, size, `Indexed ${formatCount(index.recordCount)} rows`, true);
  return {
    format: ext.toUpperCase(),
    sheets: [
      {
        name: "Data",
        rows,
        truncated: index.recordCount > 200 || index.columns > 30,
        rowCount: index.recordCount,
        columnCount: Math.max(index.columns, rows.reduce((widest, row) => Math.max(widest, row.length), 0)),
      },
    ],
  };
}

// ---------- patch save (streams the source, writes a new Blob) ----------

function parsePatch(patch: Record<string, string>): Map<number, Map<number, string>> {
  const rows = new Map<number, Map<number, string>>();
  for (const [key, value] of Object.entries(patch)) {
    const [rowText, columnText] = key.split(":");
    const row = Number(rowText);
    const column = Number(columnText);
    if (!Number.isInteger(row) || !Number.isInteger(column) || row < 0 || column < 0) continue;
    const cells = rows.get(row) ?? new Map<number, string>();
    cells.set(column, value);
    rows.set(row, cells);
  }
  return rows;
}

function bomBytes(encoding: TableEncoding): Uint8Array | null {
  if (encoding.kind === "utf8" && encoding.bom === 3) return new Uint8Array([0xef, 0xbb, 0xbf]);
  if (encoding.kind === "utf16le") return new Uint8Array([0xff, 0xfe]);
  if (encoding.kind === "utf16be") return new Uint8Array([0xfe, 0xff]);
  return null;
}

/** A reverse table for the legacy fallback, decoded from every single byte once. */
let legacyMap: Map<string, number> | null = null;

function legacyEncoder(): Map<string, number> {
  if (legacyMap) return legacyMap;
  const decoder = new TextDecoder("windows-1252");
  const map = new Map<string, number>();
  for (let byte = 0; byte < 256; byte += 1) {
    const char = decoder.decode(new Uint8Array([byte]));
    if (!map.has(char)) map.set(char, byte);
  }
  legacyMap = map;
  return map;
}

function encodeText(text: string, encoding: TableEncoding): Uint8Array {
  if (encoding.kind === "utf16le" || encoding.kind === "utf16be") {
    const out = new Uint8Array(text.length * 2);
    const little = encoding.kind === "utf16le";
    for (let index = 0; index < text.length; index += 1) {
      const unit = text.charCodeAt(index);
      out[index * 2] = little ? unit & 0xff : unit >> 8;
      out[index * 2 + 1] = little ? unit >> 8 : unit & 0xff;
    }
    return out;
  }
  if (encoding.kind === "legacy") {
    const map = legacyEncoder();
    const out = new Uint8Array(text.length);
    for (let index = 0; index < text.length; index += 1) {
      out[index] = map.get(text[index]) ?? 0x3f;
    }
    return out;
  }
  return new TextEncoder().encode(text);
}

/** The raw text of every cell in one record, quotes and escapes included. */
function rawCells(body: string, delimiter: string): string[] {
  const cells: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (inQuotes) {
      if (char === '"') {
        if (body[index + 1] === '"') index += 1;
        else inQuotes = false;
      }
      continue;
    }
    if (char === '"' && index === start) {
      inQuotes = true;
      continue;
    }
    if (char === delimiter) {
      cells.push(body.slice(start, index));
      start = index + 1;
    }
  }
  cells.push(body.slice(start));
  return cells;
}

function encodeCell(value: string, delimiter: string): string {
  return value.includes(delimiter) || /["\r\n]/.test(value)
    ? `"${value.replaceAll('"', '""')}"`
    : value;
}

function concatBytes(parts: Uint8Array[], total: number): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Stream the source record by record. Records that are not patched are copied byte for
 * byte; a patched record is decoded, its edited cells re-quoted, and encoded again in the
 * file's own encoding, so the rest of the file is unchanged.
 */
async function sessionSavePatch(patch: Record<string, string>, id: number): Promise<Blob> {
  if (!session) throw new Error("Open the file before saving edits.");
  const { file, size, encoding, delimiter, delimiterText } = session;
  const patches = parsePatch(patch);
  const blobs: Blob[] = [];
  let parts: BlobPart[] = [];
  let held = 0;
  const flush = () => {
    if (!parts.length) return;
    blobs.push(new Blob(parts));
    parts = [];
    held = 0;
  };
  const push = (bytes: Uint8Array) => {
    parts.push(bytes as unknown as BlobPart);
    held += bytes.length;
    if (held >= FLUSH) flush();
  };

  const bom = bomBytes(encoding);
  if (bom) push(bom);

  const utf16 = isUtf16(encoding);
  const little = encoding.kind === "utf16le";
  const state = { inQuotes: false, quotePending: false };
  let carry: Uint8Array[] = [];
  let carryLength = 0;
  let recordIndex = 0;
  let position = encoding.bom;

  const emitRecord = (raw: Uint8Array) => {
    const cells = patches.get(recordIndex);
    if (!cells || cells.size === 0) {
      push(raw);
    } else {
      const text = decode(raw, encoding);
      let body = text;
      let terminator = "";
      if (body.endsWith("\n")) {
        body = body.slice(0, -1);
        terminator = "\n";
        if (body.endsWith("\r")) {
          body = body.slice(0, -1);
          terminator = "\r\n";
        }
      }
      const rawList = rawCells(body, delimiterText);
      const rebuilt = rawList
        .map((value, column) => {
          const next = cells.get(column);
          return next === undefined ? value : encodeCell(next, delimiterText);
        })
        .join(delimiterText);
      push(encodeText(rebuilt + terminator, encoding));
    }
    recordIndex += 1;
  };

  while (position < size) {
    checkCancelled(id);
    const end = Math.min(position + CHUNK, size);
    const chunk = await readChunk(file, position, end);
    let start = 0;
    const step = utf16 ? 2 : 1;
    for (let offset = 0; offset + step <= chunk.length; offset += step) {
      let value: number;
      if (utf16) {
        value = little ? chunk[offset] | (chunk[offset + 1] << 8) : (chunk[offset] << 8) | chunk[offset + 1];
      } else {
        value = chunk[offset];
      }
      if (state.quotePending) {
        state.quotePending = false;
        if (value === 0x22) continue;
        state.inQuotes = false;
      }
      if (value === 0x22) {
        if (state.inQuotes) state.quotePending = true;
        else state.inQuotes = true;
        continue;
      }
      if (state.inQuotes) continue;
      if (value !== 0x0a) continue;
      const piece = chunk.subarray(start, offset + step);
      if (carryLength > 0) {
        carry.push(piece);
        emitRecord(concatBytes(carry, carryLength + piece.length));
      } else {
        emitRecord(piece);
      }
      carry = [];
      carryLength = 0;
      start = offset + step;
    }
    if (start < chunk.length) {
      const tail = chunk.subarray(start);
      carry.push(tail);
      carryLength += tail.length;
    }
    position = end;
    reportProgress(id, position - encoding.bom, Math.max(1, size - encoding.bom), "Saving…");
  }

  if (carryLength > 0) emitRecord(concatBytes(carry, carryLength));
  flush();
  reportProgress(id, Math.max(1, size - encoding.bom), Math.max(1, size - encoding.bom), "Saved", true);
  return new Blob(blobs, { type: delimiter === 0x09 ? "text/tab-separated-values" : "text/csv" });
}

async function run(request: WorkerRequest): Promise<unknown> {
  switch (request.op) {
    case "export":
      return rowsForExport(request.bytes, request.extension, request.sheet, request.edited);
    case "current":
      return currentRows(request.bytes, request.extension, request.sheet, request.base, request.edited);
    case "transform":
      return transformSheet(request.bytes, request.extension, request.sheet, request.base, request.edited, request.transform);
    case "transform-rows":
      return transformRows(request.rows, request.transform);
    case "write":
      return writeRows(request.rows, request.format, request.options);
    case "workbook":
      return writeWorkbook(request.sheets, request.options);
    case "typst-data":
      return typstTableData(request.rows, request.options);
    case "stats":
      return columnStats(request.rows, request.header, request.decimalComma);
    case "first-sheet":
      return readFirstSheet(request.bytes, request.extension);
    case "combine":
      return request.previewRows > 0
        ? combinePreview(request.rows, request.name, request.header, request.others, request.job, request.previewRows)
        : combineOutputs(request.rows, request.name, request.header, request.others, request.job);
    case "session-open":
      return sessionOpen(request.file, request.extension, request.id);
    case "session-rows":
      return sessionRows(request.from, request.count, request.id);
    case "session-save-patch":
      return sessionSavePatch(request.patch, request.id);
    case "session-close":
      session = null;
      return true;
    case "abort":
      cancelled.add(request.target);
      return true;
    default:
      return readTable(request.bytes, request.extension);
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  void (async () => {
    try {
      scope.postMessage({ id: request.id, ok: true, result: await run(request) });
    } catch (error) {
      if (error instanceof Cancelled) cancelled.delete(request.id);
      scope.postMessage({
        id: request.id,
        ok: false,
        error: messageOf(error),
        ...(error instanceof Cancelled ? { cancelled: true } : {}),
      });
    }
  })();
};
