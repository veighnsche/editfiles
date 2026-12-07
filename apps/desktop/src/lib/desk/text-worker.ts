// Large-text sessions over a stored file, off the main thread (docs/LARGE_FILES_PLAN.md
// 3.4, 3.6, Phase 3 lane 3C).
//
// The worker never reads the whole file into the JS heap. It builds the same sparse line
// index the Rust core builds (`crates/core-text/src/index.rs`): offsets every 1024 lines,
// in 4 MB chunks, so a 2 GB log needs a few megabytes of index. Lines and search results
// come from `Blob.slice` at those offsets. The main thread cancels a job with an "abort"
// message, which stops it between chunks, and terminates the worker only if it does not
// stop in time.
//
// The `File`/`Blob` is structured-cloned once, which is a handle: it does not copy the
// bytes.

import { formatCount } from "../format";
import { readOnlyAbove } from "../limits";

/** The chunk size for indexing and search, from 3.4. */
const CHUNK = 4 * 1024 * 1024;
/** The sparse stride, shared with the Rust index. */
const STRIDE = 1024;
/** How much of the file is read to detect the encoding and line endings. */
const HEAD = 64 * 1024;
/** The longest preview a search hit keeps. */
const PREVIEW = 240;

type EncodingKind = "utf8" | "utf16le" | "utf16be" | "legacy";

interface TextEncoding {
  kind: EncodingKind;
  /** What the workspace shows: "UTF-8", "UTF-16 LE", "Legacy encoding". */
  label: string;
  /** The TextDecoder label used for slices of the file. */
  decoderLabel: string;
  /** Bytes before the first line: 3 for a UTF-8 BOM, 2 for UTF-16, otherwise 0. */
  bom: number;
}

interface LargeSession {
  file: Blob;
  size: number;
  encoding: TextEncoding;
  lineEnding: "LF" | "CRLF";
  readOnly: boolean;
  offsets: number[];
  lineCount: number;
}

interface LargeTextInfo {
  bytes: number;
  lines: number;
  encoding: string;
  lineEnding: "LF" | "CRLF";
  readOnly: boolean;
}

interface SearchHit {
  line: number;
  preview: string;
}

type TextRequest =
  | { id: number; op: "open"; file: Blob }
  | { id: number; op: "lines"; from: number; count: number }
  | { id: number; op: "search"; query: string; maxHits: number }
  | { id: number; op: "close" }
  | { id: number; op: "abort"; target: number };

type TextProgress = { type: "progress"; id: number; done: number; total: number; label: string };
type TextResult = { id: number; ok: boolean; result?: unknown; error?: string; cancelled?: boolean };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<TextRequest>) => void) | null;
  postMessage: (message: TextResult | TextProgress) => void;
};

let session: LargeSession | null = null;
// Jobs the main thread asked to stop. A cancel stops the work between chunks, so the
// line index survives a cancelled search; the main thread terminates only as a last resort.
const cancelled = new Set<number>();

class Cancelled extends Error {}

function checkCancelled(id: number) {
  if (cancelled.has(id)) throw new Cancelled("Cancelled.");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readChunk(file: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** True when `bytes` is valid UTF-8, ignoring a multibyte code point cut at the end. */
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

/** The encoding rules from `crates/core-text/src/encoding.rs`, read from the first 64 KB. */
function detectEncoding(head: Uint8Array): TextEncoding {
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
    return { kind: "utf8", label: "UTF-8 with BOM", decoderLabel: "utf-8", bom: 3 };
  }
  if (head[0] === 0xff && head[1] === 0xfe) {
    return { kind: "utf16le", label: "UTF-16 LE", decoderLabel: "utf-16le", bom: 2 };
  }
  if (head[0] === 0xfe && head[1] === 0xff) {
    return { kind: "utf16be", label: "UTF-16 BE", decoderLabel: "utf-16be", bom: 2 };
  }
  if (looksLikeUtf8(head)) {
    return { kind: "utf8", label: "UTF-8", decoderLabel: "utf-8", bom: 0 };
  }
  // chardetng is not available in the worker; Windows-1252 decodes every byte, which is
  // what the shared core falls back to for Western legacy files.
  return { kind: "legacy", label: "Legacy encoding", decoderLabel: "windows-1252", bom: 0 };
}

function usesCrlf(head: Uint8Array, encoding: TextEncoding): boolean {
  let crlf = 0;
  let lf = 0;
  if (encoding.kind === "utf16le" || encoding.kind === "utf16be") {
    const little = encoding.kind === "utf16le";
    for (let index = encoding.bom; index + 1 < head.length; index += 2) {
      const unit = little ? head[index] | (head[index + 1] << 8) : (head[index] << 8) | head[index + 1];
      if (unit !== 0x0a) continue;
      lf += 1;
      const previous = little
        ? head[index - 2] | (head[index - 1] << 8)
        : (head[index - 2] << 8) | head[index - 1];
      if (index >= encoding.bom + 2 && previous === 0x0d) crlf += 1;
    }
  } else {
    for (let index = encoding.bom; index < head.length; index += 1) {
      if (head[index] !== 0x0a) continue;
      lf += 1;
      if (index > 0 && head[index - 1] === 0x0d) crlf += 1;
    }
  }
  return crlf > 0 && crlf * 2 >= lf;
}

let lastReport = 0;

function reportProgress(id: number, done: number, total: number, label: string, force = false) {
  const now = Date.now();
  if (!force && done < total && now - lastReport < 150) return;
  lastReport = now;
  scope.postMessage({ type: "progress", id, done, total, label });
}

/**
 * The sparse line index: offsets[0] is the first line, then the byte offset of every
 * 1024th line, exactly as `LineIndex` counts them. A file that ends without a newline
 * still counts its last line; a file that is only a BOM has no lines.
 */
async function buildIndex(
  file: Blob,
  size: number,
  encoding: TextEncoding,
  id: number,
): Promise<{ offsets: number[]; lineCount: number }> {
  const offsets = [encoding.bom];
  let lineCount = 0;
  let seenNewline = false;
  let position = encoding.bom;

  if (encoding.kind === "utf16le" || encoding.kind === "utf16be") {
    const little = encoding.kind === "utf16le";
    let pending: number | null = null;
    while (position < size) {
      checkCancelled(id);
      const end = Math.min(position + CHUNK, size);
      const chunk = await readChunk(file, position, end);
      const base = position;
      let index = 0;
      if (pending !== null && chunk.length > 0) {
        const unit = little ? pending | (chunk[0] << 8) : (pending << 8) | chunk[0];
        if (unit === 0x0a) {
          lineCount += 1;
          if (lineCount % STRIDE === 0) offsets.push(base + 1);
          seenNewline = true;
        } else {
          seenNewline = false;
        }
        pending = null;
        index = 1;
      }
      for (; index + 1 < chunk.length; index += 2) {
        const unit = little ? chunk[index] | (chunk[index + 1] << 8) : (chunk[index] << 8) | chunk[index + 1];
        if (unit === 0x0a) {
          lineCount += 1;
          if (lineCount % STRIDE === 0) offsets.push(base + index + 2);
          seenNewline = true;
        } else {
          seenNewline = false;
        }
      }
      if (index < chunk.length) pending = chunk[index];
      position = end;
      reportProgress(id, position - encoding.bom, Math.max(1, size - encoding.bom), `Indexing… ${formatCount(lineCount)} lines`);
    }
  } else {
    while (position < size) {
      checkCancelled(id);
      const end = Math.min(position + CHUNK, size);
      const chunk = await readChunk(file, position, end);
      const base = position;
      for (let index = 0; index < chunk.length; index += 1) {
        if (chunk[index] === 0x0a) {
          lineCount += 1;
          if (lineCount % STRIDE === 0) offsets.push(base + index + 1);
          seenNewline = true;
        } else {
          seenNewline = false;
        }
      }
      position = end;
      reportProgress(id, position - encoding.bom, Math.max(1, size - encoding.bom), `Indexing… ${formatCount(lineCount)} lines`);
    }
  }

  if (size <= encoding.bom) lineCount = 0;
  else if (!seenNewline) lineCount += 1;
  return { offsets, lineCount };
}

async function open(file: Blob, id: number): Promise<LargeTextInfo> {
  const size = file.size;
  const head = await readChunk(file, 0, Math.min(size, HEAD));
  const encoding = detectEncoding(head);
  const lineEnding = usesCrlf(head, encoding) ? "CRLF" : "LF";
  const limit = readOnlyAbove("text") ?? 64 * 1024 * 1024;
  const { offsets, lineCount } = await buildIndex(file, size, encoding, id);
  session = {
    file,
    size,
    encoding,
    lineEnding,
    readOnly: size > limit,
    offsets,
    lineCount,
  };
  reportProgress(id, size, size, `Indexed ${formatCount(lineCount)} lines`, true);
  return {
    bytes: size,
    lines: lineCount,
    encoding: encoding.label,
    lineEnding,
    readOnly: size > limit,
  };
}

function decode(bytes: Uint8Array, encoding: TextEncoding): string {
  return new TextDecoder(encoding.decoderLabel).decode(bytes);
}

/** The byte offset of `line` in the index, or null when the line is past the file. */
function offsetOf(line: number): number | null {
  if (!session || line < 0 || line >= session.lineCount) return null;
  const block = Math.floor(line / STRIDE);
  return session.offsets[block] ?? null;
}

async function lines(from: number, count: number): Promise<string[]> {
  if (!session || count <= 0) return [];
  const start = Math.max(0, Math.floor(from));
  if (start >= session.lineCount) return [];
  const firstBlock = Math.floor(start / STRIDE);
  const nearest = session.offsets[firstBlock];
  if (nearest === undefined) return [];
  const skip = start % STRIDE;
  const lastLine = Math.min(start + count, session.lineCount) - 1;
  const endBlock = Math.floor(lastLine / STRIDE) + 1;
  const end = session.offsets[endBlock] ?? session.size;
  if (end <= nearest) return [];
  const text = decode(await readChunk(session.file, nearest, end), session.encoding);
  const parts = text.split("\n");
  // A slice that ends at a line start (or at EOF after a newline) has no final line.
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts
    .slice(skip, skip + count)
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

function previewOf(line: string): string {
  return line.length > PREVIEW ? `${line.slice(0, PREVIEW)}…` : line;
}

/** Every line that contains `query`, case-insensitively, streaming the file in order. */
async function search(query: string, maxHits: number, id: number): Promise<SearchHit[]> {
  if (!session || !query) return [];
  const needle = query.toLowerCase();
  const limit = Math.max(1, Math.floor(maxHits) || 5000);
  const hits: SearchHit[] = [];
  const decoder = new TextDecoder(session.encoding.decoderLabel);
  let carry = "";
  let line = 0;
  let position = session.encoding.bom;
  const total = Math.max(1, session.size - session.encoding.bom);

  while (position < session.size) {
    checkCancelled(id);
    const end = Math.min(position + CHUNK, session.size);
    const chunk = await readChunk(session.file, position, end);
    const text = carry + decoder.decode(chunk, { stream: true });
    const parts = text.split("\n");
    carry = parts.pop() ?? "";
    for (const raw of parts) {
      const value = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (value.toLowerCase().includes(needle)) {
        hits.push({ line, preview: previewOf(value) });
        if (hits.length >= limit) {
          reportProgress(id, end - session.encoding.bom, total, `Found ${formatCount(hits.length)} matches`, true);
          return hits;
        }
      }
      line += 1;
    }
    position = end;
    reportProgress(id, position - session.encoding.bom, total, `Searching… ${formatCount(line)} lines`);
  }

  const tail = carry + decoder.decode();
  if (tail.length > 0) {
    const value = tail.endsWith("\r") ? tail.slice(0, -1) : tail;
    if (value.toLowerCase().includes(needle)) hits.push({ line, preview: previewOf(value) });
  }
  reportProgress(id, total, total, `Found ${formatCount(hits.length)} matches`, true);
  return hits;
}

async function run(request: TextRequest): Promise<unknown> {
  switch (request.op) {
    case "open":
      return open(request.file, request.id);
    case "lines":
      return lines(request.from, request.count);
    case "search":
      return search(request.query, request.maxHits, request.id);
    case "close":
      session = null;
      return true;
    case "abort":
      cancelled.add(request.target);
      return true;
    default:
      throw new Error("That text operation is not supported.");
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
