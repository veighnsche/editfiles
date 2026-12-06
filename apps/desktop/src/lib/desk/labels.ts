import type { DocKind, PageKind } from "./types";

const DOC_ICONS: Record<DocKind, string> = {
  pdf: "file-pdf",
  table: "file-csv",
  image: "file-image",
  text: "file-text",
};

const DOC_LABELS: Record<DocKind, string> = {
  pdf: "PDF",
  table: "Table",
  image: "Image",
  text: "Text",
};

export function docIcon(kind: DocKind | undefined): string {
  return kind ? DOC_ICONS[kind] : "file";
}

export function docKindLabel(kind: DocKind | undefined): string {
  return kind ? DOC_LABELS[kind] : "File";
}

export function pageIcon(page: PageKind | undefined): string {
  if (page === "download") return "download";
  if (page === "welcome") return "info";
  return "folder";
}
export { formatBytes } from "../format";
