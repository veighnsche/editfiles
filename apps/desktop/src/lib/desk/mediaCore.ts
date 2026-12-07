import type { FFmpeg } from "@ffmpeg/ffmpeg";
import { wasmAssetUrl } from "./wasm";

export type MediaProgress = (progress: number) => void;

let engine: Promise<FFmpeg> | null = null;
let activeEngine: FFmpeg | null = null;
let activeProgress: MediaProgress | null = null;
let activeLog: ((message: string) => void) | null = null;
let lastLog = "";

async function loadEngine(): Promise<FFmpeg> {
  if (!engine) {
    engine = (async () => {
      const { FFmpeg } = await import("@ffmpeg/ffmpeg");
      const ffmpeg = new FFmpeg();
      activeEngine = ffmpeg;
      ffmpeg.on("log", ({ message }) => {
        lastLog = message;
        activeLog?.(message);
      });
      ffmpeg.on("progress", ({ progress }) => {
        activeProgress?.(Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0);
      });
      await ffmpeg.load({
        coreURL: wasmAssetUrl("desk-assets/media-core/ffmpeg-core.js"),
        wasmURL: wasmAssetUrl("desk-assets/media-core/ffmpeg-core.wasm"),
      });
      return ffmpeg;
    })().catch((error) => {
      engine = null;
      throw error;
    });
  }
  return engine;
}

let queue: Promise<void> = Promise.resolve();

async function executeRun(
  input: Uint8Array,
  inputName: string,
  args: string[],
  outputName: string,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const ffmpeg = await loadEngine();
  activeEngine = ffmpeg;
  activeProgress = onProgress ?? null;
  activeLog = null;
  lastLog = "";
  try {
    // ffmpeg.wasm transfers the buffer to its worker, so keep the caller's
    // bytes usable for other queued operations (waveform, filmstrip, edits).
    await ffmpeg.writeFile(inputName, input.slice());
    const code = await ffmpeg.exec(args);
    if (code !== 0) {
      throw new Error(lastLog || "The media operation failed.");
    }
    const data = await ffmpeg.readFile(outputName);
    if (typeof data === "string") throw new Error("The media engine returned invalid output.");
    const copy = new Uint8Array(data);
    return copy;
  } finally {
    activeProgress = null;
    activeLog = null;
    await ffmpeg.deleteFile(inputName).catch(() => undefined);
    await ffmpeg.deleteFile(outputName).catch(() => undefined);
  }
}

export interface TrimOutputOptions {
  quality?: "better" | "balanced" | "smaller";
  /** Largest output height (1080, 720 or 480), or null to keep the source size. */
  height?: number | null;
  audio?: "keep" | "aac" | "remove";
}

export async function trimMedia(
  input: Uint8Array,
  inputExt: string,
  start: number,
  end: number,
  format: string,
  onProgress?: MediaProgress,
  output: TrimOutputOptions = {},
): Promise<{ bytes: Uint8Array; extension: string }> {
  // The same steps as the Mac engine (media.rs trim): CRF, MP3 VBR level, audio bitrate.
  const quality = output.quality ?? "balanced";
  const pick = (better: string, balanced: string, smaller: string) =>
    quality === "better" ? better : quality === "smaller" ? smaller : balanced;
  const audioRate = pick("192k", "160k", "128k");
  const keepAudio = output.audio !== "remove";
  const outputExt = format === "source" ? inputExt : format;
  const inputName = `input.${inputExt}`;
  const outputName = `output.${outputExt}`;
  const duration = Math.max(0, end - start);
  const args = [
    "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
    "-ss", start.toFixed(3), "-i", inputName, "-t", duration.toFixed(3),
  ];
  if (format === "source") {
    args.push("-map", "0:v:0?", "-map", "0:a:0?", "-c", "copy", "-avoid_negative_ts", "make_zero");
  } else if (["m4a", "mp3", "wav"].includes(format)) {
    args.push("-map", "0:a:0", "-vn");
    if (format === "m4a") args.push("-c:a", "aac", "-b:a", audioRate);
    if (format === "mp3") args.push("-c:a", "libmp3lame", "-q:a", pick("0", "2", "4"));
    if (format === "wav") args.push("-c:a", "pcm_s16le");
  } else {
    args.push("-map", "0:v:0", "-map", "0:a:0?");
    const height = output.height;
    if (height) {
      const width = height === 1080 ? 1920 : height === 720 ? 1280 : 854;
      args.push("-vf", `scale=w=min(${width}\\,iw):h=min(${height}\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2`);
    } else if (format !== "webm") {
      args.push("-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2");
    }
    if (format === "webm") {
      args.push("-c:v", "libvpx-vp9", "-crf", pick("24", "30", "36"), "-b:v", "0");
      args.push(...(keepAudio ? ["-c:a", "libopus", "-b:a", audioRate] : ["-an"]));
    } else {
      args.push("-c:v", "libx264", "-preset", "medium", "-crf", pick("18", "23", "28"), "-pix_fmt", "yuv420p");
      args.push(...(keepAudio ? ["-c:a", "aac", "-b:a", audioRate] : ["-an"]), "-movflags", "+faststart");
    }
  }
  args.push(outputName);
  const bytes = await run(input, inputName, args, outputName, onProgress);
  return { bytes, extension: outputExt };
}

/** Input seeking for the In/Out range, before `-i`. */
function rangeArgs(range?: { start: number; end: number }): string[] {
  if (!range) return [];
  return ["-ss", range.start.toFixed(3), "-to", range.end.toFixed(3)];
}

export async function extractAudio(
  input: Uint8Array,
  inputExt: string,
  format: "m4a" | "mp3" | "wav",
  range?: { start: number; end: number },
): Promise<Uint8Array> {
  const args = ["-y", ...rangeArgs(range), "-i", `input.${inputExt}`, "-map", "0:a:0", "-vn"];
  if (format === "m4a") args.push("-c:a", "aac", "-b:a", "192k");
  if (format === "mp3") args.push("-c:a", "libmp3lame", "-q:a", "2");
  if (format === "wav") args.push("-c:a", "pcm_s16le");
  args.push(`output.${format}`);
  return run(input, `input.${inputExt}`, args, `output.${format}`);
}

export async function extractFrame(
  input: Uint8Array,
  inputExt: string,
  time: number,
  format: "png" | "jpg" = "png",
): Promise<Uint8Array> {
  const output = `output.${format}`;
  const args = [
    "-y", "-ss", time.toFixed(3), "-i", `input.${inputExt}`,
    "-map", "0:v:0", "-frames:v", "1", ...(format === "jpg" ? ["-q:v", "2"] : []), output,
  ];
  return run(input, `input.${inputExt}`, args, output);
}

export async function convertMedia(
  input: Uint8Array,
  inputExt: string,
  format: "mp4" | "webm" | "mp3" | "wav" | "gif",
  range?: { start: number; end: number },
): Promise<Uint8Array> {
  const args = ["-y", ...rangeArgs(range), "-i", `input.${inputExt}`];
  if (format === "mp4") {
    args.push("-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart");
  } else if (format === "webm") {
    args.push("-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-c:a", "libopus", "-b:a", "128k");
  } else if (format === "mp3") {
    args.push("-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-q:a", "2");
  } else if (format === "wav") {
    args.push("-map", "0:a:0", "-vn", "-c:a", "pcm_s16le");
  } else {
    args.push("-map", "0:v:0", "-vf", "fps=12,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse", "-loop", "0");
  }
  args.push(`output.${format}`);
  return run(input, `input.${inputExt}`, args, `output.${format}`);
}

function run(
  input: Uint8Array,
  inputName: string,
  args: string[],
  outputName: string,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const task = queue.then(() => executeRun(input, inputName, args, outputName, onProgress));
  queue = task.then(() => undefined, () => undefined);
  return task;
}

export function mediaOutputExtension(inputExt: string): string {
  return inputExt === "webm" ? "webm" : inputExt === "mkv" ? "mp4" : inputExt;
}

export function cancelMediaOperation(): void {
  activeProgress = null;
  activeLog = null;
  if (activeEngine) {
    activeEngine.terminate();
    activeEngine = null;
    engine = null;
  }
}

export interface MediaEdit {
  kind: "crop" | "resize" | "rotate" | "speed" | "compress" | "removeAudio";
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  quarterTurns?: number;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
  factor?: number;
  quality?: "smaller" | "balanced" | "better";
  maxHeight?: number | null;
  audioBitrate?: number | null;
  audioOnly?: boolean;
}

export async function editMedia(
  input: Uint8Array,
  inputExt: string,
  edit: MediaEdit,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const args = ["-y", "-i", `input.${inputExt}`];
  if (edit.kind === "crop") {
    args.push("-vf", `crop=${Math.round(edit.width ?? 1)}:${Math.round(edit.height ?? 1)}:${Math.round(edit.x ?? 0)}:${Math.round(edit.y ?? 0)}`);
  } else if (edit.kind === "resize") {
    args.push("-vf", `scale=${Math.round(edit.width ?? 1)}:${Math.round(edit.height ?? 1)}`);
  } else if (edit.kind === "rotate") {
    const filters: string[] = [];
    const quarter = ((edit.quarterTurns ?? 0) % 4 + 4) % 4;
    if (quarter === 1) filters.push("transpose=clock");
    if (quarter === 2) filters.push("transpose=clock,transpose=clock");
    if (quarter === 3) filters.push("transpose=cclock");
    if (edit.flipHorizontal) filters.push("hflip");
    if (edit.flipVertical) filters.push("vflip");
    if (filters.length) args.push("-vf", filters.join(","));
  } else if (edit.kind === "removeAudio") {
    // Drop the audio; the video stream is copied as it is.
    args.push("-map", "0:v:0", "-an", "-c:v", "copy");
  } else if (edit.kind === "speed") {
    const factor = Math.min(4, Math.max(0.25, edit.factor ?? 1));
    let atempo = factor;
    const audioFilters: string[] = [];
    while (atempo > 2) { audioFilters.push("atempo=2"); atempo /= 2; }
    while (atempo < 0.5) { audioFilters.push("atempo=0.5"); atempo /= 0.5; }
    audioFilters.push(`atempo=${atempo.toFixed(4)}`);
    if (edit.audioOnly) {
      args.push("-af", audioFilters.join(","), "-vn");
    } else {
      args.push("-filter_complex", `[0:v]setpts=PTS/${factor.toFixed(4)}[v];[0:a]${audioFilters.join(",")}[a]`, "-map", "[v]", "-map", "[a]");
    }
  } else {
    const crf = edit.quality === "smaller" ? "28" : edit.quality === "better" ? "20" : "24";
    if (edit.audioOnly) {
      args.push("-vn");
      if (inputExt === "wav") args.push("-c:a", "pcm_s16le");
      else if (inputExt === "m4a" || inputExt === "mp4") args.push("-c:a", "aac", "-b:a", `${edit.audioBitrate ?? 128}k`);
      else args.push("-c:a", "libmp3lame", "-b:a", `${edit.audioBitrate ?? 128}k`);
    } else {
      if (edit.maxHeight && edit.maxHeight > 0) {
        args.push("-vf", `scale=-2:'min(${Math.round(edit.maxHeight)},ih)'`);
      }
      args.push("-c:v", "libx264", "-crf", crf, "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", `${edit.audioBitrate ?? 128}k`, "-movflags", "+faststart");
    }
  }
  const outputExt = inputExt === "webm" ? "webm" : inputExt === "mkv" ? "mp4" : inputExt;
  args.push(`output.${outputExt}`);
  return run(input, `input.${inputExt}`, args, `output.${outputExt}`, onProgress);
}

export async function makeProxy(
  input: Uint8Array,
  inputExt: string,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const args = [
    "-y", "-i", `input.${inputExt}`,
    "-vf", "scale='min(1280,iw)':-2",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart",
    "proxy.mp4",
  ];
  return run(input, `input.${inputExt}`, args, "proxy.mp4", onProgress);
}

export async function makeFilmstrip(
  input: Uint8Array,
  inputExt: string,
  fps: number,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const args = [
    "-y", "-i", `input.${inputExt}`,
    "-vf", `fps=${fps.toFixed(3)},scale=160:-2,tile=5x1`,
    "-frames:v", "1", "filmstrip.png",
  ];
  return run(input, `input.${inputExt}`, args, "filmstrip.png", onProgress);
}

export async function extractWaveformAudio(
  input: Uint8Array,
  inputExt: string,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const args = [
    "-y", "-i", `input.${inputExt}`,
    "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "8000", "-f", "wav", "waveform.wav",
  ];
  return run(input, `input.${inputExt}`, args, "waveform.wav", onProgress);
}
