export type BatchKind = "images" | "media" | "data";

export type BatchEntry = {
  path: string;
  name: string;
  bytes: number;
  kind: "image" | "media" | "data";
};

export type BatchFileInfo = {
  path: string;
  name: string;
  bytes: number;
  kind: "image" | "media" | "data";
};

export type BatchScan = {
  files: BatchFileInfo[];
  skipped: number;
  truncated: boolean;
};

export type ImageBatchResult = {
  source: string;
  path: string | null;
  error: string | null;
  bytes: number;
  width: number;
  height: number;
};

export type ImageBatchOutcome = {
  items: ImageBatchResult[];
  canceled: boolean;
};

export type BatchOutcomeItem = {
  source: string;
  destination: string | null;
  bytes: number;
  width: number;
  height: number;
  duration: number;
  error: string | null;
};

export const IMAGE_EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "avif",
  "bmp",
  "tif",
  "tiff",
  "svg",
  "ico",
  "heic",
  "heif",
] as const;

export const MEDIA_EXTENSIONS = [
  "mp4",
  "mov",
  "webm",
  "avi",
  "mkv",
  "m4v",
  "wmv",
  "flv",
  "mpeg",
  "mpg",
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "aac",
  "opus",
  "aiff",
  "wma",
] as const;

/** Text and spreadsheets, as the Mac app reads them (src-tauri/src/files.rs). */
export const DATA_EXTENSIONS = [
  "txt", "md", "markdown", "log", "json", "xml", "yaml", "yml", "html", "htm", "css", "js",
  "mjs", "ts", "tsx", "jsx", "py", "rs", "go", "java", "c", "h", "cpp", "hpp", "swift", "kt",
  "sql", "toml", "ini", "cfg", "conf", "sh", "zsh", "bash", "env", "csv", "tsv", "xlsx", "xls", "ods",
] as const;

const IMAGE_SET = new Set<string>(IMAGE_EXTENSIONS);
const MEDIA_SET = new Set<string>(MEDIA_EXTENSIONS);

export function batchKindForPath(path: string): "image" | "media" | null {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return null;
  const extension = path.slice(dot + 1).toLowerCase();
  if (IMAGE_SET.has(extension)) return "image";
  if (MEDIA_SET.has(extension)) return "media";
  return null;
}

export function nameForPath(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function batchEntryFromInfo(info: BatchFileInfo): BatchEntry {
  return {
    path: info.path,
    name: info.name,
    bytes: info.bytes,
    kind: info.kind,
  };
}

export function kindLabel(kind: BatchKind): string {
  return kind === "images" ? "images" : kind === "data" ? "text and spreadsheets" : "media";
}
