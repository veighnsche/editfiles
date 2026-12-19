import type { Doc } from "../../desk/types";
import { readDocBlob } from "../../desk/storage";
import {
  compressPngSource,
  inspectImageHeader,
  previewImage,
  rasterizeImage,
  stripImageMetadataSource,
  transformImageSource,
} from "../../desk/imageCore";
import type { ImageInfo, ImageSource, PreviewResult, TransformSpec } from "../../desk/imageCoreWasm";
import { showToast } from "../../desk/ui";
import { canStripMetadata, describeRemovedMetadata, STRIP_UNSUPPORTED } from "../../workspaces/image/metadata";
import {
  isReadOnly,
  overCap,
  overCapMessage,
  PREVIEW_MAX_SIDE,
  readOnlyNote,
} from "../../workspaces/image/limits";
import { setEdited } from "../../desk/edited";
import { openMenu } from "../../desk/menu";
import { reportError, trackEvent, wrapHostErrors } from "../../desk/telemetry";
import type {
  ImageEdit,
  ImageHost,
  ImageSnapshot,
  WorkspaceMenuItem,
} from "../../workspaces/contracts";

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  tiff: "image/tiff",
  tif: "image/tiff",
  gif: "image/gif",
  ico: "image/x-icon",
  svg: "image/svg+xml",
};

const LABEL: Record<string, string> = {
  png: "PNG",
  jpg: "JPEG",
  jpeg: "JPEG",
  webp: "WebP",
  avif: "AVIF",
  bmp: "BMP",
  tiff: "TIFF",
  tif: "TIFF",
  gif: "GIF",
  ico: "ICO",
  svg: "SVG",
  heic: "HEIC",
  heif: "HEIC",
};

/** One working image: where the next edit reads it from, and its real size. */
type Working = {
  source: ImageSource;
  ext: string;
  width: number;
  height: number;
  bytes: number;
};

function mimeFor(ext: string): string {
  return MIME[ext] ?? "application/octet-stream";
}

function labelFor(ext: string): string {
  return LABEL[ext] ?? ext.toUpperCase();
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

async function blobUrl(blob: Blob): Promise<string> {
  return URL.createObjectURL(blob);
}

function canvasBlob(canvas: HTMLCanvasElement, mime: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("This browser could not save the image."))),
      mime,
    );
  });
}

/** Display a worker preview. A fallback ImageBitmap is drawn at preview size (≤ 4096 px). */
async function previewUrl(preview: PreviewResult): Promise<string> {
  if (preview.image instanceof Blob) return blobUrl(preview.image);
  const canvas = document.createElement("canvas");
  canvas.width = preview.width;
  canvas.height = preview.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not prepare the preview.");
  context.drawImage(preview.image, 0, 0);
  preview.image.close();
  return blobUrl(await canvasBlob(canvas, "image/png"));
}

async function bytesOf(source: ImageSource): Promise<Uint8Array> {
  if (source.bytes) return source.bytes;
  if (source.blob) return new Uint8Array(await source.blob.arrayBuffer());
  throw new Error("This working image is no longer available.");
}

async function sizeOf(source: ImageSource): Promise<number> {
  if (source.bytes) return source.bytes.length;
  if (source.blob) return source.blob.size;
  return 0;
}

export function createWebImageHost(doc: Doc): ImageHost {
  const working = new Map<string, Working>();
  const urls = new Set<string>();
  let sequence = 0;

  function keep(url: string): string {
    urls.add(url);
    return url;
  }

  async function register(
    source: ImageSource,
    ext: string,
    width: number,
    height: number,
    ref: string,
    options: { format?: string; note?: string } = {},
  ): Promise<ImageSnapshot> {
    const token = `image-${(sequence += 1)}`;
    working.set(token, {
      source,
      ext,
      width,
      height,
      bytes: await sizeOf(source),
    });
    return {
      ref: keep(ref),
      saveRef: token,
      width,
      height,
      format: options.format ?? labelFor(ext),
      ext,
      bytes: await sizeOf(source),
      note: options.note,
    };
  }

  /** A snapshot from edited bytes: a worker preview when the result is over 4096 px. */
  async function fromTransform(
    bytes: Uint8Array,
    ext: string,
    width: number,
    height: number,
    preview: PreviewResult | null,
    note?: string,
  ): Promise<ImageSnapshot> {
    const source: ImageSource = { bytes };
    let ref: string;
    if (preview) {
      ref = await previewUrl(preview);
    } else {
      ref = await blobUrl(new Blob([bytes.buffer as ArrayBuffer], { type: mimeFor(ext) }));
    }
    return register(source, ext, width, height, ref, { note });
  }

  function resizeTarget(
    base: ImageSnapshot,
    edit: Extract<ImageEdit, { kind: "resize" }>,
  ): { width: number; height: number } {
    if (edit.mode === "percent") {
      const factor = Math.max(1, Math.min(1000, edit.percent)) / 100;
      return {
        width: Math.max(1, Math.round(base.width * factor)),
        height: Math.max(1, Math.round(base.height * factor)),
      };
    }
    if (edit.lock && base.width && base.height) {
      const scale = Math.min(edit.width / base.width, edit.height / base.height);
      return {
        width: Math.max(1, Math.round(base.width * scale)),
        height: Math.max(1, Math.round(base.height * scale)),
      };
    }
    return { width: edit.width, height: edit.height };
  }

  function guardEdits(base: ImageSnapshot): void {
    if (isReadOnly(base) || overCap(base.width, base.height, "web")) {
      throw new Error(overCapMessage("web", base.width, base.height));
    }
  }

  async function transform(
    base: ImageSnapshot,
    spec: TransformSpec,
    outputExt: string,
    quality: number,
    note?: string,
  ): Promise<ImageSnapshot> {
    const entry = working.get(base.saveRef);
    if (!entry) throw new Error("This working image is no longer available.");
    const result = await transformImageSource(
      entry.source,
      entry.ext,
      spec,
      outputExt,
      quality,
      PREVIEW_MAX_SIDE,
    );
    return fromTransform(
      result.bytes,
      result.format,
      result.width,
      result.height,
      result.preview,
      note ?? base.note,
    );
  }

  async function compressBytes(base: ImageSnapshot, quality: number): Promise<Uint8Array> {
    const entry = working.get(base.saveRef);
    if (!entry) throw new Error("This working image is no longer available.");
    const ext = entry.ext === "jpeg" ? "jpg" : entry.ext;
    const q = Math.max(1, Math.min(100, Math.round(quality)));
    if (ext === "png") return compressPngSource(entry.source, ext, q);
    if (ext === "jpg" || ext === "webp" || ext === "avif") {
      const result = await transformImageSource(entry.source, entry.ext, { kind: "none" }, ext, q, PREVIEW_MAX_SIDE);
      return result.bytes;
    }
    throw new Error("Compress works on JPEG, PNG, WebP and AVIF. Export to one of those for a smaller file.");
  }

  return wrapHostErrors("image", {
    async open(options) {
      if (doc.ext === "psd") {
        throw new Error(
          "PSD files are recognised, but preview and editing are not supported yet. The original is unchanged.",
        );
      }
      const stored = await readDocBlob(doc);
      if (!stored) throw new Error("This file could not be read.");
      let blob = stored;
      let ext = doc.ext;
      let note = "";
      if (doc.ext === "heic" || doc.ext === "heif") {
        const { default: heic2any } = await import("heic2any");
        const converted = await heic2any({ blob, toType: "image/png" });
        blob = Array.isArray(converted) ? converted[0] : converted;
        ext = "png";
        note = "HEIC is decoded locally for preview and editing. The original is untouched.";
      }
      options?.signal?.throwIfAborted();

      // Check the header before any decode: a 300 MP PNG must not reach the page's memory.
      let info: ImageInfo | null = null;
      try {
        const header = new Uint8Array(await blob.slice(0, 1024 * 1024).arrayBuffer());
        options?.signal?.throwIfAborted();
        info = await inspectImageHeader(header, ext);
      } catch (error) {
        if (options?.signal?.aborted) throw error;
        info = null;
      }

      // An SVG has no pixels to inspect and is rasterized once, at preview size.
      if (ext === "svg") {
        const raster = await rasterizeImage(blob, PREVIEW_MAX_SIDE);
        const ref = await blobUrl(new Blob([raster.bytes.buffer as ArrayBuffer], { type: "image/png" }));
        return register(
          { bytes: raster.bytes },
          "png",
          raster.width,
          raster.height,
          ref,
          {
            format: "SVG",
            note: "SVG is rasterized for preview and editing. The original vector file is untouched.",
          },
        );
      }

      // TIFF and ICO are decoded once by the core so every later edit reads a PNG.
      if (ext === "tif" || ext === "tiff" || ext === "ico") {
        const result = await transformImageSource({ blob }, ext, { kind: "none" }, "png", 90, PREVIEW_MAX_SIDE);
        const ref = result.preview
          ? await previewUrl(result.preview)
          : await blobUrl(new Blob([result.bytes.buffer as ArrayBuffer], { type: "image/png" }));
        return register(
          { bytes: result.bytes },
          "png",
          result.width,
          result.height,
          ref,
          {
            format: labelFor(ext),
            note: `${labelFor(ext)} is decoded locally for preview and editing. The original is untouched.`,
          },
        );
      }

      // No core header: let the worker measure and preview, still without a page decode.
      if (!info) {
        const preview = await previewImage(blob, 0, 0, PREVIEW_MAX_SIDE);
        const ref = await previewUrl(preview);
        const readOnly = overCap(preview.width, preview.height, "web");
        return register({ blob }, ext, preview.width, preview.height, ref, {
          note: readOnly ? readOnlyNote("web", preview.width, preview.height) : note || undefined,
        });
      }

      options?.signal?.throwIfAborted();
      const readOnly = overCap(info.width, info.height, "web");
      const needsPreview = info.width > PREVIEW_MAX_SIDE || info.height > PREVIEW_MAX_SIDE;
      let ref: string;
      if (needsPreview) {
        try {
          const preview = await previewImage(blob, info.width, info.height, PREVIEW_MAX_SIDE);
          ref = await previewUrl(preview);
        } catch (error) {
          if (readOnly) throw new Error(readOnlyNote("web", info.width, info.height));
          throw error;
        }
      } else {
        ref = await blobUrl(blob);
      }
      return register({ blob }, ext, info.width, info.height, ref, {
        format: labelFor(doc.ext),
        note: readOnly ? readOnlyNote("web", info.width, info.height) : note || undefined,
      });
    },

    async edit(base, edit, options) {
      trackEvent("file_edit", `image:${edit.kind}`);
      guardEdits(base);
      options?.signal?.throwIfAborted();
      setEdited(doc.id, true);
      const entry = working.get(base.saveRef);
      if (!entry) throw new Error("This working image is no longer available.");
      const workingExt = entry.ext === "jpeg" ? "jpg" : entry.ext;
      if (edit.kind === "resize") {
        const target = resizeTarget(base, edit);
        if (target.width < 1 || target.height < 1) {
          throw new Error("Choose a size above zero.");
        }
        if (overCap(target.width, target.height, "web")) {
          throw new Error(overCapMessage("web", target.width, target.height));
        }
        return transform(
          base,
          { kind: "resize", width: target.width, height: target.height, preserve: false },
          workingExt,
          90,
        );
      }
      if (edit.kind === "crop") {
        if (
          edit.x < 0 ||
          edit.y < 0 ||
          edit.width < 1 ||
          edit.height < 1 ||
          edit.x + edit.width > base.width ||
          edit.y + edit.height > base.height
        ) {
          throw new Error("Choose a crop inside the image.");
        }
        if (overCap(edit.width, edit.height, "web")) {
          throw new Error(overCapMessage("web", edit.width, edit.height));
        }
        return transform(
          base,
          { kind: "crop", x: edit.x, y: edit.y, width: edit.width, height: edit.height },
          workingExt,
          90,
        );
      }
      if (edit.kind === "rotate") {
        return transform(
          base,
          {
            kind: "rotate",
            quarter_turns: edit.turns,
            flip_horizontal: edit.flipX ?? false,
            flip_vertical: edit.flipY ?? false,
          },
          workingExt,
          90,
        );
      }
      if (edit.kind === "compress") {
        options?.signal?.throwIfAborted();
        const bytes = await compressBytes(base, edit.quality);
        // The palette changes colours slightly; the open preview still shows the shape.
        return register(
          { bytes },
          workingExt,
          base.width,
          base.height,
          base.ref,
          { note: base.note },
        );
      }
      const ext = edit.format;
      return transform(
        base,
        { kind: "none" },
        ext,
        Math.max(1, Math.min(100, edit.quality)),
      );
    },

    async estimate(base, edit) {
      if (edit.kind === "compress") return (await compressBytes(base, edit.quality)).length;
      if (edit.kind === "encode") {
        const entry = working.get(base.saveRef);
        if (!entry) return base.bytes;
        const result = await transformImageSource(
          entry.source,
          entry.ext,
          { kind: "none" },
          edit.format,
          Math.max(1, Math.min(100, edit.quality)),
          PREVIEW_MAX_SIDE,
        );
        return result.bytes.length;
      }
      return base.bytes;
    },

    async stripMetadata(base) {
      setEdited(doc.id, true);
      const entry = working.get(base.saveRef);
      if (!entry) throw new Error("This working image is no longer available.");
      const ext = entry.ext === "jpeg" ? "jpg" : entry.ext;
      if (!canStripMetadata(ext)) throw new Error(STRIP_UNSUPPORTED);
      const { bytes, removed } = await stripImageMetadataSource(entry.source, entry.ext);
      trackEvent("file_edit", "image:strip_meta");
      // The pixels did not change: keep the open preview and change only the raw bytes.
      return register({ bytes }, entry.ext, base.width, base.height, base.ref, {
        format: base.format,
        note: describeRemovedMetadata(removed),
      });
    },

    async exportCopy(base, edit, suggestedName) {
      if (overCap(base.width, base.height, "web")) {
        throw new Error(overCapMessage("web", base.width, base.height));
      }
      const entry = working.get(base.saveRef);
      if (!entry) throw new Error("This working image is no longer available.");
      const result = await transformImageSource(
        entry.source,
        entry.ext,
        { kind: "none" },
        edit.format,
        Math.max(1, Math.min(100, edit.quality)),
        PREVIEW_MAX_SIDE,
      );
      const url = await blobUrl(new Blob([result.bytes.slice().buffer as ArrayBuffer], { type: mimeFor(edit.format) }));
      const link = document.createElement("a");
      link.href = url;
      link.download = suggestedName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      trackEvent("file_convert", `${entry.ext}-to-${edit.format}`);
      showToast(`Exported ${suggestedName}. This window keeps the image as it is.`);
    },

    async saveCopy(snapshotValue, suggestedName) {
      const entry = working.get(snapshotValue.saveRef);
      const bytes = entry ? await bytesOf(entry.source) : new Uint8Array(await (await fetch(snapshotValue.ref)).arrayBuffer());
      const url = await blobUrl(
        new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeFor(snapshotValue.ext) }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = suggestedName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      trackEvent("file_export", `image:${snapshotValue.ext}`);
      showToast("Saved a copy. The original stays untouched.");
    },

    async revert() {
      setEdited(doc.id, false);
    },

    async copyImage(base) {
      try {
        const entry = working.get(base.saveRef);
        const bytes = entry ? await bytesOf(entry.source) : new Uint8Array(await (await fetch(base.ref)).arrayBuffer());
        const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeFor(base.ext) });
        let png = blob;
        if (blob.type !== "image/png") {
          const bitmap = await createImageBitmap(blob);
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("Canvas unavailable");
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          png = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob((out) => (out ? resolve(out) : reject(new Error("PNG encode failed"))), "image/png"),
          );
        }
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        showToast("Image copied.");
        trackEvent("file_export", "image:clipboard");
        return true;
      } catch (error) {
        reportError(error, { subsystem: "image", operation: "copy_image", kind: doc.kind, ext: doc.ext });
        showToast("The image could not be copied. Use Export… instead.");
        return false;
      }
    },

    notify(message) {
      showToast(message);
    },

    showMenu(x, y, items: WorkspaceMenuItem[]) {
      openMenu(x, y, items);
    },

    dispose() {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
      working.clear();
    },
  }, { kind: doc.kind, ext: doc.ext });
}

export function imageSizeLabel(snapshot: ImageSnapshot): string {
  return `${snapshot.width} × ${snapshot.height} · ${formatBytes(snapshot.bytes)}`;
}
