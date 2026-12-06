import { get } from "svelte/store";
import { addGeneratedDoc, deskMetrics, openDoc } from "../../desk/state";
import { showToast } from "../../desk/ui";
import { generateTypstPdf } from "../../desk/typstCore";
import { qrPng, qrSvg } from "../../desk/qrCoreWasm";
import type { GeneratorHost } from "../../workspaces/generator/contracts";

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

export function createWebGeneratorHost(): GeneratorHost {
  const urls = new Set<string>();

  async function openGenerated(
    name: string,
    bytes: Uint8Array,
    mime: string,
    kind: "pdf" | "image",
    ext: string,
  ): Promise<string> {
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime });
    const next = await addGeneratedDoc(name, blob, kind, ext);
    const { w, h } = get(deskMetrics);
    openDoc(next.id, w, h);
    return next.name;
  }

  return {
    async renderDocument(_mode, data) {
      const bytes = await generateTypstPdf(JSON.parse(data));
      return { bytes, engine: "Typst (WASM)" };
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

    notify(message) {
      showToast(message);
    },

    dispose() {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}
