import { get } from "svelte/store";
import type { Doc, DeskWin } from "../../desk/types";
import { readDocBytes } from "../../desk/storage";
import { activeId, addGeneratedDoc, deskMetrics, openDoc, updateDocMeta, updateWindowView } from "../../desk/state";
import { downloadOriginal, selectFiles } from "../../desk/files";
import { showToast } from "../../desk/ui";
import { openMenu } from "../../desk/menu";
import type { PdfHost, PdfSource, WorkspaceMenuItem } from "../../workspaces/contracts";

function kindFor(name: string): { kind: "pdf" | "text" | "image"; ext: string } {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (ext === "txt") return { kind: "text", ext };
  if (ext === "png" || ext === "jpg" || ext === "jpeg") return { kind: "image", ext };
  return { kind: "pdf", ext: ext || "pdf" };
}

async function addAndOpen(name: string, bytes: Uint8Array): Promise<string> {
  const { kind, ext } = kindFor(name);
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: kind === "text" ? "text/plain" : kind === "image" ? "image/png" : "application/pdf" });
  const next = await addGeneratedDoc(name, blob, kind, ext);
  const { w, h } = get(deskMetrics);
  openDoc(next.id, w, h);
  return next.name;
}

function downloadBytes(bytes: Uint8Array, name: string, mime: string) {
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function createWebPdfHost(win: DeskWin, doc: Doc): PdfHost {
  return {
    async readBytes() {
      return readDocBytes(doc);
    },

    async saveCopy() {
      await downloadOriginal(doc);
    },

    async saveFile(name, bytes) {
      const saved = await addAndOpen(name, bytes);
      return saved;
    },

    async saveFiles(files: PdfSource[]) {
      let first = "";
      for (const file of files) {
        const saved = await addAndOpen(file.name, file.bytes);
        if (!first) first = saved;
      }
      return first;
    },

    async savePageImage(name, bytes) {
      downloadBytes(bytes, name, "image/png");
      return true;
    },

    async pickSources() {
      const files = await selectFiles(".pdf", true);
      return Promise.all(
        files.map(async (file) => ({
          name: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
        })),
      );
    },

    notify(message) {
      showToast(message);
    },

    showMenu(x: number, y: number, items: WorkspaceMenuItem[]) {
      openMenu(x, y, items);
    },

    isActive() {
      return get(activeId) === win.id;
    },

    limits: {
      maxBytes: 256 * 1024 * 1024,
      maxPages: 50,
      printPages: 50,
    },

    get initialPage() {
      return win.pdfPage ?? 1;
    },

    get initialZoom() {
      return win.pdfZoom ?? 1;
    },

    onView(page, zoom) {
      updateWindowView(win.id, { pdfPage: page, pdfZoom: zoom });
    },

    onPages(pages) {
      updateDocMeta(doc.id, { pages });
    },
  };
}
