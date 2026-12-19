import { get } from "svelte/store";
import type { Doc, DeskWin } from "../../desk/types";
import { readDocBlob, readDocBytes, readWorkingBlob, removeWorking, saveWorkingBlob } from "../../desk/storage";
import { setEdited } from "../../desk/edited";
import { ACTIONS } from "../../vocabulary.ts";
import { activeId, addGeneratedDoc, deskMetrics, openDoc, updateDocMeta, updateWindowView } from "../../desk/state";
import { downloadOriginal, selectFiles } from "../../desk/files";
import { showToast } from "../../desk/ui";
import { openMenu } from "../../desk/menu";
import { trackEvent, wrapHostErrors } from "../../desk/telemetry";
import type { PdfHost, PdfSource, WorkspaceMenuItem } from "../../workspaces/contracts";

function kindFor(name: string): { kind: "pdf" | "text" | "image"; ext: string } {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (ext === "txt") return { kind: "text", ext };
  if (ext === "png" || ext === "jpg" || ext === "jpeg") return { kind: "image", ext };
  return { kind: "pdf", ext: ext || "pdf" };
}

async function addOnly(name: string, bytes: Uint8Array): Promise<Doc> {
  const { kind, ext } = kindFor(name);
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: kind === "text" ? "text/plain" : kind === "image" ? "image/png" : "application/pdf" });
  return addGeneratedDoc(name, blob, kind, ext);
}

async function addAndOpen(name: string, bytes: Uint8Array): Promise<string> {
  const next = await addOnly(name, bytes);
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
  // The browser keeps page edits as an OPFS blob; Save keeps the current version there.
  let current: Blob | null = null;
  async function keep(blob: Blob | null) {
    current = blob;
    if (!blob) {
      await removeWorking(doc.id);
      setEdited(doc.id, false);
      return;
    }
    await saveWorkingBlob(doc.id, blob);
    setEdited(doc.id, true);
  }
  return wrapHostErrors("pdf", {
    async openSource() {
      const blob = current ?? await readWorkingBlob(doc.id) ?? await readDocBlob(doc);
      if (!blob) throw new Error("This PDF could not be read.");
      current = blob;
      return { blob };
    },

    async loadWorking() {
      const blob = await readWorkingBlob(doc.id);
      if (!blob) return null;
      current = blob;
      return new Uint8Array(await blob.arrayBuffer());
    },

    async saveWorking(bytes) {
      // No unsaved edits: keep what Save last kept, or nothing when the file is as imported.
      if (bytes) await keep(new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }));
      else if (!current) await keep(null);
    },

    async save(bytes) {
      const blob = new Blob([bytes as unknown as BlobPart], { type: "application/pdf" });
      await keep(blob);
      trackEvent("file_edit", "pdf:save");
      showToast("Saved in this browser.", [
        { label: ACTIONS.download, run: () => downloadBytes(bytes, doc.name, "application/pdf") },
      ]);
      return true;
    },

    async revert() {
      current = null;
      await keep(null);
    },

    async readBytes() {
      return readDocBytes(doc);
    },

    async saveCopy() {
      await downloadOriginal(doc);
    },

    async saveFile(name, bytes) {
      const saved = await addAndOpen(name, bytes);
      const { ext } = kindFor(name);
      trackEvent("file_export", `pdf:${ext}`);
      return saved;
    },

    async saveFiles(files: PdfSource[]) {
      let first: Doc | null = null;
      for (const file of files) {
        const added = await addOnly(file.name, file.bytes);
        first ??= added;
      }
      if (!first) return "";
      trackEvent("file_export", "pdf:split", files.length);
      const { w, h } = get(deskMetrics);
      openDoc(first.id, w, h);
      return first.name;
    },

    async savePageImage(name, bytes) {
      downloadBytes(bytes, name, "image/png");
      trackEvent("file_convert", "pdf-to-png");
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
      maxBytes: 2 * 1024 * 1024 * 1024,
      maxEditBytes: 512 * 1024 * 1024,
      maxPages: 500,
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
  }, { kind: doc.kind, ext: doc.ext });
}
