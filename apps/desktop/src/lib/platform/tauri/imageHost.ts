import { convertFileSrc } from "@tauri-apps/api/core";
import { formatBytes } from "../../format";
import { openMenu } from "../../menu";
import { copyName } from "../../vocabulary";
import type { ImageHost, ImageSnapshot } from "../../workspaces/contracts";
import { canStripMetadata, describeRemovedMetadata, STRIP_UNSUPPORTED } from "../../workspaces/image/metadata";
import { besideSource, describeWrite } from "./paths";
import { invokeSave, revertOnDisk, saveError, writtenActions, type HostContext } from "./hostSupport";

function imageExt(format: string): string {
  const value = format.toLowerCase();
  if (value === "jpeg") return "jpg";
  if (value === "tiff") return "tiff";
  return value || "png";
}

function imageSnapshot(result: {
  path: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
}): ImageSnapshot {
  return {
    ref: convertFileSrc(result.path),
    saveRef: result.path,
    width: result.width,
    height: result.height,
    format: result.format,
    ext: imageExt(result.format),
    bytes: result.bytes,
  };
}

export function createImageHost(context: HostContext): ImageHost {
  const host: ImageHost = {
    async open() {
      if (context.ext === "psd") {
        throw new Error(
          "PSD files are recognised, but preview and editing are not supported yet. The original is unchanged.",
        );
      }
      const { invoke } = await import("@tauri-apps/api/core");
      const info = await invoke<{
        path: string;
        format: string;
        width: number;
        height: number;
        bytes: number;
      }>("inspect_image", { path: context.doc.path });
      const workingExt = imageExt(info.format);
      return {
        ref: convertFileSrc(info.path),
        saveRef: info.path,
        originalRef: context.doc.path,
        width: info.width,
        height: info.height,
        format: info.format,
        ext: workingExt,
        bytes: info.bytes,
        note:
          info.format === "SVG"
            ? "SVG is rasterized for preview and editing. The original vector file is untouched."
            : info.format === "HEIC"
              ? "HEIC is decoded locally for preview and editing. The original is untouched."
              : undefined,
      };
    },
    async edit(base, edit) {
      context.onUnsaved("image", true);
      const { invoke } = await import("@tauri-apps/api/core");
      let result: {
        path: string;
        format: string;
        width: number;
        height: number;
        bytes: number;
      };
      if (edit.kind === "resize") {
        result = await invoke("resize_image", {
          source: base.saveRef,
          destination: null,
          width: edit.mode === "pixels" ? edit.width : null,
          height: edit.mode === "pixels" ? edit.height : null,
          percent: edit.mode === "percent" ? edit.percent : null,
          preserveAspect: edit.lock,
          format: null,
          quality: null,
        });
      } else if (edit.kind === "crop") {
        result = await invoke("crop_image", {
          source: base.saveRef,
          destination: null,
          x: edit.x,
          y: edit.y,
          width: edit.width,
          height: edit.height,
          format: null,
          quality: null,
        });
      } else if (edit.kind === "rotate") {
        result = await invoke("rotate_image", {
          source: base.saveRef,
          destination: null,
          quarterTurns: edit.turns,
          flipHorizontal: edit.flipX ?? false,
          flipVertical: edit.flipY ?? false,
          format: null,
          quality: null,
        });
      } else if (edit.kind === "compress") {
        result = await invoke("compress_image", { source: base.saveRef, quality: edit.quality });
      } else {
        result = await invoke("encode_image", {
          source: base.saveRef,
          destination: null,
          format: edit.format,
          quality: edit.quality,
        });
      }
      return imageSnapshot(result);
    },
    async estimate(base, edit) {
      const { invoke } = await import("@tauri-apps/api/core");
      if (edit.kind === "compress") {
        return (await invoke<{ bytes: number }>("compress_image", { source: base.saveRef, quality: edit.quality })).bytes;
      }
      if (edit.kind === "encode") {
        return (
          await invoke<{ bytes: number }>("encode_image", {
            source: base.saveRef,
            destination: null,
            format: edit.format,
            quality: edit.quality,
          })
        ).bytes;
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
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ path: string; bytes: number }>("encode_image", {
        source: base.saveRef,
        destination,
        format: edit.format,
        quality: edit.quality,
      });
      context.onNotify(`Exported ${describeWrite(result.path)} (${formatBytes(result.bytes)}).`, writtenActions(context, result.path));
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
      return {
        ref: convertFileSrc(result.path),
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
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(context.doc.path, suggestedName),
      });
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
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
    notify(message) {
      context.onNotify(message);
    },
  };
  return host;
}
