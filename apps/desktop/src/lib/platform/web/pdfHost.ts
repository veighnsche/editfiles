import { get } from "svelte/store";
import type { Doc, DeskWin } from "../../desk/types";
import { loadWorking, readDocBytes, removeWorking, saveWorking } from "../../desk/storage";
import { setEdited } from "../../desk/edited";
import { ACTIONS } from "../../vocabulary.ts";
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

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function fromBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function createWebPdfHost(win: DeskWin, doc: Doc): PdfHost {
  // The browser keeps page edits as a working copy; Save keeps the current version there.
  let saved: Uint8Array | null = null;
  async function keep(bytes: Uint8Array | null) {
    if (!bytes) {
      await removeWorking(doc.id);
      setEdited(doc.id, false);
      return;
    }
    await saveWorking({ docId: doc.id, kind: "pdf", data: toBase64(bytes), edited: true, updatedAt: Date.now() });
    setEdited(doc.id, true);
  }
  return {
    async loadWorking() {
      const working = await loadWorking(doc.id);
      if (working?.kind !== "pdf" || !working.data) return null;
      saved = fromBase64(working.data);
      return saved.slice();
    },

    async saveWorking(bytes) {
      // No unsaved edits: keep what Save last kept, or nothing when the file is as imported.
      await keep(bytes ?? saved);
    },

    async save(bytes) {
      saved = bytes.slice();
      await keep(saved);
      showToast("Saved in this browser.", [
        { label: ACTIONS.download, run: () => downloadBytes(bytes, doc.name, "application/pdf") },
      ]);
      return true;
    },

    async revert() {
      saved = null;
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
      return saved;
    },

    async saveFiles(files: PdfSource[]) {
      let first: Doc | null = null;
      for (const file of files) {
        const added = await addOnly(file.name, file.bytes);
        first ??= added;
      }
      if (!first) return "";
      const { w, h } = get(deskMetrics);
      openDoc(first.id, w, h);
      return first.name;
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
