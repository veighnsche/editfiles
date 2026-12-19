import { get } from "svelte/store";
import type { Doc } from "../../desk/types";
import { readDocBlob } from "../../desk/storage";
import { addGeneratedDoc, deskMetrics, openDoc } from "../../desk/state";
import { showToast } from "../../desk/ui";
import { openMenu } from "../../desk/menu";
import { setEdited } from "../../desk/edited";
import { trackEvent, wrapHostErrors } from "../../desk/telemetry";
import { operationLimit, tooLargeAtOpen, tooLargeForOperation } from "../../limits";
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

/** Enough of a WAV to find its `fmt ` chunk; never the whole file. */
const WAV_HEADER_BYTES = 64 * 1024;

/** Audio this small can be decoded straight; bigger audio goes through ffmpeg. */
const WAVEFORM_DIRECT_BYTES = 64 * 1024 * 1024;

/** The desktop app is the honest next step when the browser cannot process a file. */
const DESKTOP_NEXT_STEP = "Open it in the desktop app.";

const PROCESS_CAP = operationLimit("media.process", "web");
const OUTPUT_CAP = operationLimit("media.output", "web");
const GIF_CAP = operationLimit("media.gif", "web");

const ZERO_PCM = { channels: 0, rate: 0 };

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
  blob: Blob;
  ext: string;
  url: string;
  bytes: number;
  /** Duration from the element probe, when it is known. */
  duration: number;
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
  if (data.length < 44 || text(0) !== "RIFF" || text(8) !== "WAVE") return ZERO_PCM;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 12;
  while (at + 8 <= data.length) {
    const size = view.getUint32(at + 4, true);
    if (text(at) === "fmt " && at + 16 <= data.length) {
      return { channels: view.getUint16(at + 10, true), rate: view.getUint32(at + 12, true) };
    }
    at += 8 + size + (size % 2);
  }
  return ZERO_PCM;
}

/** Read only the WAV header, never the whole file. */
async function readWavFormat(blob: Blob): Promise<{ channels: number; rate: number }> {
  if (blob.size < 44) return ZERO_PCM;
  try {
    const end = Math.min(WAV_HEADER_BYTES, blob.size);
    const head = new Uint8Array(await blob.slice(0, end).arrayBuffer());
    return wavFormat(head);
  } catch {
    return ZERO_PCM;
  }
}

function buildInfo(
  ext: string,
  bytes: number,
  probe: Probe,
  pcm: { channels: number; rate: number } = ZERO_PCM,
  media: { video?: boolean; audio?: boolean } = {},
): MediaInfo {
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

function blobFor(bytes: Uint8Array, ext: string): Blob {
  // The engine hands back a fresh buffer, so skip a second copy when it owns
  // the whole of it. Only a sliced view needs one.
  const buffer =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? (bytes.buffer as ArrayBuffer)
      : (bytes.slice().buffer as ArrayBuffer);
  return new Blob([buffer], { type: mimeFor(ext) });
}

function downloadBlob(blob: Blob, name: string, mime: string) {
  const url = URL.createObjectURL(blob.type === mime ? blob : blob.slice(0, blob.size, mime));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

/**
 * Refuse an operation the browser cannot do before the engine loads
 * (docs/LARGE_FILES_PLAN.md 4.1, 4.2). A file that is too big to process still
 * opens and plays through its object URL.
 */
function assertProcessable(entry: Entry): void {
  if (PROCESS_CAP !== null && entry.bytes > PROCESS_CAP) {
    throw new Error(
      tooLargeAtOpen({
        kind: AUDIO_EXTENSIONS.has(entry.ext) ? "audio" : "video",
        size: entry.bytes,
        host: "web",
        cap: PROCESS_CAP,
        nextStep: DESKTOP_NEXT_STEP,
      }),
    );
  }
}

/** Refuse an output that cannot be stored before it becomes a document. */
function assertOutputSize(bytes: number): void {
  if (OUTPUT_CAP !== null && bytes > OUTPUT_CAP) {
    throw new Error(
      tooLargeForOperation({
        operation: "media.output",
        host: "web",
        nextStep: "Trim a smaller range, or use the desktop app.",
      }),
    );
  }
}

/** A GIF export has to fit the seconds cap before any frame is encoded. */
function assertGifRange(entry: Entry, range?: { start: number; end: number }): void {
  if (GIF_CAP === null) return;
  const seconds = range ? Math.max(0, range.end - range.start) : entry.duration;
  if (seconds > GIF_CAP) {
    throw new Error(
      tooLargeForOperation({
        operation: "media.gif",
        host: "web",
        nextStep: "Shorten the range before exporting.",
      }),
    );
  }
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

  function trackBlob(blob: Blob, ext: string): { ref: string; entry: Entry } {
    // The object URL wraps the stored blob; nothing is copied.
    const url = URL.createObjectURL(blob);
    urls.add(url);
    const ref = createRef();
    const entry: Entry = { blob, ext, url, bytes: blob.size, duration: 0 };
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
    blob: Blob,
    kind: "image" | "media",
    ext: string,
  ): Promise<string> {
    const next = await addGeneratedDoc(name, blob, kind, ext);
    const { w, h } = get(deskMetrics);
    openDoc(next.id, w, h);
    return next.name;
  }

  async function snapshotFrom(
    blob: Blob,
    ext: string,
    media: { video?: boolean; audio?: boolean } = {},
    pcm: { channels: number; rate: number } = ZERO_PCM,
  ): Promise<MediaSnapshot> {
    const { ref, entry } = trackBlob(blob, ext);
    const probe = await probeMedia(entry.url, AUDIO_EXTENSIONS.has(ext));
    entry.duration = probe.duration;
    return {
      ref,
      ext,
      previewUrl: entry.url,
      info: buildInfo(ext, blob.size, probe, pcm, media),
      bytes: blob.size,
      previewKind: "direct",
    };
  }

  return wrapHostErrors("media", {
    async open() {
      if (originalRef) {
        const existing = entries.get(originalRef);
        if (existing) {
          const probe = await probeMedia(
            existing.url,
            AUDIO_EXTENSIONS.has(existing.ext),
          );
          existing.duration = probe.duration;
          const pcm = existing.ext === "wav" ? await readWavFormat(existing.blob) : ZERO_PCM;
          return {
            ref: originalRef,
            ext: existing.ext,
            previewUrl: existing.url,
            info: buildInfo(existing.ext, existing.bytes, probe, pcm),
            bytes: existing.bytes,
            previewKind: "direct",
          };
        }
      }
      // Keep the stored Blob/File: a 3 GB video opens through its object URL
      // without ever entering the JS heap whole (docs/LARGE_FILES_PLAN.md 3.3).
      const blob = await readDocBlob(doc);
      if (!blob) throw new Error("This media file could not be read.");
      const ext = doc.ext.toLowerCase();
      const { ref, entry } = trackBlob(blob, ext);
      const probe = await probeMedia(entry.url, AUDIO_EXTENSIONS.has(ext));
      entry.duration = probe.duration;
      const pcm = ext === "wav" ? await readWavFormat(blob) : ZERO_PCM;
      originalRef = ref;
      return {
        ref,
        ext,
        previewUrl: entry.url,
        info: buildInfo(ext, blob.size, probe, pcm),
        bytes: blob.size,
        previewKind: "direct",
      };
    },

    previewUrl(ref) {
      return entries.get(ref)?.url ?? "";
    },

    async proxy(ref, options) {
      const entry = entryFor(ref);
      assertProcessable(entry);
      const output = await abortable(options, () =>
        makeProxy(entry.blob, entry.ext, percentProgress(options?.onProgress)),
      );
      const tracked = trackBlob(blobFor(output, "mp4"), "mp4");
      const probe = await probeMedia(tracked.entry.url, false);
      tracked.entry.duration = probe.duration;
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
      assertProcessable(entry);
      throwIfAborted(options?.signal);
      // Small audio decodes directly. Anything larger is reduced to a small
      // 8 kHz mono track by ffmpeg, so the whole file never becomes an
      // ArrayBuffer (docs/LARGE_FILES_PLAN.md 3.4).
      const direct = AUDIO_EXTENSIONS.has(entry.ext) && entry.bytes <= WAVEFORM_DIRECT_BYTES;
      const audio: Blob = direct
        ? entry.blob
        : blobFor(
            await abortable(options, () =>
              extractWaveformAudio(
                entry.blob,
                entry.ext,
                percentProgress(options?.onProgress),
              ),
            ),
            "wav",
          );
      throwIfAborted(options?.signal);
      const context = new AudioContext();
      try {
        const buffer = await context.decodeAudioData(
          (await audio.arrayBuffer()) as ArrayBuffer,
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
      assertProcessable(entry);
      const probe = await probeMedia(entry.url, false);
      const fps = probe.duration > 0 && probe.duration < 5 ? 5 : 1;
      const output = await abortable(options, () =>
        makeFilmstrip(
          entry.blob,
          entry.ext,
          fps,
          percentProgress(options?.onProgress),
        ),
      );
      const tracked = trackBlob(blobFor(output, "png"), "png");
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
      assertProcessable(entry);
      const info = buildInfo(entry.ext, entry.bytes, {
        duration: 0,
        width: 0,
        height: 0,
      });
      const baseProbe = await probeMedia(entry.url, AUDIO_EXTENSIONS.has(entry.ext));
      const base = buildInfo(entry.ext, entry.bytes, baseProbe);
      const output = await abortable(options, () =>
        editMedia(
          entry.blob,
          entry.ext,
          toCoreEdit(edit, base.width ? base : info),
          percentProgress(options?.onProgress),
        ),
      );
      const outputExt = mediaOutputExtension(entry.ext);
      assertOutputSize(output.length);
      const blob = blobFor(output, outputExt);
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
      await persist(name, blob, "media", outputExt);
      trackEvent("file_edit", `media:${edit.kind}`);
      return snapshotFrom(
        blob,
        outputExt,
        { video: base.video, audio: edit.kind === "removeAudio" ? false : base.audio },
        outputExt === "wav" ? wavFormat(output.subarray(0, WAV_HEADER_BYTES)) : ZERO_PCM,
      );
    },

    async trim(request: MediaTrimRequest, options): Promise<MediaTrimOutcome | null> {
      const entry = entryFor(request.source);
      throwIfAborted(options?.signal);
      assertProcessable(entry);
      const result = await abortable(options, () =>
        trimMedia(
          entry.blob,
          entry.ext,
          request.start,
          request.end,
          request.format,
          percentProgress(options?.onProgress),
          { quality: request.quality, height: request.height, audio: request.audio },
        ),
      );
      const extension = result.extension;
      assertOutputSize(result.bytes.length);
      const blob = blobFor(result.bytes, extension);
      const suggested = request.suggestedName || `${fileStem(doc.name)}.${extension}`;
      // The engine may pick another container; keep the name's extension honest.
      const name = await persist(
        suggested.replace(/\.[^.]+$/, `.${extension}`),
        blob,
        "media",
        extension,
      );
      trackEvent("file_edit", "media:trim");
      const probeUrl = URL.createObjectURL(blob);
      try {
        const probe = await probeMedia(
          probeUrl,
          AUDIO_EXTENSIONS.has(extension),
        );
        return {
          name,
          bytes: blob.size,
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
      assertProcessable(entry);
      const format = /\.jpe?g$/i.test(suggestedName) ? "jpg" : "png";
      const output = await extractFrame(entry.blob, entry.ext, time, format);
      assertOutputSize(output.length);
      const blob = blobFor(output, format);
      const name = await persist(
        suggestedName || `${fileStem(doc.name)}-frame.${format}`,
        blob,
        "image",
        format,
      );
      trackEvent("file_export", `media:frame_${format}`);
      return { name, bytes: blob.size };
    },

    async extractAudio(ref, format, suggestedName, options): Promise<MediaActionResult | null> {
      const entry = entryFor(ref);
      assertProcessable(entry);
      const output = await extractAudio(
        entry.blob,
        entry.ext,
        format as "m4a" | "mp3" | "wav",
        options?.range,
      );
      assertOutputSize(output.length);
      const blob = blobFor(output, format);
      const name = await persist(
        suggestedName || `${fileStem(doc.name)}-audio.${format}`,
        blob,
        "media",
        format,
      );
      trackEvent("file_convert", `${entry.ext}-to-${format}`);
      return { name, bytes: blob.size };
    },

    async convert(ref, format, suggestedName, options): Promise<MediaActionResult | null> {
      const entry = entryFor(ref);
      assertProcessable(entry);
      if (format === "gif") assertGifRange(entry, options?.range);
      const output = await convertMedia(
        entry.blob,
        entry.ext,
        format as "mp4" | "webm" | "mp3" | "wav" | "gif",
        options?.range,
        percentProgress(options?.onProgress),
      );
      const extension = format === "gif" ? "gif" : format;
      assertOutputSize(output.length);
      const blob = blobFor(output, extension);
      const name = await persist(
        suggestedName || `${fileStem(doc.name)}-converted.${extension}`,
        blob,
        "media",
        extension,
      );
      trackEvent("file_convert", `${entry.ext}-to-${extension}`);
      return { name, bytes: blob.size };
    },

    async saveCopy(ref, suggestedName) {
      const entry = entryFor(ref);
      downloadBlob(entry.blob, suggestedName, mimeFor(entry.ext));
      trackEvent("file_export", `media:${entry.ext}`);
      showToast("Saved a copy. The original stays untouched.");
      return { name: suggestedName, bytes: entry.bytes };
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
  }, { kind: doc.kind, ext: doc.ext });
}
