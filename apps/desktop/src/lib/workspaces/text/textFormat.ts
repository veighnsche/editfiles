// How a text file is stored and shown: its encoding and line endings (kept on save), and
// whether it is code or data (monospace, no wrapping, line numbers) or prose.

export type LineEnding = "LF" | "CRLF";
export interface TextDescription {
  encoding: string;
  lineEnding: LineEnding;
}

const CODE_EXTS = new Set([
  "json", "jsonc", "geojson", "js", "mjs", "cjs", "jsx", "ts", "tsx", "css", "scss", "less",
  "html", "htm", "xml", "svg", "yml", "yaml", "toml", "ini", "cfg", "conf", "env", "properties",
  "sh", "bash", "zsh", "fish", "ps1", "bat", "py", "rb", "go", "rs", "java", "kt", "c", "h",
  "cc", "cpp", "hpp", "cs", "swift", "m", "php", "sql", "lua", "pl", "r", "dart", "scala",
  "vue", "svelte", "graphql", "proto", "log", "diff", "patch", "makefile", "dockerfile",
  "gitignore", "srt", "vtt", "csv", "tsv",
]);

/** Code and data files read better in monospace, unwrapped, with line numbers. */
export function isCodeExt(ext: string): boolean {
  return CODE_EXTS.has(ext.toLowerCase());
}

function usesCrlf(bytes: Uint8Array): boolean {
  let crlf = 0;
  let lf = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0x0a) continue;
    lf++;
    if (i > 0 && bytes[i - 1] === 0x0d) crlf++;
  }
  return crlf > 0 && crlf * 2 >= lf;
}

/** The same rules the Mac app uses when it saves (BOM, UTF-16, UTF-8, else a legacy encoding). */
export function describeTextBytes(bytes: Uint8Array): TextDescription {
  const lineEnding: LineEnding = usesCrlf(bytes) ? "CRLF" : "LF";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { encoding: "UTF-8 with BOM", lineEnding };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: "UTF-16 LE", lineEnding };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: "UTF-16 BE", lineEnding };
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { encoding: "UTF-8", lineEnding };
  } catch {
    return { encoding: "Legacy encoding", lineEnding };
  }
}

/** Text from the editor always has LF line endings; put the file's own endings back. */
export function withLineEnding(text: string, ending: LineEnding | undefined): string {
  const lf = text.replace(/\r\n?/g, "\n");
  return ending === "CRLF" ? lf.replace(/\n/g, "\r\n") : lf;
}

/** A Find pattern, or the error that says why it isn't one. */
export function findPattern(query: string, matchCase: boolean): RegExp | Error | null {
  if (!query) return null;
  try {
    return new RegExp(query, matchCase ? "gu" : "giu");
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Every place `query` occurs in `text`, as [start, end) offsets. A RegExp finds its
 * matches; empty matches are skipped so the editor always has something to select.
 */
export function findAll(text: string, query: string | RegExp, matchCase: boolean, limit = 5000): Array<[number, number]> {
  if (!query) return [];
  const found: Array<[number, number]> = [];
  if (query instanceof RegExp) {
    const pattern = query.global ? query : new RegExp(query.source, query.flags + "g");
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      if (found.length >= limit) break;
      if (match[0].length === 0) continue;
      found.push([match.index, match.index + match[0].length]);
    }
    return found;
  }
  const haystack = matchCase ? text : text.toLowerCase();
  const needle = matchCase ? query : query.toLowerCase();
  let from = 0;
  while (found.length < limit) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) break;
    found.push([at, at + needle.length]);
    from = at + Math.max(1, needle.length);
  }
  return found;
}

/** Whether a UTF-16 code unit is white space, matching what JavaScript's `\s` covers. */
function isSpace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/**
 * Words (runs of non-space characters) and characters as people count them (not UTF-16 units).
 * It walks the string once without building arrays, so a 64 MB file does not allocate a
 * match list of every word on the way.
 */
export function countText(text: string): { words: number; characters: number } {
  let words = 0;
  let characters = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        characters += 1;
        if (!inWord) {
          words += 1;
          inWord = true;
        }
        i += 1;
        continue;
      }
    }
    characters += 1;
    if (isSpace(code)) inWord = false;
    else if (!inWord) {
      words += 1;
      inWord = true;
    }
  }
  return { words, characters };
}

/** What `openLarge` reports for a file too large to edit as one string (contracts.ts). */
export interface LargeTextInfo {
  bytes: number;
  lines: number;
  encoding: string;
  lineEnding: LineEnding;
  readOnly: boolean;
}

/** One line that `host.search` found in a large file; `line` is 0-based. */
export interface LargeTextMatch {
  line: number;
  preview: string;
}

/** Lines longer than this are cut in the read-only view (docs/LARGE_FILES_PLAN.md 3.5). */
export const LARGE_LINE_CHARS = 10_000;

/** A line for the read-only view, cut at `max` characters with a visible marker. */
export function clipLargeLine(line: string, max = LARGE_LINE_CHARS): { text: string; clipped: boolean } {
  if (line.length <= max) return { text: line, clipped: false };
  return { text: `${line.slice(0, max)} … (line cut)`, clipped: true };
}

/**
 * Guess a sensible file extension and name for text pasted from the clipboard so
 * JSON, XML, HTML and Markdown immediately open with highlighting and structured views.
 */
export function detectClipboardTextFormat(text: string): { ext: string; name: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ext: "txt", name: "Clipboard.txt" };
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      JSON.parse(trimmed);
      return { ext: "json", name: "Clipboard.json" };
    } catch {
      // Not valid JSON; continue checking other formats.
    }
  }
  if (/^<!doctype\s+html\b|^<html[\s>]/i.test(trimmed)) {
    return { ext: "html", name: "Clipboard.html" };
  }
  if (trimmed.startsWith("<?xml") || /^<([A-Za-z_][\w:.-]*)(?:\s[^>]*)?>[\s\S]*<\/\1>\s*$/.test(trimmed)) {
    return { ext: "xml", name: "Clipboard.xml" };
  }
  if (/^#{1,6}\s+\S/m.test(trimmed) && (/```|\[[^\]]+\]\([^)]+\)|^\s*[-*]\s+\S/m.test(trimmed))) {
    return { ext: "md", name: "Clipboard.md" };
  }
  return { ext: "txt", name: "Clipboard.txt" };
}

/** Shared localStorage keys for text viewer preferences across windows. */
export const TEXT_READ_ONLY_KEY = "ef-text-read-only";
export const MARKDOWN_PREVIEW_KEY = "ef-md-preview";

/**
 * Whether a JSON or XML document looks minified (dense single-line or very long lines)
 * so the viewer can offer or default to a non-destructive Formatted reading view.
 */
export function looksMinified(text: string, format: "json" | "xml"): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 160) return false;
  let newlines = 0;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) === 0x0a) newlines += 1;
  }
  const lines = newlines + 1;
  if (lines > 2 && trimmed.length / lines < 400) return false;
  if (format === "json") {
    return (trimmed.startsWith("{") || trimmed.startsWith("[")) && /[:,]/.test(trimmed);
  }
  return trimmed.startsWith("<") && trimmed.includes("><");
}

/**
 * Whether a sample of bytes looks like plain text (empty, UTF-8/UTF-16 BOM, or valid UTF-8
 * without NUL bytes and with at most a tiny share of unexpected control characters).
 * Used as a fallback so extensionless or unfamiliar plain-text files open cleanly.
 */
export function looksLikeTextBytes(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return true;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return true;
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    return true;
  }
  const limit = Math.min(bytes.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < limit; i++) {
    const b = bytes[i];
    if (b === 0x00) return false;
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0b && b !== 0x0c && b !== 0x0d && b !== 0x1b) {
      suspicious += 1;
    }
  }
  if (suspicious > Math.floor(limit * 0.02)) return false;
  // A sliced sample may end mid-sequence for a multi-byte UTF-8 character; trim up to 3 trailing bytes.
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const maxTrim = bytes.length > limit ? Math.min(3, limit) : 0;
  for (let trim = 0; trim <= maxTrim; trim++) {
    try {
      decoder.decode(bytes.subarray(0, limit - trim));
      return true;
    } catch {
      // Retry with one fewer trailing byte in case the 8 KB slice split a multi-byte char.
    }
  }
  return false;
}

/**
 * Whether a read error means "too large to edit": the agreed size or read-only message
 * (limits.ts). It is what makes the workspace try the read-only view.
 */
export function isTooLargeForEditing(message: string): boolean {
  return /opens text files up to|opens read-only|so it opens read-only/i.test(message);
}
