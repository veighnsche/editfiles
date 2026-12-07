import type { PdfHost, PdfSource } from "../../workspaces/contracts";
import { openMenu } from "../../menu";
import type { ToastAction } from "../../workspaces/capabilities";
import { besideSource, folderOf, revealPath, writtenFileActions } from "./paths";
import { revealLabel } from "../../vocabulary";

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "pdf";
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export interface TauriPdfHostOptions {
  path: string;
  name: string;
  notify(message: string, actions?: ToastAction[]): void;
  initialPage?: number;
  initialZoom?: number;
  onView?(page: number, zoom: number): void;
  onPages?(pages: number): void;
  onHistory?(state: { edited: boolean; undo: string | null; redo: string | null }): void;
  /** The workspace's busy line, for the native footer (the workspace draws no footer there). */
  onStatus?(text: string): void;
}

export function createTauriPdfHost(options: TauriPdfHostOptions): PdfHost {
  const { path, name } = options;
  // Next steps for the file just written; attached to the workspace's own result message.
  let pending: ToastAction[] | null = null;
  const written = (destination: string) => {
    pending = writtenFileActions(destination, { onError: (message) => options.notify(message) });
  };
  const notify = (message: string) => {
    const actions = pending ?? undefined;
    pending = null;
    options.notify(message, actions);
  };

  async function writeFile(destination: string, bytes: Uint8Array): Promise<void> {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke<number>("write_base64_file", {
      destination,
      data: toBase64(bytes),
      source: path,
    });
  }

  return {
    async readBytes() {
      const { invoke } = await import("@tauri-apps/api/core");
      const data = await invoke<ArrayBuffer>("read_pdf_bytes", { path });
      return new Uint8Array(data);
    },

    async saveCopy() {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({ defaultPath: besideSource(path, name) });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("copy_file", { source: path, destination });
      written(destination);
      notify(`Saved a copy (${Math.round(bytes / 1024)} KB). The original is untouched.`);
    },

    async saveFile(suggestedName, bytes) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const extension = extensionOf(suggestedName);
      const destination = await save({
        defaultPath: besideSource(path, suggestedName),
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (typeof destination !== "string") return "";
      await writeFile(destination, bytes);
      written(destination);
      return basename(destination);
    },

    async saveFiles(files: PdfSource[]) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const directory = await open({ directory: true, defaultPath: folderOf(path) || undefined });
      if (typeof directory !== "string") return "";
      for (const file of files) {
        await writeFile(`${directory}/${file.name}`, file.bytes);
      }
      pending = [
        {
          label: revealLabel(document.documentElement.dataset.os ?? "macos"),
          run: () => void revealPath(directory, (message) => options.notify(message)),
        },
      ];
      return basename(directory);
    },

    async savePageImage(suggestedName, bytes) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(path, suggestedName),
        filters: [{ name: "PNG", extensions: ["png"] }],
      });
      if (typeof destination !== "string") return false;
      await writeFile(destination, bytes);
      written(destination);
      return true;
    },

    async pickSources() {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        multiple: true,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!selected) return [];
      const paths = Array.isArray(selected) ? selected : [selected];
      const { invoke } = await import("@tauri-apps/api/core");
      const sources: PdfSource[] = [];
      for (const source of paths) {
        const data = await invoke<ArrayBuffer>("read_pdf_bytes", { path: source });
        sources.push({ name: basename(source), bytes: new Uint8Array(data) });
      }
      return sources;
    },

    async print(images: string[]) {
      const existing = document.getElementById("shared-pdf-print");
      existing?.remove();
      let style = document.getElementById("shared-pdf-print-style") as HTMLStyleElement | null;
      if (!style) {
        style = document.createElement("style");
        style.id = "shared-pdf-print-style";
        document.head.appendChild(style);
      }
      style.textContent = `@media print {
        @page { margin: 0; }
        body > *:not(#shared-pdf-print) { display: none !important; }
        .app { display: none !important; }
        #shared-pdf-print { display: block !important; }
        #shared-pdf-print .pdf-print-page {
          margin: 0;
          padding: 0;
          break-after: page;
          page-break-after: always;
        }
        #shared-pdf-print .pdf-print-page:last-child {
          break-after: auto;
          page-break-after: auto;
        }
        #shared-pdf-print .pdf-print-page img {
          display: block;
          width: auto;
          height: auto;
          max-width: 100%;
          max-height: 96vh;
          margin: 0 auto;
        }
      }`;
      const container = document.createElement("div");
      container.id = "shared-pdf-print";
      container.className = "pdf-print-pages";
      for (const src of images) {
        const page = document.createElement("article");
        page.className = "pdf-print-page";
        const image = document.createElement("img");
        image.src = src;
        image.alt = "";
        page.appendChild(image);
        container.appendChild(page);
      }
      document.body.appendChild(container);
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("print_window");
      } finally {
        window.setTimeout(() => container.remove(), 60_000);
      }
    },

    async save(bytes) {
      const { invoke } = await import("@tauri-apps/api/core");
      try {
        await invoke<number>("save_pdf_in_place", { path, data: toBase64(bytes) });
      } catch (error) {
        throw new Error(typeof error === "string" ? error : "The PDF could not be saved.");
      }
      options.notify(`Saved ${name}.`);
      return true;
    },

    async revert() {
      const { invoke } = await import("@tauri-apps/api/core");
      try {
        await invoke<boolean>("revert_to_original", { path });
      } catch (error) {
        throw new Error(typeof error === "string" ? error : "The original could not be restored.");
      }
    },

    onHistory(state) {
      options.onHistory?.(state);
    },

    onStatus(text) {
      options.onStatus?.(text);
    },

    showMenu(x, y, items) {
      openMenu(x, y, items);
    },

    notify,

    get initialPage() {
      return options.initialPage ?? 1;
    },

    get initialZoom() {
      return options.initialZoom ?? 1;
    },

    onView(page, zoom) {
      options.onView?.(page, zoom);
    },

    onPages(pages) {
      options.onPages?.(pages);
    },
  };
}
