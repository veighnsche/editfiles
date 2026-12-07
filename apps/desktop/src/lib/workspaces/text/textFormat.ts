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

/** Every place `query` occurs in `text`, as [start, end) offsets. */
export function findAll(text: string, query: string, matchCase: boolean, limit = 5000): Array<[number, number]> {
  if (!query) return [];
  const haystack = matchCase ? text : text.toLowerCase();
  const needle = matchCase ? query : query.toLowerCase();
  const found: Array<[number, number]> = [];
  let from = 0;
  while (found.length < limit) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) break;
    found.push([at, at + needle.length]);
    from = at + Math.max(1, needle.length);
  }
  return found;
}
