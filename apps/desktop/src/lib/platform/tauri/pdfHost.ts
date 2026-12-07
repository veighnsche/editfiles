import type { PdfHost, PdfPageOp, PdfSource } from "../../workspaces/contracts";
import type { JobOptions } from "../../workspaces/jobs";
import { debugDestination } from "./jobs";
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

/** A stable, short name for a document's scratch file. */
function stableId(path: string): string {
  let hash = 5381;
  for (let index = 0; index < path.length; index += 1) {
    hash = ((hash << 5) + hash) ^ path.charCodeAt(index);
  }
  return (hash >>> 0).toString(16);
}

interface PdfOpResult {
  pages: number;
  version: number;
  path: string;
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
  // The version the viewer shows. 0 (and this path) is the file on disk; every edit writes
  // the next version file and the viewer reloads it through the asset protocol.
  let currentVersionPath = path;
  let pendingFile: string | null = null;
  let pendingFolder: string | null = null;
  const written = (destination: string) => {
    pending = writtenFileActions(destination, { onError: (message) => options.notify(message) });
  };
  const notify = (message: string) => {
    const actions = pending ?? undefined;
    pending = null;
    options.notify(message, actions);
  };

  /**
   * Write raw bytes with `write_file`: the body is the file, the path travels in an ASCII
   * header. Nothing is base64-encoded (docs/LARGE_FILES_PLAN.md 3.2).
   */
  async function writeFile(destination: string, bytes: Uint8Array, source = path): Promise<void> {
    const { invoke } = await import("@tauri-apps/api/core");
    const headers: Record<string, string> = {
      "x-editfiles-destination": encodeURIComponent(destination),
    };
    if (source) headers["x-editfiles-source"] = encodeURIComponent(source);
    await invoke<number>("write_file", bytes, { headers });
  }

  /** The native save dialog, with a filter for the suggested name's extension. */
  async function chooseFile(suggestedName: string): Promise<string | null> {
    const automated = await debugDestination();
    if (automated) return automated;
    const { save } = await import("@tauri-apps/plugin-dialog");
    const extension = extensionOf(suggestedName);
    const destination = await save({
      defaultPath: besideSource(path, suggestedName),
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    return typeof destination === "string" ? destination : null;
  }

  /** The native folder dialog, for a flow that writes several files (Split Every Page). */
  async function chooseFolder(): Promise<string | null> {
    const automated = await debugDestination();
    if (automated) {
      const { dirname } = await import("@tauri-apps/api/path");
      return dirname(automated);
    }
    const { open } = await import("@tauri-apps/plugin-dialog");
    const directory = await open({ directory: true, defaultPath: folderOf(path) || undefined });
    return typeof directory === "string" ? directory : null;
  }

  function takePendingFile(): string | null {
    const destination = pendingFile;
    pendingFile = null;
    return destination;
  }

  function takePendingFolder(): string | null {
    const directory = pendingFolder;
    pendingFolder = null;
    return directory;
  }

  /** Where an `insert` source lives on disk, writing a picked copy only when it has no path. */
  async function sourcePath(source: PdfSource | string): Promise<string> {
    if (typeof source === "string") return source;
    const withPath = source as PdfSource & { path?: string };
    if (typeof withPath.path === "string") return withPath.path;
    const { appCacheDir, join } = await import("@tauri-apps/api/path");
    const random = crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const destination = await join(
      await appCacheDir(),
      "pdf-versions",
      "incoming",
      `insert-${random}.pdf`,
    );
    await writeFile(destination, source.bytes);
    return destination;
  }

  async function saveCurrent(options: JobOptions = {}): Promise<boolean> {
    if (options.signal?.aborted) throw new Error("Cancelled.");
    if (currentVersionPath === path) return true;
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      // Keeps the opened version aside, so Revert to Original still works.
      await invoke<number>("replace_with_working", { path, source: currentVersionPath });
    } catch (error) {
      throw new Error(typeof error === "string" ? error : "The PDF could not be saved.");
    }
    return true;
  }

  return {
    async readBytes() {
      const { invoke } = await import("@tauri-apps/api/core");
      // Fallback only: the viewer range-loads `openSource()`. This reads the version on
      // screen, so old flows such as Extract Pages work on the edits too.
      const data = await invoke<ArrayBuffer>("read_pdf_bytes", { path: currentVersionPath });
      return new Uint8Array(data);
    },

    async openSource() {
      const { convertFileSrc } = await import("@tauri-apps/api/core");
      return { url: convertFileSrc(currentVersionPath) };
    },

    async applyOp(op: PdfPageOp, jobOptions: JobOptions = {}) {
      const payload: Record<string, unknown> = { kind: op.kind };
      if (op.pages) payload.pages = op.pages;
      if (op.degrees !== undefined) payload.degrees = op.degrees;
      if (op.from !== undefined) payload.from = op.from;
      if (op.to !== undefined) payload.to = op.to;
      if (op.kind === "insert" && op.source !== undefined) {
        payload.source = await sourcePath(op.source);
      }
      const { runTauriJob } = await import("./jobs");
      const result = await runTauriJob<PdfOpResult>(
        "pdf_apply_op",
        { path, op: payload },
        jobOptions,
      );
      currentVersionPath = result.path;
      return { pages: result.pages };
    },

    saveCurrent,

    async printFile(title?: string, jobOptions: JobOptions = {}) {
      if (jobOptions.signal?.aborted) throw new Error("Cancelled.");
      const { runTauriJob } = await import("./jobs");
      await runTauriJob(
        "print_pdf_file",
        { path: currentVersionPath, title: title ?? name },
        jobOptions,
      );
    },

    async chooseDestination(suggestedName: string) {
      // A name without an extension means several files go into a folder (Split Every Page).
      if (!suggestedName.includes(".")) {
        pendingFolder = await chooseFolder();
        pendingFile = null;
        return pendingFolder;
      }
      pendingFile = await chooseFile(suggestedName);
      pendingFolder = null;
      return pendingFile;
    },

    async saveCopy() {
      const destination = takePendingFile() ?? (await chooseFile(name));
      if (!destination) return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("copy_file", { source: currentVersionPath, destination });
      written(destination);
      notify(`Saved a copy (${Math.round(bytes / 1024)} KB). The original is untouched.`);
    },

    async saveFile(suggestedName, bytes) {
      const destination = takePendingFile() ?? (await chooseFile(suggestedName));
      if (!destination) return "";
      await writeFile(destination, bytes);
      written(destination);
      return basename(destination);
    },

    async saveFiles(files: PdfSource[]) {
      const directory = takePendingFolder() ?? (await chooseFolder());
      if (!directory) return "";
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
      const destination = takePendingFile() ?? (await chooseFile(suggestedName));
      if (!destination) return false;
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
      // The native edit path takes the source's path; its bytes never cross IPC.
      return paths.map((source) => ({
        name: basename(source),
        bytes: new Uint8Array(0),
        path: source,
      })) as PdfSource[];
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
      try {
        if (currentVersionPath !== path) {
          // The viewer edited through applyOp: keep its current version file up to date.
          await writeFile(currentVersionPath, bytes);
          await saveCurrent();
        } else {
          // An older flow still hands over the edited bytes: stage them, then save in place.
          const { appCacheDir, join } = await import("@tauri-apps/api/path");
          const destination = await join(
            await appCacheDir(),
            "pdf-versions",
            "incoming",
            `${stableId(path)}-save.pdf`,
          );
          await writeFile(destination, bytes);
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke<number>("replace_with_working", { path, source: destination });
        }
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
      currentVersionPath = path;
      try {
        // The workspace drops its history after a host revert; the versions are only cache.
        await invoke("pdf_versions_clear", { path });
      } catch {
        // The original is restored; stale version files are pruned later.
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
