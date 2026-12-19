import { get } from "svelte/store";
import { addGeneratedDoc, deskMetrics, docs, openDoc, openPage } from "../../desk/state";
import { readDocBlob, readDocBytes } from "../../desk/storage";
import { downloadOriginal } from "../../desk/files";
import { batchOutputName, tooLargeBatchMessage } from "../../workspaces/batch/naming";
import { openLimit, tooLargeAtOpen, type KindId } from "../../limits";
import { showToast } from "../../desk/ui";
import { reportError, trackEvent, wrapHostErrors } from "../../desk/telemetry";
import { IMAGE_EXTENSIONS, MEDIA_EXTENSIONS, TABLE_EXTENSIONS, TEXT_EXTENSIONS } from "../../desk/fileTypes";
import { batchText } from "../../desk/textCoreWasm";
import { batchTable } from "../../desk/tableCoreWasm";
import { dataEngine } from "../../workspaces/batch/dataBatch";
import { inspectImage, stripImageMetadata, transformImage } from "../../desk/imageCore";
import { canStripMetadata, STRIP_UNSUPPORTED } from "../../workspaces/image/metadata";
import {
  cancelMediaOperation,
  convertMedia,
  editMedia,
  mediaOutputExtension,
} from "../../desk/mediaCore";
import type {
  BatchDestination,
  BatchHost,
  BatchImageOperation,
  BatchItem,
  BatchKind,
  BatchOutcome,
  BatchSettings,
} from "../../workspaces/batch/contracts";

const AUDIO = new Set(["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma"]);
const SPREADSHEETS = new Set(["csv", "tsv", "xlsx", "xls", "ods"]);
const MEDIA_LIMIT = 2000;
const DATA_EXTENSIONS = [...TEXT_EXTENSIONS, ...TABLE_EXTENSIONS];

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** The limits.json kind whose open cap applies to a batch item. */
function limitKind(kind: "image" | "media" | "data", name: string): KindId {
  if (kind === "image") return "image";
  if (kind === "media") return AUDIO.has(extOf(name)) ? "audio" : "video";
  return SPREADSHEETS.has(extOf(name)) ? "spreadsheet" : "text";
}

function capFor(kind: "image" | "media" | "data", name: string): number | null {
  return openLimit(limitKind(kind, name), "web");
}

function mimeFor(ext: string): string {
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "avif") return "image/avif";
  if (ext === "bmp") return "image/bmp";
  if (ext === "tif" || ext === "tiff") return "image/tiff";
  if (ext === "gif") return "image/gif";
  if (ext === "ico") return "image/x-icon";
  if (ext === "mp4" || ext === "m4v") return "video/mp4";
  if (ext === "webm") return "video/webm";
  if (ext === "mov") return "video/quicktime";
  if (ext === "mkv") return "video/x-matroska";
  if (ext === "avi") return "video/x-msvideo";
  if (ext === "mp3") return "audio/mpeg";
  if (ext === "wav") return "audio/wav";
  if (ext === "m4a") return "audio/mp4";
  if (ext === "ogg" || ext === "opus") return "audio/ogg";
  return "application/octet-stream";
}

function pickInput(kind: BatchKind | null, folder = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.style.display = "none";
    if (folder) {
      (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    } else {
      const extensions =
        kind === "media"
          ? [...MEDIA_EXTENSIONS]
          : kind === "images"
            ? [...IMAGE_EXTENSIONS]
            : kind === "data"
              ? DATA_EXTENSIONS
              : [...IMAGE_EXTENSIONS, ...MEDIA_EXTENSIONS, ...DATA_EXTENSIONS];
      input.accept = extensions.map((extension) => `.${extension}`).join(",");
    }
    document.body.appendChild(input);
    const finish = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.onchange = () => finish([...(input.files ?? [])]);
    input.addEventListener("cancel", () => finish([]), { once: true });
    input.click();
  });
}

function kindOf(file: File): "image" | "media" | "data" | null {
  const ext = extOf(file.name);
  if ((IMAGE_EXTENSIONS as readonly string[]).includes(ext)) return "image";
  if ((MEDIA_EXTENSIONS as readonly string[]).includes(ext)) return "media";
  if (DATA_EXTENSIONS.includes(ext)) return "data";
  return null;
}

function imageTarget(
  width: number,
  height: number,
  settings: BatchSettings,
): { width: number; height: number } {
  const image = settings.images;
  if (image.resizeMode === "percent") {
    const factor = Math.max(1, Math.min(1000, image.percent || 1)) / 100;
    return {
      width: Math.max(1, Math.round(width * factor)),
      height: Math.max(1, Math.round(height * factor)),
    };
  }
  let targetWidth = Math.max(1, Math.round(image.width || width));
  let targetHeight = Math.max(1, Math.round(image.height || height));
  if (image.preserve) {
    const scale = Math.min(targetWidth / width, targetHeight / height);
    targetWidth = Math.max(1, Math.round(width * scale));
    targetHeight = Math.max(1, Math.round(height * scale));
  }
  if (!image.allowUpscale) {
    const scale = Math.min(1, targetWidth / width, targetHeight / height);
    targetWidth = Math.max(1, Math.round(width * scale));
    targetHeight = Math.max(1, Math.round(height * scale));
  }
  return { width: targetWidth, height: targetHeight };
}

export function createWebBatchHost(): BatchHost {
  const items = new Map<string, File>();

  function storedOutput(outcome: BatchOutcome) {
    if (!outcome.output?.startsWith("doc:")) return undefined;
    return get(docs).find((doc) => doc.id === outcome.output!.slice(4));
  }
  const destinations = new Map<string, FileSystemDirectoryHandle>();
  let sequence = 0;

  function addFiles(files: File[]): BatchItem[] {
    const added: BatchItem[] = [];
    for (const file of files) {
      const kind = kindOf(file);
      if (!kind) continue;
      const ref = `web-batch-${Date.now()}-${sequence++}`;
      items.set(ref, file);
      added.push({ ref, name: file.name, bytes: file.size, kind });
    }
    return added;
  }

  async function writeOutput(
    settings: BatchSettings,
    name: string,
    bytes: Uint8Array,
    mime: string,
    kind: "image" | "media" | "text" | "table",
    ext: string,
  ): Promise<{ name: string; output: string | null }> {
    const directory = destinations.get(settings.destinationRef);
    if (directory) {
      const handle = await directory.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime }));
      await writable.close();
      return { name, output: null };
    }
    const doc = await addGeneratedDoc(name, new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime }), kind, ext, "batch");
    return { name: doc.name, output: `doc:${doc.id}` };
  }

  async function prepareImage(file: File): Promise<{ bytes: Uint8Array; ext: string }> {
    const ext = extOf(file.name);
    if (["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif", "ico"].includes(ext)) {
      return { bytes: new Uint8Array(await file.arrayBuffer()), ext };
    }
    if (ext === "heic" || ext === "heif") {
      const { default: heic2any } = await import("heic2any");
      const converted = await heic2any({ blob: file, toType: "image/png" });
      const png = Array.isArray(converted) ? converted[0] : converted;
      return { bytes: new Uint8Array(await png.arrayBuffer()), ext: "png" };
    }
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("Preview failed."));
        image.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth || 1024;
      canvas.height = image.naturalHeight || 1024;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser couldn't draw the image.");
      context.drawImage(image, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Conversion failed.");
      return { bytes: new Uint8Array(await blob.arrayBuffer()), ext: "png" };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function mediaDimensions(file: File): Promise<{ width: number; height: number } | null> {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement("video");
      video.preload = "metadata";
      video.onloadedmetadata = () => {
        const width = video.videoWidth;
        const height = video.videoHeight;
        URL.revokeObjectURL(url);
        resolve(width && height ? { width, height } : null);
      };
      video.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      video.src = url;
    });
  }

  async function processImage(item: BatchItem, file: File, settings: BatchSettings): Promise<{ bytes: number; destination: string; output: string | null }> {
    const image = settings.images;
    if (image.operation === "strip") {
      // Lossless, like the image window: the file's own bytes, never a re-encoded copy.
      const ext = extOf(item.name);
      if (!canStripMetadata(ext)) throw new Error(STRIP_UNSUPPORTED);
      const { bytes } = await stripImageMetadata(new Uint8Array(await file.arrayBuffer()), ext);
      const nameExt = ext === "jpeg" ? "jpg" : ext;
      const written = await writeOutput(settings, batchOutputName(settings, item.name, nameExt), bytes, mimeFor(ext), "image", nameExt);
      return { bytes: bytes.length, destination: written.name, output: written.output };
    }
    const source = await prepareImage(file);
    let outputExt = image.operation === "convert" && image.format !== "source" ? image.format : source.ext;
    let spec;
    if (image.operation === "resize") {
      const info = await inspectImage(source.bytes, source.ext);
      const target = imageTarget(info.width, info.height, settings);
      spec = { kind: "resize" as const, width: target.width, height: target.height, preserve: false };
    } else if (image.operation === "rotate") {
      spec = {
        kind: "rotate" as const,
        quarter_turns: ((image.quarterTurns % 4) + 4) % 4,
        flip_horizontal: image.flipH,
        flip_vertical: image.flipV,
      };
    } else {
      spec = { kind: "none" as const };
    }
    const output = await transformImage(
      source.bytes,
      source.ext,
      spec,
      outputExt === source.ext ? null : outputExt,
      image.quality,
    );
    // Named like the Mac app's outputs: .jpg and .tiff.
    const nameExt = outputExt === "jpeg" ? "jpg" : outputExt === "tif" ? "tiff" : outputExt;
    const written = await writeOutput(settings, batchOutputName(settings, item.name, nameExt), output, mimeFor(outputExt), "image", nameExt);
    return { bytes: output.length, destination: written.name, output: written.output };
  }

  /** Text & spreadsheets: the shared engines; nothing is written when nothing changes. */
  async function processData(item: BatchItem, file: File, settings: BatchSettings): Promise<{ bytes: number; destination: string | null; output: string | null; skipped: boolean; message: string }> {
    const ext = extOf(item.name);
    const engine = dataEngine(settings.data.operation, ext);
    if (typeof engine !== "string") return { bytes: 0, destination: null, output: null, skipped: true, message: engine.skip };
    const bytes = new Uint8Array(await file.arrayBuffer());
    // The engines throw their message as a string.
    const result = await (engine === "table" ? batchTable(bytes, ext, settings.data.operation) : batchText(bytes, ext, settings.data.operation)).catch((error: unknown) => {
      throw error instanceof Error ? error : new Error(String(error));
    });
    if (!result.changed) return { bytes: 0, destination: null, output: null, skipped: true, message: result.message };
    const kind = TABLE_EXTENSIONS.includes(result.extension) ? "table" : "text";
    const mime = result.extension === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : result.extension === "json" ? "application/json" : "text/plain";
    const written = await writeOutput(settings, batchOutputName(settings, item.name, result.extension), result.bytes, mime, kind, result.extension);
    return { bytes: result.bytes.length, destination: written.name, output: written.output, skipped: false, message: result.message };
  }

  async function processMedia(item: BatchItem, file: File, settings: BatchSettings): Promise<{ bytes: number; destination: string; output: string | null }> {
    const media = settings.media;
    const sourceExt = extOf(item.name);
    const audioOnly = AUDIO.has(sourceExt);
    const bytes = new Uint8Array(await file.arrayBuffer());
    let output: Uint8Array;
    let outputExt = mediaOutputExtension(sourceExt);
    if (media.operation === "convert") {
      output = await convertMedia(bytes, sourceExt, media.format as "mp4" | "webm" | "mp3" | "wav");
      outputExt = media.format;
    } else if (media.operation === "resize") {
      if (audioOnly) throw new Error("Resize needs a video file.");
      const dimensions = await mediaDimensions(file);
      if (!dimensions) throw new Error("This media file cannot be resized here.");
      let width = Math.max(1, Number(media.width) || dimensions.width);
      let height = Math.max(1, Number(media.height) || dimensions.height);
      if (media.resizeMode === "percent") {
        const factor = Math.max(1, Math.min(1000, media.percent || 1)) / 100;
        width = Math.max(1, Math.round(dimensions.width * factor));
        height = Math.max(1, Math.round(dimensions.height * factor));
      } else if (media.preserve) {
        const scale = Math.min(width / dimensions.width, height / dimensions.height);
        width = Math.max(1, Math.round(dimensions.width * scale));
        height = Math.max(1, Math.round(dimensions.height * scale));
      }
      if (!media.allowUpscale) {
        const scale = Math.min(1, width / dimensions.width, height / dimensions.height);
        width = Math.max(1, Math.round(dimensions.width * scale));
        height = Math.max(1, Math.round(dimensions.height * scale));
      }
      output = await editMedia(bytes, sourceExt, { kind: "resize", width, height });
    } else if (media.operation === "rotate") {
      if (audioOnly) throw new Error("Rotate needs a video file.");
      output = await editMedia(bytes, sourceExt, {
        kind: "rotate",
        quarterTurns: media.quarterTurns,
        flipHorizontal: media.flipH,
        flipVertical: media.flipV,
      });
    } else if (media.operation === "speed") {
      output = await editMedia(bytes, sourceExt, { kind: "speed", factor: media.speed, audioOnly });
    } else {
      output = await editMedia(bytes, sourceExt, {
        kind: "compress",
        quality: media.quality,
        maxHeight: media.maxHeight === "source" ? null : Number(media.maxHeight),
        audioBitrate: media.audioBitrate,
        audioOnly,
      });
    }
    const kind = outputExt === "gif" ? "image" : "media";
    const written = await writeOutput(settings, batchOutputName(settings, item.name, outputExt), output, mimeFor(outputExt), kind, outputExt);
    return { bytes: output.length, destination: written.name, output: written.output };
  }

  return wrapHostErrors("batch", {
    // "doc:<id>" refs are files already in EditFiles, sent from Files.
    async resolveRefs(refs) {
      const all = get(docs);
      const files: File[] = [];
      for (const ref of refs) {
        const doc = ref.startsWith("doc:") ? all.find((item) => item.id === ref.slice(4)) : undefined;
        if (!doc) continue;
        const blob = await readDocBlob(doc);
        if (blob) files.push(new File([blob], doc.name, { type: blob.type }));
      }
      return addFiles(files);
    },

    async pickFiles(kind) {
      const files = await pickInput(kind);
      return addFiles(files);
    },

    async scanFolder(kind) {
      const files = await pickInput(kind, true);
      const accepted: File[] = [];
      const tooLarge: File[] = [];
      let truncated = false;
      let skipped = 0;
      for (const file of files) {
        const fileKind = kindOf(file);
        const wanted =
          kind === "images" ? "image" : kind === "media" ? "media" : kind === "data" ? "data" : null;
        if (!fileKind || (wanted && fileKind !== wanted)) {
          skipped += 1;
          continue;
        }
        // Size first, then the queue cap: oversized files never take a queue slot.
        const cap = capFor(fileKind, file.name);
        if (cap !== null && file.size > cap) {
          tooLarge.push(file);
          continue;
        }
        if (accepted.length >= MEDIA_LIMIT) {
          truncated = true;
          continue;
        }
        accepted.push(file);
      }
      if (tooLarge.length) showToast(tooLargeBatchMessage(tooLarge));
      return {
        items: addFiles(accepted),
        truncated,
        skipped,
        tooLarge: tooLarge.length,
      };
    },

    defaultDestination() {
      return { label: "Add to Files", ref: "files" };
    },

    async listStored(kind) {
      return get(docs)
        .filter((doc) => {
          const data = doc.kind === "text" || doc.kind === "table";
          return kind === "images" ? doc.kind === "image" : kind === "media" ? doc.kind === "media" : kind === "data" ? data : doc.kind === "image" || doc.kind === "media" || data;
        })
        .map((doc) => ({ ref: `doc:${doc.id}`, name: doc.name, bytes: doc.size, kind: doc.kind === "image" ? "image" : doc.kind === "media" ? "media" : "data" }));
    },

    revealLabel: "Show in Files",

    async openOutput(outcome) {
      const doc = storedOutput(outcome);
      if (!doc) return;
      const { w, h } = get(deskMetrics);
      openDoc(doc.id, w, h);
    },

    async revealOutput(outcome) {
      if (!storedOutput(outcome)) return;
      const { w, h } = get(deskMetrics);
      openPage("files", w, h);
    },

    async downloadOutput(outcome) {
      const doc = storedOutput(outcome);
      if (doc) await downloadOriginal(doc);
    },

    async downloadAll(outcomes) {
      const stored = outcomes.map(storedOutput).filter((doc): doc is NonNullable<typeof doc> => !!doc);
      if (!stored.length) return;
      const { createArchive } = await import("../../desk/archiveCore");
      const zip = await createArchive(
        "zip",
        await Promise.all(stored.map(async (doc) => ({ name: doc.name, bytes: await readDocBytes(doc), dir: false }))),
      );
      const url = URL.createObjectURL(new Blob([zip.slice().buffer as ArrayBuffer], { type: "application/zip" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "Batch outputs.zip";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    },

    async chooseDestination(): Promise<BatchDestination | null> {
      const picker = (window as unknown as {
        showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
      }).showDirectoryPicker;
      if (!picker) {
        showToast("This browser can't write to a folder. Outputs are added to Files.");
        return { label: "Add to Files", ref: "files" };
      }
      try {
        const handle = await picker();
        const ref = `web-destination-${Date.now()}-${sequence++}`;
        destinations.set(ref, handle);
        return { label: handle.name, ref };
      } catch (error) {
        if ((error as { name?: string } | null)?.name === "AbortError") return null;
        throw error;
      }
    },

    async run(list, settings, options) {
      const results: BatchOutcome[] = [];
      let canceled = false;
      // Cancel reaches the engine too: a long media item stops, not just the queue.
      const stopMedia = () => {
        cancelMediaOperation();
      };
      options.signal.addEventListener("abort", stopMedia, { once: true });
      try {
        for (let index = 0; index < list.length; index += 1) {
          if (options.signal.aborted) {
            canceled = true;
            break;
          }
          const item = list[index];
          // One item at a time: the File is read only when its turn comes, and its bytes
          // are released before the next one (docs/LARGE_FILES_PLAN.md 4D).
          const file = items.get(item.ref);
          options.onProgress(0, item.name, index, list.length);
          if (!file) {
            results.push({
              ref: item.ref,
              source: item.name,
              destination: null,
              bytes: 0,
              width: 0,
              height: 0,
              duration: 0,
              error: "This file is no longer available.",
            });
            continue;
          }
          const cap = capFor(item.kind, item.name);
          if (cap !== null && file.size > cap) {
            results.push({
              ref: item.ref,
              source: item.name,
              destination: null,
              bytes: 0,
              width: 0,
              height: 0,
              duration: 0,
              error: tooLargeAtOpen({
                kind: limitKind(item.kind, item.name),
                size: file.size,
                host: "web",
              }),
            });
            options.onProgress(100, item.name, index, list.length);
            continue;
          }
          try {
            if (settings.kind === "data") {
              const outcome = await processData(item, file, settings);
              results.push({ ref: item.ref, source: item.name, destination: outcome.destination, output: outcome.output, bytes: outcome.bytes, width: 0, height: 0, duration: 0, error: null, skipped: outcome.skipped, message: outcome.message });
              options.onProgress(100, item.name, index, list.length);
              continue;
            }
            const outcome = await (settings.kind === "images"
              ? processImage(item, file, settings)
              : processMedia(item, file, settings));
            results.push({
              ref: item.ref,
              source: item.name,
              destination: outcome.destination,
              output: outcome.output,
              bytes: outcome.bytes,
              width: 0,
              height: 0,
              duration: 0,
              error: null,
            });
          } catch (error) {
            reportError(error, { subsystem: "batch", operation: `process_${settings.kind}`, kind: item.kind });
            results.push({
              ref: item.ref,
              source: item.name,
              destination: null,
              bytes: 0,
              width: 0,
              height: 0,
              duration: 0,
              error: error instanceof Error ? error.message : "This file could not be processed.",
            });
          }
          options.onProgress(100, item.name, index, list.length);
        }
        if (options.signal.aborted) {
          canceled = true;
        }
        trackEvent("batch_run", settings.kind, list.length);
        return { results, canceled };
      } finally {
        options.signal.removeEventListener("abort", stopMedia);
        if (canceled) cancelMediaOperation();
      }
    },

    notify(message) {
      showToast(message);
    },

    guardClose() {
      return () => undefined;
    },
  });
}
