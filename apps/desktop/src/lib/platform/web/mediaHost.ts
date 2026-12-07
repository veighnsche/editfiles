import { get } from "svelte/store";
import type { Doc } from "../../desk/types";
import { readDocBlob } from "../../desk/storage";
import { addGeneratedDoc, deskMetrics, openDoc } from "../../desk/state";
import { showToast } from "../../desk/ui";
import { openMenu } from "../../desk/menu";
import { setEdited } from "../../desk/edited";
import {
  cancelMediaOperation,
  convertMedia,
  editMedia,
  extractAudio,
  extractFrame,
  extractWaveformAudio,
  makeFilmstrip,
  makeProxy,
  mediaOutputExtension,
  trimMedia,
  type MediaEdit as CoreMediaEdit,
} from "../../desk/mediaCore";
import type {
  MediaActionResult,
  MediaArtifact,
  MediaEdit,
  MediaHost,
  MediaInfo,
  MediaProcessOptions,
  MediaSnapshot,
  MediaTrimOutcome,
  MediaTrimRequest,
  MediaWaveform,
} from "../../workspaces/media/contracts";

const AUDIO_EXTENSIONS = new Set([
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "aac",
  "opus",
  "aiff",
  "wma",
]);

const MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  m4a: "audio/mp4",
  aac: "audio/aac",
  opus: "audio/ogg",
  aiff: "audio/aiff",
  wma: "audio/x-ms-wma",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
  m4v: "video/mp4",
  wmv: "video/x-ms-wmv",
  flv: "video/x-flv",
  mpeg: "video/mpeg",
  mpg: "video/mpeg",
  gif: "image/gif",
  png: "image/png",
};

function mimeFor(ext: string): string {
  return MIME[ext] ?? "application/octet-stream";
}

function createRef(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `media-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function fileStem(name: string): string {
  return name.replace(/\.[^.]+$/, "") || "media";
}

function percentProgress(
  onProgress: MediaProcessOptions["onProgress"] | undefined,
): ((progress: number) => void) | undefined {
  if (!onProgress) return undefined;
  return (progress) => {
    const value = Number.isFinite(progress) ? progress : 0;
    onProgress(Math.round(Math.max(0, Math.min(1, value)) * 1000) / 10);
  };
}

function throwIfAborted(signal: AbortSignal | undefined) {
  if (signal?.aborted) throw new Error("Canceled.");
}

async function abortable<T>(
  options: MediaProcessOptions | undefined,
  task: () => Promise<T>,
): Promise<T> {
  const signal = options?.signal;
  throwIfAborted(signal);
  const cancel = () => cancelMediaOperation();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const result = await task();
    throwIfAborted(signal);
    return result;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

type Entry = {
  bytes: Uint8Array;
  ext: string;
  url: string;
};

type Probe = {
  duration: number;
  width: number;
  height: number;
};

function probeMedia(url: string, audioOnly: boolean): Promise<Probe> {
  return new Promise((resolve) => {
    const element = document.createElement(audioOnly ? "audio" : "video");
    let settled = false;
    const timer = setTimeout(() => finish({ duration: 0, width: 0, height: 0 }), 8000);
    function finish(value: Probe) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      element.removeAttribute("src");
      element.load();
      resolve(value);
    }
    element.preload = "metadata";
    element.onloadedmetadata = () => {
      const duration =
        Number.isFinite(element.duration) && element.duration > 0
          ? element.duration
          : 0;
      if (audioOnly) {
        finish({ duration, width: 0, height: 0 });
        return;
      }
      const video = element as HTMLVideoElement;
      finish({
        duration,
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
      });
    };
    element.onerror = () => finish({ duration: 0, width: 0, height: 0 });
    element.src = url;
    element.load();
  });
}

/** Channels and sample rate from a WAV header, so size estimates match the file. */
function wavFormat(data: Uint8Array): { channels: number; rate: number } {
  const text = (at: number) => String.fromCharCode(...data.subarray(at, at + 4));
  if (data.length < 44 || text(0) !== "RIFF" || text(8) !== "WAVE") return { channels: 0, rate: 0 };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 12;
  while (at + 8 <= data.length) {
    const size = view.getUint32(at + 4, true);
    if (text(at) === "fmt " && at + 16 <= data.length) {
      return { channels: view.getUint16(at + 10, true), rate: view.getUint32(at + 12, true) };
    }
    at += 8 + size + (size % 2);
  }
  return { channels: 0, rate: 0 };
}

function buildInfo(
  ext: string,
  data: Uint8Array,
  probe: Probe,
  media: { video?: boolean; audio?: boolean } = {},
): MediaInfo {
  const bytes = data.length;
  const pcm = ext === "wav" ? wavFormat(data) : { channels: 0, rate: 0 };
  const audioOnly = AUDIO_EXTENSIONS.has(ext);
  const video = media.video ?? !audioOnly;
  const audio = media.audio ?? true;
  return {
    duration: probe.duration,
    start: 0,
    bytes,
    rotation: 0,
    format: ext.toUpperCase(),
    container: ext.toUpperCase(),
    detail: "",
    width: probe.width,
    height: probe.height,
    audio,
    video,
    fps: 0,
    frames: 0,
    videoCodec: "",
    audioCodec: "",
    audioChannels: pcm.channels,
    audioRate: pcm.rate,
  };
}

function downloadBytes(bytes: Uint8Array, name: string, mime: string) {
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

function resizeTarget(
  base: MediaInfo,
  edit: Extract<MediaEdit, { kind: "resize" }>,
): { width: number; height: number } {
  const sourceWidth = Math.max(1, base.width || 1);
  const sourceHeight = Math.max(1, base.height || 1);
  if (edit.percent !== null) {
    const factor = Math.max(1, Math.min(1000, edit.percent)) / 100;
    return {
      width: Math.max(1, Math.round(sourceWidth * factor)),
      height: Math.max(1, Math.round(sourceHeight * factor)),
    };
  }
  let width = Math.max(1, Math.round(edit.width ?? sourceWidth));
  let height = Math.max(1, Math.round(edit.height ?? sourceHeight));
  if (edit.preserveAspect) {
    const scale = Math.min(width / sourceWidth, height / sourceHeight);
    width = Math.max(1, Math.round(sourceWidth * scale));
    height = Math.max(1, Math.round(sourceHeight * scale));
  }
  if (!edit.allowUpscale) {
    const scale = Math.min(1, width / sourceWidth, height / sourceHeight);
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }
  return { width, height };
}

function toCoreEdit(edit: MediaEdit, base: MediaInfo): CoreMediaEdit {
  if (edit.kind === "resize") {
    const target = resizeTarget(base, edit);
    return { kind: "resize", width: target.width, height: target.height };
  }
  if (edit.kind === "crop") {
    return {
      kind: "crop",
      x: edit.x,
      y: edit.y,
      width: edit.width,
      height: edit.height,
    };
  }
  if (edit.kind === "rotate") {
    return {
      kind: "rotate",
      quarterTurns: edit.quarterTurns,
      flipHorizontal: edit.flipHorizontal,
      flipVertical: edit.flipVertical,
    };
  }
  if (edit.kind === "speed") {
    return { kind: "speed", factor: edit.factor };
  }
  if (edit.kind === "removeAudio") {
    if (!base.video) throw new Error("Remove audio is for video files.");
    return { kind: "removeAudio" };
  }
  return {
    kind: "compress",
    quality: edit.quality,
    maxHeight: edit.maxHeight,
    audioBitrate: edit.audioBitrate,
    audioOnly: !base.video,
  };
}

export function createWebMediaHost(doc: Doc): MediaHost {
  const entries = new Map<string, Entry>();
  const urls = new Set<string>();
  let originalRef = "";

  function track(bytes: Uint8Array, ext: string): { ref: string; entry: Entry } {
    const url = URL.createObjectURL(
      new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeFor(ext) }),
    );
    urls.add(url);
    const ref = createRef();
    const entry = { bytes, ext, url };
    entries.set(ref, entry);
    return { ref, entry };
  }

  function entryFor(ref: string): Entry {
    const entry = entries.get(ref);
    if (!entry) throw new Error("This working media is no longer available.");
    return entry;
  }

  async function persist(
    name: string,
    bytes: Uint8Array,
    kind: "image" | "media",
    ext: string,
  ): Promise<string> {
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], {
      type: mimeFor(ext),
    });
    const next = await addGeneratedDoc(name, blob, kind, ext);
    const { w, h } = get(deskMetrics);
    openDoc(next.id, w, h);
    return next.name;
  }

  async function snapshotFrom(
    bytes: Uint8Array,
    ext: string,
    media: { video?: boolean; audio?: boolean } = {},
  ): Promise<MediaSnapshot> {
    const { ref, entry } = track(bytes, ext);
    const probe = await probeMedia(entry.url, AUDIO_EXTENSIONS.has(ext));
    return {
      ref,
      ext,
      previewUrl: entry.url,
      info: buildInfo(ext, bytes, probe, media),
      bytes: bytes.length,
      previewKind: "direct",
    };
  }

  return {
    async open() {
      if (originalRef) {
        const existing = entries.get(originalRef);
        if (existing) {
          const probe = await probeMedia(
            existing.url,
            AUDIO_EXTENSIONS.has(existing.ext),
          );
          return {
            ref: originalRef,
            ext: existing.ext,
            previewUrl: existing.url,
            info: buildInfo(existing.ext, existing.bytes, probe),
            bytes: existing.bytes.length,
            previewKind: "direct",
          };
        }
      }
      const blob = await readDocBlob(doc);
      if (!blob) throw new Error("This media file could not be read.");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const ext = doc.ext.toLowerCase();
      const { ref, entry } = track(bytes, ext);
      const probe = await probeMedia(entry.url, AUDIO_EXTENSIONS.has(ext));
      originalRef = ref;
      return {
        ref,
        ext,
        previewUrl: entry.url,
        info: buildInfo(ext, bytes, probe),
        bytes: bytes.length,
        previewKind: "direct",
      };
    },

    previewUrl(ref) {
      return entries.get(ref)?.url ?? "";
    },

    async proxy(ref, options) {
      const entry = entryFor(ref);
      const output = await abortable(options, () =>
        makeProxy(entry.bytes, entry.ext, percentProgress(options?.onProgress)),
      );
      const tracked = track(output, "mp4");
      const probe = await probeMedia(tracked.entry.url, false);
      return {
        ref: tracked.ref,
        url: tracked.entry.url,
        bytes: output.length,
        width: probe.width,
        height: probe.height,
        frames: 0,
        duration: probe.duration,
        kind: "proxy",
      } satisfies MediaArtifact;
    },

    async waveform(ref, options): Promise<MediaWaveform> {
      const entry = entryFor(ref);
      throwIfAborted(options?.signal);
      const audio = AUDIO_EXTENSIONS.has(entry.ext)
        ? entry.bytes
        : await abortable(options, () =>
            extractWaveformAudio(
              entry.bytes,
              entry.ext,
              percentProgress(options?.onProgress),
            ),
          );
      throwIfAborted(options?.signal);
      const context = new AudioContext();
      try {
        const buffer = await context.decodeAudioData(
          audio.slice().buffer as ArrayBuffer,
        );
        const data = buffer.getChannelData(0);
        const buckets = 220;
        const step = Math.max(1, Math.floor(data.length / buckets));
        const peaks: [number, number][] = [];
        for (let bucket = 0; bucket < buckets; bucket += 1) {
          let peak = 0;
          const start = bucket * step;
          for (
            let index = start;
            index < Math.min(data.length, start + step);
            index += 1
          ) {
            peak = Math.max(peak, Math.abs(data[index]));
          }
          peaks.push([peak, peak]);
        }
        throwIfAborted(options?.signal);
        return { duration: buffer.duration, peaks };
      } finally {
        await context.close().catch(() => undefined);
      }
    },

    async filmstrip(ref, options) {
      const entry = entryFor(ref);
      const probe = await probeMedia(entry.url, false);
      const fps = probe.duration > 0 && probe.duration < 5 ? 5 : 1;
      const output = await abortable(options, () =>
        makeFilmstrip(
          entry.bytes,
          entry.ext,
          fps,
          percentProgress(options?.onProgress),
        ),
      );
      const tracked = track(output, "png");
      return {
        ref: tracked.ref,
        url: tracked.entry.url,
        bytes: output.length,
        width: 0,
        height: 0,
        frames: fps > 1 ? 5 : 0,
        duration: probe.duration,
        kind: "filmstrip",
      } satisfies MediaArtifact;
    },

    async applyEdit(ref, edit, options) {
      setEdited(doc.id, true);
      const entry = entryFor(ref);
      const info = buildInfo(entry.ext, entry.bytes, {
        duration: 0,
        width: 0,
        height: 0,
      });
      const baseProbe = await probeMedia(entry.url, AUDIO_EXTENSIONS.has(entry.ext));
      const base = buildInfo(entry.ext, entry.bytes, baseProbe);
      const output = await abortable(options, () =>
        editMedia(
          entry.bytes,
          entry.ext,
          toCoreEdit(edit, base.width ? base : info),
          percentProgress(options?.onProgress),
        ),
      );
      const outputExt = mediaOutputExtension(entry.ext);
      const suffix =
        edit.kind === "resize"
          ? (() => {
              const target = resizeTarget(base, edit);
              return `resized-${target.width}x${target.height}`;
            })()
          : edit.kind === "crop"
            ? `cropped-${edit.width}x${edit.height}`
            : edit.kind === "rotate"
              ? "rotated"
              : edit.kind === "speed"
                ? `speed-${edit.factor}x`
                : edit.kind === "removeAudio"
                  ? "no-audio"
                  : "compressed";
      const name = `${fileStem(doc.name)}-${suffix}.${outputExt}`;
      await persist(name, output, "media", outputExt);
      return snapshotFrom(output, outputExt, {
        video: base.video,
        audio: edit.kind === "removeAudio" ? false : base.audio,
      });
    },

    async trim(request: MediaTrimRequest, options): Promise<MediaTrimOutcome | null> {
      const entry = entryFor(request.source);
      throwIfAborted(options?.signal);
      const result = await abortable(options, () =>
        trimMedia(
          entry.bytes,
          entry.ext,
          request.start,
          request.end,
          request.format,
          percentProgress(options?.onProgress),
          { quality: request.quality, height: request.height, audio: request.audio },
        ),
      );
      const extension = result.extension;
      const suggested = request.suggestedName || `${fileStem(doc.name)}.${extension}`;
      // The engine may pick another container; keep the name's extension honest.
      const name = await persist(
        suggested.replace(/\.[^.]+$/, `.${extension}`),
        result.bytes,
        "media",
        extension,
      );
      const probeUrl = URL.createObjectURL(
        new Blob([result.bytes.slice().buffer as ArrayBuffer], {
          type: mimeFor(extension),
        }),
      );
      try {
        const probe = await probeMedia(
          probeUrl,
          AUDIO_EXTENSIONS.has(extension),
        );
        return {
          name,
          bytes: result.bytes.length,
          duration: probe.duration,
          width: probe.width,
          height: probe.height,
        };
      } finally {
        URL.revokeObjectURL(probeUrl);
      }
    },

    async extractFrame(ref, time, suggestedName): Promise<MediaActionResult | null> {
      const entry = entryFor(ref);
      const format = /\.jpe?g$/i.test(suggestedName) ? "jpg" : "png";
      const output = await extractFrame(entry.bytes, entry.ext, time, format);
      const name = await persist(
        suggestedName || `${fileStem(doc.name)}-frame.${format}`,
        output,
        "image",
        format,
      );
      return { name, bytes: output.length };
    },

    async extractAudio(ref, format, suggestedName, options): Promise<MediaActionResult | null> {
      const entry = entryFor(ref);
      const output = await extractAudio(
        entry.bytes,
        entry.ext,
        format as "m4a" | "mp3" | "wav",
        options?.range,
      );
      const name = await persist(
        suggestedName || `${fileStem(doc.name)}-audio.${format}`,
        output,
        "media",
        format,
      );
      return { name, bytes: output.length };
    },

    async convert(ref, format, suggestedName, options): Promise<MediaActionResult | null> {
      const entry = entryFor(ref);
      const output = await convertMedia(
        entry.bytes,
        entry.ext,
        format as "mp4" | "webm" | "mp3" | "wav" | "gif",
        options?.range,
      );
      const extension = format === "gif" ? "gif" : format;
      const name = await persist(
        suggestedName || `${fileStem(doc.name)}-converted.${extension}`,
        output,
        "media",
        extension,
      );
      return { name, bytes: output.length };
    },

    async saveCopy(ref, suggestedName) {
      const entry = entryFor(ref);
      downloadBytes(entry.bytes, suggestedName, mimeFor(entry.ext));
      showToast("Saved a copy. The original stays untouched.");
      return { name: suggestedName, bytes: entry.bytes.length };
    },

    notify(message) {
      showToast(message);
    },

    dispose() {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
      entries.clear();
    },

    get capabilities() {
      return {
        proxy: true,
        waveform: true,
        filmstrip: true,
        nativeSave: false,
      };
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
  };
}
