// How Batch names its outputs and its job, shared by the Mac app and the browser so both
// write "photo-resized.jpg" for the same settings (docs/REDESIGN.md 5, Batch).

import type { BatchItem, BatchKind, BatchSettings } from "./contracts";
import { dataOperation, dataOutputExtension } from "./dataBatch.ts";

const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "aiff", "aif", "wma"]);

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isAudioName(name: string): boolean {
  return AUDIO_EXTENSIONS.has(extensionOf(name));
}

function sameFormat(a: string, b: string): boolean {
  const norm = (ext: string) => (ext === "jpeg" ? "jpg" : ext === "tif" ? "tiff" : ext);
  return norm(a) === norm(b);
}

/** The word added to every output's name: "resized", "compressed", "converted"… */
export function batchSuffix(settings: BatchSettings, sourceName: string): string {
  if (settings.kind === "data") return dataOperation(settings.data.operation).suffix;
  if (settings.kind === "images") {
    const image = settings.images;
    if (image.operation === "resize") return "resized";
    if (image.operation === "rotate") return "rotated";
    if (image.operation === "strip") return "clean";
    return image.format === "source" || sameFormat(image.format, extensionOf(sourceName)) ? "compressed" : "converted";
  }
  switch (settings.media.operation) {
    case "compress":
      return "compressed";
    case "resize":
      return "resized";
    case "rotate":
      return "rotated";
    case "speed":
      return "speed";
    default:
      return "converted";
  }
}

/** The extension an output gets, before the engine settles anything format-specific. */
export function batchOutputExtension(settings: BatchSettings, sourceName: string): string {
  const source = extensionOf(sourceName);
  if (settings.kind === "data") return dataOutputExtension(settings.data.operation, source);
  if (settings.kind === "images") {
    const keep = settings.images.operation === "strip" || settings.images.operation === "rotate";
    const format = settings.images.format;
    const picked = keep || format === "source" ? source : format;
    return picked === "jpeg" ? "jpg" : picked === "tif" ? "tiff" : picked;
  }
  if (settings.media.operation === "convert") return settings.media.format;
  return source;
}

/** "photo-resized.jpg" from "photo.jpg". */
export function batchOutputName(settings: BatchSettings, sourceName: string, extension?: string): string {
  const dot = sourceName.lastIndexOf(".");
  const stem = dot > 0 ? sourceName.slice(0, dot) : sourceName;
  return `${stem}-${batchSuffix(settings, sourceName)}.${extension ?? batchOutputExtension(settings, sourceName)}`;
}

/** "photo.jpg → photo-resized.jpg", shown under Output. */
export function batchNameExample(settings: BatchSettings, sourceName = "photo.jpg"): string {
  return `${sourceName} → ${batchOutputName(settings, sourceName)}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * "3 files skipped: too large — big-1.csv, big-2.csv, big-3.csv." A folder scan names
 * exactly what it left out, not just a count (docs/LARGE_FILES_PLAN.md 4D).
 */
export function tooLargeBatchMessage(files: { name: string }[]): string {
  const count = files.length;
  const names = files.slice(0, 5).map((file) => file.name).join(", ");
  const more = count > 5 ? `, and ${count - 5} more` : "";
  return `${plural(count, "file", "files")} skipped: too large — ${names}${more}.`;
}

/** What the queue holds: "24 images", "3 audio files", "2 videos", "5 files". */
export function batchNoun(kind: BatchKind, items: BatchItem[]): string {
  const count = items.length;
  if (kind === "images") return plural(count, "image", "images");
  if (kind === "data") return plural(count, "file", "files");
  const audio = items.filter((item) => isAudioName(item.name)).length;
  if (count && audio === count) return plural(count, "audio file", "audio files");
  if (!audio) return plural(count, "video", "videos");
  return plural(count, "file", "files");
}

/** The start button: "Resize 24 images", "Convert 3 audio files". */
export function batchJobLabel(settings: BatchSettings, items: BatchItem[]): string {
  const noun = batchNoun(settings.kind, items);
  if (settings.kind === "data") return dataOperation(settings.data.operation).job.replace("{n}", noun);
  if (settings.kind === "images") {
    if (settings.images.operation === "resize") return `Resize ${noun}`;
    if (settings.images.operation === "rotate") return `Rotate ${noun}`;
    if (settings.images.operation === "strip") return `Remove metadata from ${noun}`;
    return settings.images.format === "source" ? `Compress ${noun}` : `Convert ${noun}`;
  }
  switch (settings.media.operation) {
    case "compress":
      return `Compress ${noun}`;
    case "resize":
      return `Resize ${noun}`;
    case "rotate":
      return `Rotate ${noun}`;
    case "speed":
      return `Change speed of ${noun}`;
    default:
      return `Convert ${noun}`;
  }
}
