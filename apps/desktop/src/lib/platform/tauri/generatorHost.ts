import { convertFileSrc } from "@tauri-apps/api/core";
import type { GeneratorHost, GeneratorMode } from "../../workspaces/generator/contracts";
import type { TemplateStorage } from "../../workspaces/generator/templates";
import type { ToastAction } from "../../workspaces/capabilities";
import { setUnsaved as markUnsaved } from "./closeGuard";
import { inDefaultFolder, writtenFileActions } from "./paths";

type PreviewResult = {
  path: string;
  bytes: number;
  pages: number;
  engine: string;
};

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "bin";
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

// The app's webview keeps localStorage between launches, in the app's own data folder.
const storage: TemplateStorage = {
  get: (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set: (key, value) => localStorage.setItem(key, value),
  remove: (key) => localStorage.removeItem(key),
};

export function createTauriGeneratorHost(notify: (message: string, actions?: ToastAction[]) => void): GeneratorHost {
  // The last file written, so the next notice can offer Open and Show in Finder.
  let written: string | null = null;
  return {
    surface: "native",
    storage,
    setUnsaved(unsaved) {
      markUnsaved("templates", unsaved);
    },
    async renderDocument(mode: GeneratorMode, data: string) {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<PreviewResult>("generate_preview", { kind: mode, data });
      const bytes = await invoke<ArrayBuffer>("read_pdf_bytes", { path: result.path });
      return { bytes: new Uint8Array(bytes), engine: result.engine };
    },

    async renderQrPreview(text, size) {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ path: string; bytes: number }>("preview_qr", {
        text,
        size,
      });
      return { url: convertFileSrc(result.path), bytes: result.bytes };
    },

    async saveQr(text, format, size, suggestedName) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: inDefaultFolder(suggestedName),
        filters: [
          format === "svg"
            ? { name: "SVG", extensions: ["svg"] }
            : { name: "PNG", extensions: ["png"] },
        ],
      });
      if (typeof destination !== "string") return "";
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke<{ bytes: number }>("generate_qr", {
        text,
        format,
        destination,
        size,
      });
      written = destination;
      return basename(destination);
    },

    async saveBytes(suggestedName, bytes) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const extension = extensionOf(suggestedName);
      const destination = await save({
        defaultPath: inDefaultFolder(suggestedName),
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (typeof destination !== "string") return "";
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke<number>("write_base64_file", {
        destination,
        data: toBase64(bytes),
      });
      written = destination;
      return basename(destination);
    },

    notify(message, actions) {
      const path = written;
      written = null;
      notify(message, actions?.length ? actions : path ? writtenFileActions(path, { onError: (text) => notify(text) }) : []);
    },
  };
}
