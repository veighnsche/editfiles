import type { DocKind, PageKind } from "./types";

const DOC_ICONS: Record<DocKind, string> = {
  pdf: "file-pdf",
  table: "file-csv",
  image: "file-image",
  text: "file-text",
  document: "file-doc",
  archive: "file-zip",
  media: "file-video",
  font: "file-font",
};

const DOC_LABELS: Record<DocKind, string> = {
  pdf: "PDF",
  table: "Table",
  image: "Image",
  text: "Text",
  document: "Document",
  archive: "Archive",
  media: "Media",
  font: "Font",
};

export function docIcon(kind: DocKind | undefined, ext?: string): string {
  if (kind === "table" && ext && ext !== "csv" && ext !== "tsv") return "file-xls";
  if (kind === "media" && ext && ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma"].includes(ext)) {
    return "file-audio";
  }
  return kind ? DOC_ICONS[kind] : "file";
}

export function docKindLabel(kind: DocKind | undefined): string {
  return kind ? DOC_LABELS[kind] : "File";
}

export function pageIcon(page: PageKind | undefined): string {
  if (page === "download") return "download";
  if (page === "welcome") return "info";
  if (page === "generator") return "layout";
  if (page === "batch") return "stack";
  return "folder";
}
export { formatBytes } from "../format";
