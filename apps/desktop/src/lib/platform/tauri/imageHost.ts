import { convertFileSrc } from "@tauri-apps/api/core";
import { formatBytes } from "../../format";
import { openMenu } from "../../menu";
import { copyName } from "../../vocabulary";
import type { ImageHost, ImageSnapshot } from "../../workspaces/contracts";
import { debugDestination, runTauriJob } from "./jobs";
import { canStripMetadata, describeRemovedMetadata, STRIP_UNSUPPORTED } from "../../workspaces/image/metadata";
import { isReadOnly } from "../../workspaces/image/limits";
import { besideSource, describeWrite } from "./paths";
import { invokeSave, revertOnDisk, saveError, writtenActions, type HostContext } from "./hostSupport";

function imageExt(format: string): string {
  const value = format.toLowerCase();
  if (value === "jpeg") return "jpg";
  if (value === "tiff") return "tiff";
  return value || "png";
}

type ImageResult = {
  /** Where the window shows the result (a cached preview when it is large). */
  path: string;
  /** The file holding the full result. */
  source: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
  preview: boolean;
};

function imageSnapshot(result: ImageResult, note?: string): ImageSnapshot {
  return {
    ref: convertFileSrc(result.path),
    saveRef: result.source,
    width: result.width,
    height: result.height,
    format: result.format,
    ext: imageExt(result.format),
    bytes: result.bytes,
    note,
  };
}

export function createImageHost(context: HostContext): ImageHost {
  const host: ImageHost = {
    async open(options) {
      if (context.ext === "psd") {
        throw new Error(
          "PSD files are recognised, but preview and editing are not supported yet. The original is unchanged.",
        );
      }
      const info = await runTauriJob<{
        path: string;
        source: string;
        format: string;
        width: number;
        height: number;
        bytes: number;
        preview: boolean;
      }>("inspect_image", { path: context.doc.path }, options);
      const workingExt = imageExt(info.format);
      const note =
        info.format === "SVG"
          ? "SVG is rasterized for preview and editing. The original vector file is untouched."
          : info.format === "HEIC"
            ? "HEIC is decoded locally for preview and editing. The original is untouched."
            : undefined;
      return {
        ref: convertFileSrc(info.path),
        saveRef: info.source,
        originalRef: context.doc.path,
        width: info.width,
        height: info.height,
        format: info.format,
        ext: workingExt,
        bytes: info.bytes,
        note,
      };
    },
    async edit(base, edit, options) {
      context.onUnsaved("image", true);
      let result: ImageResult;
      if (edit.kind === "resize") {
        result = await runTauriJob<ImageResult>(
          "resize_image",
          {
            source: base.saveRef,
            destination: null,
            width: edit.mode === "pixels" ? edit.width : null,
            height: edit.mode === "pixels" ? edit.height : null,
            percent: edit.mode === "percent" ? edit.percent : null,
            preserveAspect: edit.lock,
            format: null,
            quality: null,
          },
          options,
        );
      } else if (edit.kind === "crop") {
        result = await runTauriJob<ImageResult>(
          "crop_image",
          {
            source: base.saveRef,
            destination: null,
            x: edit.x,
            y: edit.y,
            width: edit.width,
            height: edit.height,
            format: null,
            quality: null,
          },
          options,
        );
      } else if (edit.kind === "rotate") {
        result = await runTauriJob<ImageResult>(
          "rotate_image",
          {
            source: base.saveRef,
            destination: null,
            quarterTurns: edit.turns,
            flipHorizontal: edit.flipX ?? false,
            flipVertical: edit.flipY ?? false,
            format: null,
            quality: null,
          },
          options,
        );
      } else if (edit.kind === "compress") {
        result = await runTauriJob<ImageResult>(
          "compress_image",
          { source: base.saveRef, quality: edit.quality },
          options,
        );
      } else {
        result = await runTauriJob<ImageResult>(
          "encode_image",
          {
            source: base.saveRef,
            destination: null,
            format: edit.format,
            quality: edit.quality,
          },
          options,
        );
      }
      return imageSnapshot(result, isReadOnly(base) ? base.note : undefined);
    },
    async estimate(base, edit) {
      if (edit.kind === "compress") {
        const result = await runTauriJob<ImageResult>("compress_image", {
          source: base.saveRef,
          quality: edit.quality,
        });
        return result.bytes;
      }
      if (edit.kind === "encode") {
        const result = await runTauriJob<ImageResult>("encode_image", {
          source: base.saveRef,
          destination: null,
          format: edit.format,
          quality: edit.quality,
        });
        return result.bytes;
      }
      return base.bytes;
    },
    async exportCopy(base, edit, suggestedName) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(context.doc.path, suggestedName),
        filters: [{ name: edit.format.toUpperCase(), extensions: [edit.format] }],
      });
      if (typeof destination !== "string") return;
      const result = await runTauriJob<ImageResult>("encode_image", {
        source: base.saveRef,
        destination,
        format: edit.format,
        quality: edit.quality,
      });
      context.onNotify(`Exported ${describeWrite(result.source)} (${formatBytes(result.bytes)}).`, writtenActions(context, result.source));
    },
    async stripMetadata(base) {
      context.onUnsaved("image", true);
      if (!canStripMetadata(base.ext)) throw new Error(STRIP_UNSUPPORTED);
      const extension = base.ext === "jpeg" ? "jpg" : base.ext;
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{
        path: string;
        beforeBytes: number;
        afterBytes: number;
        removed: string[];
      }>("strip_image_metadata", { source: base.saveRef, destination: null });
      // The pixels did not change, so the open preview still shows the right picture.
      return {
        ref: base.ref,
        saveRef: result.path,
        width: base.width,
        height: base.height,
        format: base.format,
        ext: extension,
        bytes: result.afterBytes,
        note: describeRemovedMetadata(result.removed),
      };
    },
    async saveCopy(base, suggestedName) {
      const automated = await debugDestination();
      const destination = automated ?? await (async () => {
        const { save } = await import("@tauri-apps/plugin-dialog");
        return save({ defaultPath: besideSource(context.doc.path, suggestedName) });
      })();
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("copy_file", {
        source: base.originalRef ?? base.saveRef,
        destination,
      });
      context.onUnsaved("image", false);
      context.onNotify(`Saved ${describeWrite(destination)} (${formatBytes(bytes)}).`, writtenActions(context, destination));
    },
    async save(base) {
      const same = (a: string) => (a === "jpeg" ? "jpg" : a === "tif" ? "tiff" : a);
      if (same(base.ext) !== same(context.ext)) {
        // The working image is in another format (a conversion, HEIC or SVG): keep the
        // original and write the result as a new file.
        await host.saveCopy(base, copyName(context.doc.name, base.ext));
        return false;
      }
      try {
        await invokeSave<number>("replace_with_working", { path: context.doc.path, source: base.saveRef });
      } catch (error) {
        saveError(error, "The image could not be saved.");
      }
      context.onUnsaved("image", false);
      context.onNotify(`Saved ${context.doc.name}.`);
      return true;
    },
    async revert() {
      await revertOnDisk(context);
      context.onUnsaved("image", false);
    },
    async copyImage(base) {
      try {
        const response = await fetch(base.ref);
        const blob = await response.blob();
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
        context.onNotify("Image copied.");
        return true;
      } catch {
        context.onNotify("The image could not be copied. Use Export… instead.");
        return false;
      }
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
    notify(message) {
      context.onNotify(message);
    },
  };
  return host;
}
