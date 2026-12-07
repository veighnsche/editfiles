import type { Doc } from "../../desk/types";
import { readDocBytes } from "../../desk/storage";
import {
  CORE_OUTPUT_FORMATS,
  compressPng,
  stripImageMetadata,
  transformImage,
} from "../../desk/imageCore";
import type { TransformSpec } from "../../desk/imageCoreWasm";
import { showToast } from "../../desk/ui";
import { canStripMetadata, describeRemovedMetadata, STRIP_UNSUPPORTED } from "../../workspaces/image/metadata";
import { setEdited } from "../../desk/edited";
import { openMenu } from "../../desk/menu";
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

type Tracked = {
  bytes: Uint8Array;
  ext: string;
  /** Bytes cannot feed the core directly; rasterize the preview first. */
  rasterize: boolean;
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

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("This image could not be decoded."));
    image.src = url;
  });
}

function canvasBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  level: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob
          ? resolve(blob)
          : reject(new Error("This browser could not save the image.")),
      mime,
      mime === "image/png" ? undefined : level,
    );
  });
}

async function rasterize(url: string): Promise<Uint8Array> {
  const image = await loadImage(url);
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || 1;
  canvas.height = image.naturalHeight || 1;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser could not prepare the image.");
  context.drawImage(image, 0, 0);
  const blob = await canvasBlob(canvas, "image/png", 1);
  return new Uint8Array(await blob.arrayBuffer());
}

export function createWebImageHost(doc: Doc): ImageHost {
  const tracked = new Map<string, Tracked>();
  const urls = new Set<string>();

  function track(bytes: Uint8Array, ext: string, rasterizeValue = false): string {
    const url = URL.createObjectURL(
      new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeFor(ext) }),
    );
    urls.add(url);
    tracked.set(url, { bytes, ext, rasterize: rasterizeValue });
    return url;
  }

  async function snapshot(
    bytes: Uint8Array,
    ext: string,
    options: { rasterize?: boolean; format?: string; note?: string } = {},
  ): Promise<ImageSnapshot> {
    const needsRasterizing =
      options.rasterize === true || ext === "avif" || ext === "svg";
    const url = track(bytes, ext, needsRasterizing);
    const image = await loadImage(url);
    const width = image.naturalWidth || 1;
    const height = image.naturalHeight || 1;
    return {
      ref: url,
      saveRef: url,
      width,
      height,
      format: options.format ?? labelFor(ext),
      ext,
      bytes: bytes.length,
      note: options.note,
    };
  }

  async function sourceFor(base: ImageSnapshot): Promise<{ bytes: Uint8Array; ext: string }> {
    const entry = tracked.get(base.saveRef);
    if (!entry) throw new Error("This working image is no longer available.");
    if (entry.rasterize) {
      return { bytes: await rasterize(base.ref), ext: "png" };
    }
    return { bytes: entry.bytes, ext: entry.ext };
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

  async function canvasTransform(
    base: ImageSnapshot,
    spec: TransformSpec,
    ext: string,
    quality: number,
  ): Promise<Uint8Array> {
    const image = await loadImage(base.ref);
    const naturalWidth = image.naturalWidth;
    const naturalHeight = image.naturalHeight;
    let width = naturalWidth;
    let height = naturalHeight;
    if (spec.kind === "resize") {
      width = spec.width ?? naturalWidth;
      height = spec.height ?? naturalHeight;
    } else if (spec.kind === "crop") {
      width = spec.width ?? naturalWidth;
      height = spec.height ?? naturalHeight;
    } else if (spec.kind === "rotate") {
      const quarter = (spec.quarter_turns ?? 0) % 4;
      if (quarter === 1 || quarter === 3) {
        width = naturalHeight;
        height = naturalWidth;
      }
    }
    if (
      width < 1 ||
      height < 1 ||
      width > 12000 ||
      height > 12000 ||
      width * height > 40_000_000
    ) {
      throw new Error("Choose a size below 12,000 pixels per side and 40 megapixels.");
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not prepare the image.");
    const mime = mimeFor(ext);
    if (mime === "image/jpeg") {
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";

    if (spec.kind === "rotate") {
      const quarter = (spec.quarter_turns ?? 0) % 4;
      context.translate(width / 2, height / 2);
      context.rotate((quarter * Math.PI) / 2);
      if (spec.flip_horizontal) context.scale(-1, 1);
      if (spec.flip_vertical) context.scale(1, -1);
      context.drawImage(image, -naturalWidth / 2, -naturalHeight / 2);
    } else if (spec.kind === "crop") {
      context.drawImage(
        image,
        spec.x ?? 0,
        spec.y ?? 0,
        spec.width ?? naturalWidth,
        spec.height ?? naturalHeight,
        0,
        0,
        width,
        height,
      );
    } else {
      context.drawImage(image, 0, 0, width, height);
    }

    const blob = await canvasBlob(
      canvas,
      mime === "image/tiff" || mime === "image/x-icon" || mime === "image/bmp"
        ? "image/png"
        : mime,
      quality,
    );
    return new Uint8Array(await blob.arrayBuffer());
  }

  /** Compress: palette PNG, or the same lossy format at a lower quality. */
  async function compressBytes(base: ImageSnapshot, quality: number): Promise<Uint8Array> {
    const source = await sourceFor(base);
    const ext = source.ext === "jpeg" ? "jpg" : source.ext;
    const q = Math.max(1, Math.min(100, Math.round(quality)));
    if (ext === "png") return compressPng(source.bytes, ext, q);
    if (ext === "jpg" || ext === "webp" || ext === "avif") return transform(base, { kind: "none" }, ext, q);
    throw new Error("Compress works on JPEG, PNG, WebP and AVIF. Export to one of those for a smaller file.");
  }

  async function transform(
    base: ImageSnapshot,
    spec: TransformSpec,
    outputExt: string,
    quality: number,
  ): Promise<Uint8Array> {
    const source = await sourceFor(base);
    const coreExt = source.ext === "jpeg" ? "jpg" : source.ext;
    if (CORE_OUTPUT_FORMATS.has(outputExt)) {
      return transformImage(source.bytes, coreExt, spec, outputExt, quality);
    }
    return canvasTransform(base, spec, outputExt, quality / 100);
  }

  return {
    async open() {
      if (doc.ext === "psd") {
        throw new Error(
          "PSD files are recognised, but preview and editing are not supported yet. The original is unchanged.",
        );
      }
      const raw = await readDocBytes(doc);
      let working = raw;
      let workingExt = doc.ext;
      let rasterizeValue = false;
      let note = "";
      if (doc.ext === "heic" || doc.ext === "heif") {
        const { default: heic2any } = await import("heic2any");
        const blob = new Blob([raw.slice().buffer as ArrayBuffer], {
          type: "image/heic",
        });
        const converted = await heic2any({ blob, toType: "image/png" });
        const png = Array.isArray(converted) ? converted[0] : converted;
        working = new Uint8Array(await png.arrayBuffer());
        workingExt = "png";
        note = "HEIC is decoded locally for preview and editing. The original is untouched.";
      } else if (doc.ext === "tif" || doc.ext === "tiff" || doc.ext === "ico") {
        working = await transformImage(raw, doc.ext, { kind: "none" }, "png", 90);
        workingExt = "png";
        note = `${labelFor(doc.ext)} is decoded locally for preview and editing. The original is untouched.`;
      } else if (doc.ext === "svg" || doc.ext === "avif") {
        rasterizeValue = true;
        note =
          doc.ext === "svg"
            ? "SVG is rasterized for preview and editing. The original vector file is untouched."
            : "AVIF is decoded locally for preview and editing. The original is untouched.";
      }
      const image = await snapshot(working, workingExt, {
        rasterize: rasterizeValue,
        format: labelFor(doc.ext),
        note,
      });
      return image;
    },

    async edit(base, edit) {
      setEdited(doc.id, true);
      const source = await sourceFor(base);
      const workingExt = source.ext;
      if (edit.kind === "resize") {
        const target = resizeTarget(base, edit);
        if (
          target.width > 12000 ||
          target.height > 12000 ||
          target.width * target.height > 40_000_000
        ) {
          throw new Error("Choose a size below 12,000 pixels per side and 40 megapixels.");
        }
        const bytes = await transform(
          base,
          { kind: "resize", width: target.width, height: target.height, preserve: false },
          workingExt,
          90,
        );
        return snapshot(bytes, workingExt);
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
        if (
          edit.width > 12000 ||
          edit.height > 12000 ||
          edit.width * edit.height > 40_000_000
        ) {
          throw new Error("Choose a crop below 12,000 pixels per side and 40 megapixels.");
        }
        const bytes = await transform(
          base,
          { kind: "crop", x: edit.x, y: edit.y, width: edit.width, height: edit.height },
          workingExt,
          90,
        );
        return snapshot(bytes, workingExt);
      }
      if (edit.kind === "rotate") {
        const bytes = await transform(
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
        return snapshot(bytes, workingExt);
      }
      if (edit.kind === "compress") {
        return snapshot(await compressBytes(base, edit.quality), workingExt);
      }
      const ext = edit.format;
      const bytes = await transform(
        base,
        { kind: "none" },
        ext,
        Math.max(1, Math.min(100, edit.quality)),
      );
      return snapshot(bytes, ext);
    },

    async estimate(base, edit) {
      if (edit.kind === "compress") return (await compressBytes(base, edit.quality)).length;
      if (edit.kind === "encode") {
        return (await transform(base, { kind: "none" }, edit.format, Math.max(1, Math.min(100, edit.quality)))).length;
      }
      return base.bytes;
    },

    async stripMetadata(base) {
      setEdited(doc.id, true);
      const source = await sourceFor(base);
      if (!canStripMetadata(source.ext)) throw new Error(STRIP_UNSUPPORTED);
      const { bytes, removed } = await stripImageMetadata(source.bytes, source.ext);
      return { ...(await snapshot(bytes, source.ext)), note: describeRemovedMetadata(removed) };
    },

    async exportCopy(base, edit, suggestedName) {
      const bytes = await transform(base, { kind: "none" }, edit.format, Math.max(1, Math.min(100, edit.quality)));
      const url = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeFor(edit.format) }));
      const link = document.createElement("a");
      link.href = url;
      link.download = suggestedName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      showToast(`Exported ${suggestedName}. This window keeps the image as it is.`);
    },

    async saveCopy(snapshotValue, suggestedName) {
      const entry = tracked.get(snapshotValue.saveRef);
      const bytes =
        entry?.bytes ??
        new Uint8Array(await (await fetch(snapshotValue.ref)).arrayBuffer());
      const url = URL.createObjectURL(
        new Blob([bytes.slice().buffer as ArrayBuffer], {
          type: mimeFor(snapshotValue.ext),
        }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = suggestedName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      showToast("Saved a copy. The original stays untouched.");
    },

    async revert() {
      setEdited(doc.id, false);
    },

    async copyImage(base) {
      try {
        const entry = tracked.get(base.saveRef);
        const bytes =
          entry?.bytes ??
          new Uint8Array(await (await fetch(base.ref)).arrayBuffer());
        const blob = new Blob([bytes.slice().buffer as ArrayBuffer], {
          type: mimeFor(base.ext),
        });
        await navigator.clipboard.write([
          new ClipboardItem({ [blob.type || "image/png"]: blob }),
        ]);
        showToast("Image copied.");
        return true;
      } catch {
        showToast("The image could not be copied. Use Export… instead.");
        return false;
      }
    },

    notify(message) {
      showToast(message);
    },

    showMenu(x: number, y: number, items: WorkspaceMenuItem[]) {
      openMenu(x, y, items);
    },

    dispose() {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
      tracked.clear();
    },
  };
}

export function imageSizeLabel(snapshot: ImageSnapshot): string {
  return `${snapshot.width} × ${snapshot.height} · ${formatBytes(snapshot.bytes)}`;
}
