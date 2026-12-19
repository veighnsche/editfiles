import { get } from "svelte/store";
import { addGeneratedDoc, deskMetrics, openDoc } from "../../desk/state";
import { showToast } from "../../desk/ui";
import { generateTypstPdf } from "../../desk/typstCore";
import { qrPng, qrSvg } from "../../desk/qrCoreWasm";
import { trackEvent, wrapHostErrors } from "../../desk/telemetry";
import type { GeneratorHost } from "../../workspaces/generator/contracts";
import type { TemplateStorage } from "../../workspaces/generator/templates";

function download(name: string, bytes: Uint8Array, mime: string) {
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

// Drafts stay in this browser with the rest of the desk.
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

export function createWebGeneratorHost(): GeneratorHost {
  const urls = new Set<string>();
  // The last file added to Files, so the next notice can offer Download.
  let added: { name: string; bytes: Uint8Array; mime: string } | null = null;

  async function openGenerated(
    name: string,
    bytes: Uint8Array,
    mime: string,
    kind: "pdf" | "image",
    ext: string,
  ): Promise<string> {
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime });
    const next = await addGeneratedDoc(name, blob, kind, ext);
    added = { name: next.name, bytes, mime };
    const { w, h } = get(deskMetrics);
    openDoc(next.id, w, h);
    return next.name;
  }

  return wrapHostErrors("generator", {
    surface: "web",
    storage,
    async renderDocument(mode, data) {
      const bytes = await generateTypstPdf(JSON.parse(data));
      trackEvent("template_generate", mode);
      return { bytes };
    },

    async renderQrPreview(text, size) {
      const bytes = await qrPng(text, size);
      const url = URL.createObjectURL(
        new Blob([bytes.slice().buffer as ArrayBuffer], { type: "image/png" }),
      );
      urls.add(url);
      return { url, bytes: bytes.length };
    },

    async saveQr(text, format, size, suggestedName) {
      trackEvent("template_generate", `qr_${format}`);
      if (format === "svg") {
        const svg = await qrSvg(text, size);
        const bytes = new TextEncoder().encode(svg);
        return openGenerated(suggestedName, bytes, "image/svg+xml", "image", "svg");
      }
      const bytes = await qrPng(text, size);
      return openGenerated(suggestedName, bytes, "image/png", "image", "png");
    },

    async saveBytes(name, bytes) {
      const ext = (name.split(".").pop() ?? "").toLowerCase();
      if (ext === "pdf") {
        return openGenerated(name, bytes, "application/pdf", "pdf", "pdf");
      }
      if (["png", "jpg", "jpeg", "svg", "webp", "avif", "bmp", "gif"].includes(ext)) {
        return openGenerated(name, bytes, `image/${ext === "jpg" ? "jpeg" : ext}`, "image", ext);
      }
      download(name, bytes, "application/octet-stream");
      return name;
    },

    notify(message, actions) {
      const file = added;
      added = null;
      showToast(
        message,
        actions?.length ? actions : file ? [{ label: "Download", run: () => download(file.name, file.bytes, file.mime) }] : [],
      );
    },

    dispose() {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    },
  });
}
