import { convertFileSrc } from "@tauri-apps/api/core";
import { canPlayDirect, type MediaInfo, type Peak } from "../../media/media";
import type {
  MediaActionResult,
  MediaArtifact,
  MediaEdit,
  MediaHost,
  MediaProcessOptions,
  MediaSnapshot,
  MediaTrimOutcome,
  MediaTrimRequest,
  MediaWaveform,
} from "../../workspaces/media/contracts";
import { onWindowClosing, setUnsaved } from "./closeGuard";
import { debugDestination } from "./jobs";
import { openMenu } from "../../menu";
import { besideSource, writtenFileActions } from "./paths";
import type { ToastAction } from "../../workspaces/capabilities";

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function extensionOf(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function createId(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.();
  return (
    random ??
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  );
}

async function call<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

type NativeArtifact = {
  path: string;
  bytes: number;
  width: number;
  height: number;
  frames: number;
  duration: number;
  kind: string;
};

type NativePeaks = {
  duration: number;
  buckets: Peak[];
};

type NativeEditResult = {
  path: string;
  bytes: number;
  info: MediaInfo;
  audioCopied: boolean;
};

type NativeTrimResult = {
  path: string;
  bytes: number;
  duration: number;
  width: number;
  height: number;
};

type NativeProgress = {
  job: string;
  percent: number | null;
};

export interface TauriMediaHostOptions {
  path: string;
  name: string;
  ext?: string;
  notify(message: string, actions?: ToastAction[]): void;
}

function toArtifact(result: NativeArtifact): MediaArtifact {
  return {
    ref: result.path,
    url: convertFileSrc(result.path),
    bytes: result.bytes,
    width: result.width,
    height: result.height,
    frames: result.frames,
    duration: result.duration,
    kind: result.kind,
  };
}

export function createTauriMediaHost(options: TauriMediaHostOptions): MediaHost {
  const { path, name } = options;
  // Next steps for the file just written; attached to the workspace's own result message.
  let pending: ToastAction[] | null = null;
  const written = (destination: string) => {
    pending = writtenFileActions(destination, { onError: (message) => options.notify(message) });
  };
  const notify = (message: string) => {
    const actions = pending ?? undefined;
    pending = null;
    options.notify(message, actions);
  };
  const sourceExtension = (
    options.ext ||
    name.split(".").pop() ||
    ""
  ).toLowerCase();
  const session = createId("session");
  const progressHandlers = new Map<
    string,
    (percent: number | null) => void
  >();
  const activeJobs = new Set<string>();
  let ready: Promise<void> | null = null;
  let unlistenProgress: (() => void) | undefined;
  let unlistenClose: (() => void) | undefined;
  let disposed = false;
  let disposing: Promise<void> | null = null;

  function ensureReady(): Promise<void> {
    if (!ready) {
      ready = (async () => {
        try {
          const { listen } = await import("@tauri-apps/api/event");
          const stop = await listen<NativeProgress>(
            "media-progress",
            (event) => {
              progressHandlers.get(event.payload.job)?.(event.payload.percent);
            },
          );
          if (disposed) stop();
          else unlistenProgress = stop;
        } catch {
          // Progress events are optional.
        }
        // Working copies are removed only once the window is really closing, after any
        // unsaved-edits prompt has been answered.
        const stopClose = onWindowClosing(() => dispose());
        if (disposed) stopClose();
        else unlistenClose = stopClose;
      })();
    }
    return ready;
  }

  async function runJob<T>(
    operationOptions: MediaProcessOptions | undefined,
    task: (job: string) => Promise<T>,
  ): Promise<T> {
    await ensureReady();
    if (operationOptions?.signal?.aborted) throw "Canceled.";
    const job = createId("job");
    const onProgress = operationOptions?.onProgress;
    if (onProgress) {
      progressHandlers.set(job, onProgress);
      onProgress(0);
    }
    activeJobs.add(job);
    const cancel = () => {
      void call("cancel_media_job", { job }).catch(() => undefined);
    };
    operationOptions?.signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await task(job);
    } finally {
      activeJobs.delete(job);
      progressHandlers.delete(job);
      operationOptions?.signal?.removeEventListener("abort", cancel);
    }
  }

  async function saveDestination(
    suggestedName: string,
    extension: string,
    label?: string,
  ): Promise<string | null> {
    const automated = await debugDestination();
    if (automated) return automated;
    const { save } = await import("@tauri-apps/plugin-dialog");
    const destination = await save({
      defaultPath: besideSource(path, suggestedName),
      filters: extension
        ? [
            {
              name: label ?? extension.toUpperCase(),
              extensions: [extension],
            },
          ]
        : undefined,
    });
    return typeof destination === "string" ? destination : null;
  }

  async function dispose(): Promise<void> {
    if (disposing) return disposing;
    disposed = true;
    disposing = (async () => {
      unlistenProgress?.();
      unlistenClose?.();
      unlistenProgress = undefined;
      unlistenClose = undefined;
      const jobs = [...activeJobs];
      activeJobs.clear();
      for (const job of jobs) {
        await call("cancel_media_job", { job }).catch(() => undefined);
      }
      await call("clear_media_session", { session }).catch(() => undefined);
      progressHandlers.clear();
      setUnsaved("media", false);
    })();
    return disposing;
  }

  return {
    async open() {
      await ensureReady();
      const info = await call<MediaInfo>("inspect_media", { path });
      const direct = canPlayDirect(info, sourceExtension);
      void call("clean_media_cache").catch(() => undefined);
      return {
        ref: path,
        ext: sourceExtension,
        previewUrl: direct ? convertFileSrc(path) : "",
        info,
        bytes: info.bytes,
        previewKind: direct ? "direct" : "proxy",
      } satisfies MediaSnapshot;
    },

    previewUrl(ref) {
      return convertFileSrc(ref);
    },

    async proxy(ref, operationOptions) {
      return runJob(operationOptions, async (job) => {
        const result = await call<NativeArtifact>("media_proxy", {
          source: ref,
          job,
        });
        return toArtifact(result);
      });
    },

    async waveform(ref, operationOptions): Promise<MediaWaveform> {
      return runJob(operationOptions, async (job) => {
        const result = await call<NativePeaks>("media_waveform", {
          source: ref,
          job,
        });
        return { duration: result.duration, peaks: result.buckets };
      });
    },

    async filmstrip(ref, operationOptions) {
      return runJob(operationOptions, async (job) => {
        const result = await call<NativeArtifact>("media_filmstrip", {
          source: ref,
          job,
        });
        return toArtifact(result);
      });
    },

    async applyEdit(ref, edit: MediaEdit, operationOptions) {
      return runJob(operationOptions, async (job) => {
        const result = await call<NativeEditResult>("media_apply_edit", {
          job,
          session,
          source: ref,
          edit,
        });
        return {
          ref: result.path,
          ext: extensionOf(result.path),
          previewUrl: convertFileSrc(result.path),
          info: result.info,
          bytes: result.bytes,
          previewKind: "direct",
        } satisfies MediaSnapshot;
      }).then((snapshot) => {
        setUnsaved("media", true);
        return snapshot;
      });
    },

    async trim(request, operationOptions) {
      const extension =
        request.format === "source"
          ? extensionOf(request.source)
          : request.format;
      const destination =
        (await saveDestination(
          request.suggestedName,
          extension,
          extension.toUpperCase(),
        )) ?? null;
      if (!destination) return null;
      return runJob(operationOptions, async (job) => {
        const result = await call<NativeTrimResult>("trim_media", {
          job,
          request: {
            source: request.source,
            destination,
            start: request.start,
            end: request.end,
            mode: request.mode,
            format: request.format,
            height: request.height,
            quality: request.quality,
            audio: request.audio,
          },
        });
        setUnsaved("media", false);
        written(result.path);
        return {
          name: basename(result.path),
          bytes: result.bytes,
          duration: result.duration,
          width: result.width,
          height: result.height,
        } satisfies MediaTrimOutcome;
      });
    },

    async extractFrame(ref, time, suggestedName) {
      const jpeg = /\.jpe?g$/i.test(suggestedName);
      const destination = await saveDestination(
        suggestedName,
        jpeg ? "jpg" : "png",
        jpeg ? "JPEG" : "PNG",
      );
      if (!destination) return null;
      const result = await call<{ path: string; bytes: number }>(
        "extract_frame",
        { source: ref, destination, time },
      );
      written(result.path);
      return {
        name: basename(result.path),
        bytes: result.bytes,
      } satisfies MediaActionResult;
    },

    async extractAudio(ref, format, suggestedName, options) {
      const destination = await saveDestination(
        suggestedName,
        format,
        format.toUpperCase(),
      );
      if (!destination) return null;
      const result = await call<{ path: string; bytes: number }>(
        "extract_audio",
        { source: ref, destination, start: options?.range?.start ?? null, end: options?.range?.end ?? null },
      );
      written(result.path);
      return {
        name: basename(result.path),
        bytes: result.bytes,
      } satisfies MediaActionResult;
    },

    async convert(ref, format, suggestedName, options) {
      const destination = await saveDestination(
        suggestedName,
        format,
        format.toUpperCase(),
      );
      if (!destination) return null;
      return runJob(options, async (job) => {
        const result = await call<{ path: string; bytes: number }>(
          "convert_media",
          {
            job,
            source: ref,
            destination,
            format,
            start: options?.range?.start ?? null,
            end: options?.range?.end ?? null,
          },
        );
        setUnsaved("media", false);
        written(result.path);
        return {
          name: basename(result.path),
          bytes: result.bytes,
        } satisfies MediaActionResult;
      });
    },

    async saveCopy(ref, suggestedName) {
      const extension = extensionOf(ref) || extensionOf(suggestedName);
      const destination = await saveDestination(
        suggestedName,
        extension,
        extension.toUpperCase(),
      );
      if (!destination) return null;
      const bytes = await call<number>("copy_file", {
        source: ref,
        destination,
      });
      setUnsaved("media", false);
      written(destination);
      return {
        name: basename(destination),
        bytes,
      } satisfies MediaActionResult;
    },

    notify,

    dispose,

    async cleanCache() {
      await call("clean_media_cache").catch(() => undefined);
    },

    get capabilities() {
      return {
        proxy: true,
        waveform: true,
        filmstrip: true,
        nativeSave: true,
      };
    },

    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
  };
}
