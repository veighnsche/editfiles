import type { DocKind } from "./types";

export const IMAGE_EXTENSIONS = [
  "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp",
  "heic", "heif", "tif", "tiff", "ico", "psd",
];
export const TABLE_EXTENSIONS = ["csv", "tsv", "xlsx", "xls", "ods"];
export const TEXT_EXTENSIONS = [
  "txt", "md", "markdown", "json", "js", "mjs", "ts", "css", "html", "htm",
  "xml", "yaml", "yml", "sql", "py", "rs", "sh", "log",
];
export const PDF_EXTENSIONS = ["pdf"];
export const DOCUMENT_EXTENSIONS = ["docx", "pptx", "odt", "odp", "epub", "rtf", "doc", "ppt"];
export const ARCHIVE_EXTENSIONS = ["zip", "7z", "tar", "tgz", "gz", "rar"];
export const AUDIO_EXTENSIONS = ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma"];
export const VIDEO_EXTENSIONS = ["mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv", "mpeg", "mpg"];
export const MEDIA_EXTENSIONS = [...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS];
export const FONT_EXTENSIONS = ["ttf", "otf", "woff", "woff2"];

export const SUPPORTED_EXTENSIONS = [
  ...PDF_EXTENSIONS,
  ...DOCUMENT_EXTENSIONS,
  ...ARCHIVE_EXTENSIONS,
  ...MEDIA_EXTENSIONS,
  ...FONT_EXTENSIONS,
  ...IMAGE_EXTENSIONS,
  ...TABLE_EXTENSIONS,
  ...TEXT_EXTENSIONS,
];

export const ACCEPT_ATTRIBUTE = SUPPORTED_EXTENSIONS.map((ext) => `.${ext}`).join(",");

export function kindForExtension(ext: string): DocKind | null {
  if (PDF_EXTENSIONS.includes(ext)) return "pdf";
  if (DOCUMENT_EXTENSIONS.includes(ext)) return "document";
  if (ARCHIVE_EXTENSIONS.includes(ext)) return "archive";
  if (MEDIA_EXTENSIONS.includes(ext)) return "media";
  if (FONT_EXTENSIONS.includes(ext)) return "font";
  if (IMAGE_EXTENSIONS.includes(ext)) return "image";
  if (TABLE_EXTENSIONS.includes(ext)) return "table";
  if (TEXT_EXTENSIONS.includes(ext)) return "text";
  return null;
}
