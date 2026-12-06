import {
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

function imageRequest(items: BatchItem[], settings: BatchSettings) {
  const image = settings.images;
  const quality = ["source", "jpg", "jpeg", "webp", "avif"].includes(image.format)
    ? image.quality
    : null;
  if (image.operation === "convert") {
    return {
      sources: items.map((item) => item.ref),
      destinationDirectory: settings.destinationRef,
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
    destinationDirectory: settings.destinationRef,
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
            : [...IMAGE_EXTENSIONS, ...MEDIA_EXTENSIONS];
      const selected = await open({
        multiple: true,
        filters: [
          {
            name: kind === "media" ? "Media" : kind === "images" ? "Images" : "Images and media",
            extensions,
          },
        ],
      });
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
      const scan = await invoke<BatchScan>("scan_batch_folder", { directory });
      const items = scan.files
        .map(toItem)
        .filter((item) =>
          kind === "images" ? item.kind === "image" : kind === "media" ? item.kind === "media" : true,
        );
      return { items, truncated: scan.truncated, skipped: scan.skipped };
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
      const unlisten = await listen<MediaProgress>("media-progress", (event) => {
        if (event.payload.job !== job) return;
        options.onProgress(
          event.payload.percent,
          event.payload.label ?? "",
          event.payload.index ?? 0,
          event.payload.total ?? 0,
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
        let results: BatchOutcome[] = [];
        if (settings.kind === "images") {
          const outcome = await invoke<ImageBatchOutcome>("batch_images", {
            job,
            request: imageRequest(items, settings),
          });
          canceled = outcome.canceled;
          results = outcome.items.map((item) => ({
            ref: item.source,
            source: basename(item.source),
            destination: item.path ? basename(item.path) : null,
            bytes: item.bytes,
            width: item.width,
            height: item.height,
            duration: 0,
            error: item.error,
          }));
        } else {
          const outcome = await invoke<BatchResult>("batch_media", {
            job,
            request: {
              sources: items.map((item) => item.ref),
              destination: settings.destinationRef,
              operation: mediaOperation(settings),
            },
          });
          canceled = outcome.canceled;
          results = outcome.items.map((item) => ({
            ref: item.source,
            source: basename(item.source),
            destination: item.destination ? basename(item.destination) : null,
            bytes: item.bytes,
            width: item.width,
            height: item.height,
            duration: item.duration,
            error: item.error,
          }));
        }
        return { results, canceled };
      } finally {
        options.signal.removeEventListener("abort", abort);
        unlisten();
      }
    },

    notify,

    guardClose(isBusy, warn) {
      let unlisten: (() => void) | undefined;
      let stopped = false;
      void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
        const stop = await getCurrentWindow().onCloseRequested((event) => {
          if (isBusy()) {
            event.preventDefault();
            warn("Cancel the batch before closing this window.");
          }
        });
        if (stopped) stop();
        else unlisten = stop;
      }).catch(() => undefined);
      return () => {
        stopped = true;
        unlisten?.();
      };
    },
  };
}
