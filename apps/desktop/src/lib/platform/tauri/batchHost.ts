import { addCloseGuard } from "./closeGuard";
import { folderOf, openInEditFiles, revealPath } from "./paths";
import { revealLabel } from "../../vocabulary";
import { tooLargeBatchMessage } from "../../workspaces/batch/naming";
import {
  DATA_EXTENSIONS,
  IMAGE_EXTENSIONS,
  MEDIA_EXTENSIONS,
  type BatchFileInfo,
  type BatchScan,
  type ImageBatchOutcome,
} from "../../batch/batch";
import type { BatchResult, MediaProgress } from "../../media/media";
import type {
  BatchDestination,
  BatchHost,
  BatchItem,
  BatchKind,
  BatchOutcome,
  BatchSettings,
} from "../../workspaces/batch/contracts";

interface DataBatchOutcome {
  items: { source: string; path: string | null; error: string | null; skipped: boolean; bytes: number; message: string }[];
  canceled: boolean;
}

/** The native scan now names the files it left out because of their size. */
interface BatchScanWithLarge extends BatchScan {
  tooLarge?: BatchFileInfo[];
}

/** The default destination: each output goes into its original's folder. */
export const BESIDE_ORIGINALS = "beside-originals";

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function toItem(info: BatchFileInfo): BatchItem {
  return {
    ref: info.path,
    name: info.name || basename(info.path),
    bytes: info.bytes,
    kind: info.kind,
  };
}

function imageRequest(items: BatchItem[], settings: BatchSettings, destination: string) {
  const image = settings.images;
  const quality = ["source", "jpg", "jpeg", "webp", "avif"].includes(image.format)
    ? image.quality
    : null;
  if (image.operation === "strip" || image.operation === "rotate") {
    return {
      sources: items.map((item) => item.ref),
      destinationDirectory: destination,
      width: null,
      height: null,
      percent: null,
      preserveAspect: true,
      allowUpscale: false,
      format: "source",
      quality: image.quality,
      stripMetadata: image.operation === "strip",
      quarterTurns: image.operation === "rotate" ? image.quarterTurns : 0,
      flipHorizontal: image.operation === "rotate" && image.flipH,
      flipVertical: image.operation === "rotate" && image.flipV,
    };
  }
  if (image.operation === "convert") {
    return {
      sources: items.map((item) => item.ref),
      destinationDirectory: destination,
      width: null,
      height: null,
      percent: null,
      preserveAspect: true,
      allowUpscale: false,
      format: image.format,
      quality,
    };
  }
  return {
    sources: items.map((item) => item.ref),
    destinationDirectory: destination,
    width: image.resizeMode === "pixels" && image.width > 0 ? image.width : null,
    height: image.resizeMode === "pixels" && image.height > 0 ? image.height : null,
    percent: image.resizeMode === "percent" ? image.percent : null,
    preserveAspect: image.preserve,
    allowUpscale: image.allowUpscale,
    format: image.format,
    quality,
  };
}

function mediaOperation(settings: BatchSettings) {
  const media = settings.media;
  switch (media.operation) {
    case "compress":
      return {
        kind: "compress" as const,
        quality: media.quality,
        maxHeight: media.maxHeight === "source" ? null : Number(media.maxHeight),
        audioBitrate: media.audioBitrate,
      };
    case "resize":
      return {
        kind: "resize" as const,
        width: media.resizeMode === "pixels" && media.width > 0 ? media.width : null,
        height: media.resizeMode === "pixels" && media.height > 0 ? media.height : null,
        percent: media.resizeMode === "percent" ? media.percent : null,
        preserveAspect: media.preserve,
        allowUpscale: media.allowUpscale,
      };
    case "rotate":
      return {
        kind: "rotate" as const,
        quarterTurns: media.quarterTurns,
        flipHorizontal: media.flipH,
        flipVertical: media.flipV,
      };
    case "speed":
      return { kind: "speed" as const, factor: media.speed };
    default:
      return { kind: "convert" as const, format: media.format };
  }
}

export function createTauriBatchHost(notify: (message: string) => void): BatchHost {
  return {
    async resolveRefs(refs) {
      const { invoke } = await import("@tauri-apps/api/core");
      const infos = await invoke<BatchFileInfo[]>("batch_files_info", { paths: refs });
      return infos.map(toItem);
    },

    async pickFiles(kind) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const extensions =
        kind === "media"
          ? [...MEDIA_EXTENSIONS]
          : kind === "images"
            ? [...IMAGE_EXTENSIONS]
            : kind === "data"
              ? [...DATA_EXTENSIONS]
              : [...IMAGE_EXTENSIONS, ...MEDIA_EXTENSIONS, ...DATA_EXTENSIONS];
      const name = kind === "media" ? "Media" : kind === "images" ? "Images" : kind === "data" ? "Text and spreadsheets" : "Supported files";
      const selected = await open({ multiple: true, filters: [{ name, extensions }] });
      if (!selected) return [];
      const paths = Array.isArray(selected) ? selected : [selected];
      return this.resolveRefs(paths);
    },

    async scanFolder(kind) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const directory = await open({ directory: true });
      if (typeof directory !== "string") {
        return { items: [], truncated: false, skipped: 0 };
      }
      const { invoke } = await import("@tauri-apps/api/core");
      const scan = await invoke<BatchScanWithLarge>("scan_batch_folder", { directory });
      const items = scan.files
        .map(toItem)
        .filter((item) =>
          kind === "images" ? item.kind === "image" : kind === "media" ? item.kind === "media" : kind === "data" ? item.kind === "data" : true,
        );
      const tooLarge = (scan.tooLarge ?? []).filter((file) =>
        kind === "images" ? file.kind === "image" : kind === "media" ? file.kind === "media" : kind === "data" ? file.kind === "data" : true,
      );
      if (tooLarge.length) notify(tooLargeBatchMessage(tooLarge));
      return { items, truncated: scan.truncated, skipped: scan.skipped, tooLarge: tooLarge.length };
    },

    defaultDestination() {
      return { label: "Next to the originals", ref: BESIDE_ORIGINALS };
    },

    revealLabel: revealLabel(document.documentElement.dataset.os ?? "macos"),

    async openOutput(outcome) {
      if (outcome.output) await openInEditFiles(outcome.output, notify);
    },

    async revealOutput(outcome) {
      if (outcome.output) await revealPath(outcome.output, notify);
    },

    async revealAll(outcomes) {
      // One window per folder the outputs landed in.
      const firstPerFolder = new Map<string, string>();
      for (const outcome of outcomes) {
        if (outcome.output && !firstPerFolder.has(folderOf(outcome.output))) {
          firstPerFolder.set(folderOf(outcome.output), outcome.output);
        }
      }
      for (const path of firstPerFolder.values()) await revealPath(path, notify);
    },

    async chooseDestination(): Promise<BatchDestination | null> {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const directory = await open({ directory: true });
      if (typeof directory !== "string") return null;
      return { label: directory, ref: directory };
    },

    async run(items, settings, options) {
      const job =
        globalThis.crypto?.randomUUID?.() ??
        `batch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const { listen } = await import("@tauri-apps/api/event");
      let offset = 0;
      const unlisten = await listen<MediaProgress>("media-progress", (event) => {
        if (event.payload.job !== job) return;
        options.onProgress(
          event.payload.percent,
          event.payload.label ?? "",
          offset + (event.payload.index ?? 0),
          items.length,
        );
      });
      let canceled = false;
      const abort = () => {
        canceled = true;
        void import("@tauri-apps/api/core").then(({ invoke }) =>
          invoke("cancel_media_job", { job }).catch(() => undefined),
        );
      };
      options.signal.addEventListener("abort", abort, { once: true });
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        // Next to the originals: one engine run per source folder, progress counted across all.
        const groups = new Map<string, BatchItem[]>();
        for (const item of items) {
          const folder = settings.destinationRef === BESIDE_ORIGINALS ? folderOf(item.ref) : settings.destinationRef;
          groups.set(folder, [...(groups.get(folder) ?? []), item]);
        }
        const results: BatchOutcome[] = [];
        offset = 0;
        for (const [folder, group] of groups) {
          if (canceled) break;
          if (settings.kind === "data") {
            const outcome = await invoke<DataBatchOutcome>("batch_data", {
              job,
              request: { sources: group.map((item) => item.ref), destinationDirectory: folder, operation: settings.data.operation },
            });
            canceled = canceled || outcome.canceled;
            results.push(...outcome.items.map((item) => ({
              ref: item.source,
              source: basename(item.source),
              destination: item.path ? basename(item.path) : null,
              output: item.path ?? null,
              bytes: item.bytes,
              width: 0,
              height: 0,
              duration: 0,
              error: item.error,
              skipped: item.skipped,
              message: item.message,
            })));
          } else if (settings.kind === "images") {
            const outcome = await invoke<ImageBatchOutcome>("batch_images", {
              job,
              request: imageRequest(group, settings, folder),
            });
            canceled = canceled || outcome.canceled;
            results.push(...outcome.items.map((item) => ({
              ref: item.source,
              source: basename(item.source),
              destination: item.path ? basename(item.path) : null,
              output: item.path ?? null,
              bytes: item.bytes,
              width: item.width,
              height: item.height,
              duration: 0,
              error: item.error,
            })));
          } else {
            const outcome = await invoke<BatchResult>("batch_media", {
              job,
              request: {
                sources: group.map((item) => item.ref),
                destination: folder,
                operation: mediaOperation(settings),
              },
            });
            canceled = canceled || outcome.canceled;
            results.push(...outcome.items.map((item) => ({
              ref: item.source,
              source: basename(item.source),
              destination: item.destination ? basename(item.destination) : null,
              output: item.destination ?? null,
              bytes: item.bytes,
              width: item.width,
              height: item.height,
              duration: item.duration,
              error: item.error,
            })));
          }
          offset += group.length;
        }
        return { results, canceled };
      } finally {
        options.signal.removeEventListener("abort", abort);
        unlisten();
      }
    },

    notify,

    guardClose(isBusy, warn) {
      return addCloseGuard(() => {
        if (!isBusy()) return true;
        warn("Cancel the batch before closing this window.");
        return false;
      });
    },
  };
}
