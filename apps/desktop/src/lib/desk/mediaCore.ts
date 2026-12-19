import type { FFmpeg, FFFSType } from "@ffmpeg/ffmpeg";
import { engineAsset } from "./wasm";
import { reportError, trackEvent } from "./telemetry";

export type MediaProgress = (progress: number) => void;

/**
 * A file the browser already holds. Passing the `Blob`/`File` lets WORKERFS read
 * it lazily from storage, so a large input never enters the WASM heap
 * (docs/LARGE_FILES_PLAN.md 2.1, 3.4). `Uint8Array` stays supported for callers
 * that already hold small bytes (batch conversion).
 */
export type MediaInput = Blob | Uint8Array;

/** The mount point for the lazily read input in the engine's file system. */
const INPUT_MOUNT = "/in";
/** Placeholder for the resolved input path in ffmpeg arguments. */
const INPUT = "@input";
const WORKERFS = "WORKERFS" as FFFSType;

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
        coreURL: engineAsset("media-core", "ffmpeg-core.js"),
        wasmURL: engineAsset("media-core", "ffmpeg-core.wasm"),
      });
      trackEvent("engine_load", "media");
      return ffmpeg;
    })().catch((error) => {
      engine = null;
      reportError(error, { subsystem: "media", operation: "load_ffmpeg", kind: "media" });
      throw error;
    });
  }
  return engine;
}

let queue: Promise<void> = Promise.resolve();

interface RunPass {
  args: string[];
  /** The part of the reported progress this pass covers, from 0 to 1. */
  from: number;
  to: number;
}

interface RunJob {
  input: MediaInput;
  inputName: string;
  passes: RunPass[];
  outputName: string;
  /** Extra engine files to remove afterwards, such as a GIF palette. */
  cleanup?: string[];
  onProgress?: MediaProgress;
}

function isBlob(input: MediaInput): input is Blob {
  return typeof Blob !== "undefined" && input instanceof Blob;
}

/** A `File` with the name the arguments use, so the mounted path is predictable. */
function asFile(blob: Blob, name: string): File {
  if (typeof File !== "undefined" && blob instanceof File && blob.name === name) return blob;
  return new File([blob], name, { type: blob.type });
}

/**
 * Mount the input with WORKERFS so the engine reads it from the `Blob` on
 * demand. Returns false when this engine has no WORKERFS, so the caller can
 * fall back to copying the bytes into MEMFS.
 */
async function mountInput(ffmpeg: FFmpeg, blob: Blob, name: string): Promise<boolean> {
  if (typeof ffmpeg.mount !== "function") return false;
  try {
    // FS.mount needs the mount point to exist. It may already be there from an
    // earlier run in this worker, so an "exists" failure is fine.
    await ffmpeg.createDir(INPUT_MOUNT).catch(() => undefined);
    const mounted = await ffmpeg.mount(WORKERFS, { files: [asFile(blob, name)] }, INPUT_MOUNT);
    return mounted !== false;
  } catch {
    // Leave nothing half mounted if the engine refused after creating the point.
    await ffmpeg.unmount(INPUT_MOUNT).catch(() => undefined);
    return false;
  }
}

async function executeRun(job: RunJob): Promise<Uint8Array> {
  const ffmpeg = await loadEngine();
  activeEngine = ffmpeg;
  activeLog = null;
  lastLog = "";
  let mounted = false;
  let inputPath = job.inputName;
  try {
    if (isBlob(job.input)) {
      mounted = await mountInput(ffmpeg, job.input, job.inputName);
      if (mounted) {
        inputPath = `${INPUT_MOUNT}/${job.inputName}`;
      } else {
        // Older engines without WORKERFS keep the old path. Only small inputs
        // reach this fallback in practice, because mediaHost refuses big ones.
        await ffmpeg.writeFile(job.inputName, new Uint8Array(await job.input.arrayBuffer()));
      }
    } else {
      // ffmpeg.wasm transfers the buffer to its worker, so keep the caller's
      // bytes usable for other queued operations (waveform, filmstrip, edits).
      await ffmpeg.writeFile(job.inputName, job.input.slice());
    }
    for (const pass of job.passes) {
      const args = pass.args.map((arg) => (arg === INPUT ? inputPath : arg));
      const onProgress = job.onProgress;
      activeProgress = onProgress
        ? (progress) => onProgress(pass.from + progress * (pass.to - pass.from))
        : null;
      const code = await ffmpeg.exec(args);
      if (code !== 0) {
        const error = new Error(lastLog || "The media operation failed.");
        reportError(error, { subsystem: "media", operation: "ffmpeg_exec", kind: "media", extra: { exitCode: code } });
        throw error;
      }
    }
    activeProgress = null;
    const data = await ffmpeg.readFile(job.outputName);
    if (typeof data === "string") throw new Error("The media engine returned invalid output.");
    return new Uint8Array(data);
  } finally {
    activeProgress = null;
    activeLog = null;
    if (mounted) {
      await ffmpeg.unmount(INPUT_MOUNT).catch(() => undefined);
      await ffmpeg.deleteDir(INPUT_MOUNT).catch(() => undefined);
    } else {
      await ffmpeg.deleteFile(job.inputName).catch(() => undefined);
    }
    await ffmpeg.deleteFile(job.outputName).catch(() => undefined);
    for (const name of job.cleanup ?? []) {
      await ffmpeg.deleteFile(name).catch(() => undefined);
    }
  }
}

export interface TrimOutputOptions {
  quality?: "better" | "balanced" | "smaller";
  /** Largest output height (1080, 720 or 480), or null to keep the source size. */
  height?: number | null;
  audio?: "keep" | "aac" | "remove";
}

export async function trimMedia(
  input: MediaInput,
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
    "-ss", start.toFixed(3), "-i", INPUT, "-t", duration.toFixed(3),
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
  input: MediaInput,
  inputExt: string,
  format: "m4a" | "mp3" | "wav",
  range?: { start: number; end: number },
): Promise<Uint8Array> {
  const args = ["-y", ...rangeArgs(range), "-i", INPUT, "-map", "0:a:0", "-vn"];
  if (format === "m4a") args.push("-c:a", "aac", "-b:a", "192k");
  if (format === "mp3") args.push("-c:a", "libmp3lame", "-q:a", "2");
  if (format === "wav") args.push("-c:a", "pcm_s16le");
  args.push(`output.${format}`);
  return run(input, `input.${inputExt}`, args, `output.${format}`);
}

export async function extractFrame(
  input: MediaInput,
  inputExt: string,
  time: number,
  format: "png" | "jpg" = "png",
): Promise<Uint8Array> {
  const output = `output.${format}`;
  const args = [
    "-y", "-ss", time.toFixed(3), "-i", INPUT,
    "-map", "0:v:0", "-frames:v", "1", ...(format === "jpg" ? ["-q:v", "2"] : []), output,
  ];
  return run(input, `input.${inputExt}`, args, output);
}

/** The filters both GIF passes share, so the palette matches the frames. */
function gifFilters(): string {
  return "fps=12,scale=640:-1:flags=lanczos";
}

/**
 * GIF export in two passes (docs/LARGE_FILES_PLAN.md 2.2, 3.4): `palettegen`
 * writes a palette PNG in MEMFS, then `paletteuse` applies it. Memory stays
 * flat because only the palette and the output live in the heap.
 */
export async function convertMedia(
  input: MediaInput,
  inputExt: string,
  format: "mp4" | "webm" | "mp3" | "wav" | "gif",
  range?: { start: number; end: number },
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const inputName = `input.${inputExt}`;
  const lead = ["-y", ...rangeArgs(range), "-i", INPUT];
  if (format === "gif") {
    return enqueue({
      input,
      inputName,
      passes: [
        {
          args: [
            "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            ...rangeArgs(range), "-i", INPUT,
            "-vf", `${gifFilters()},palettegen`,
            "palette.png",
          ],
          from: 0,
          to: 0.5,
        },
        {
          args: [
            "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            ...rangeArgs(range), "-i", INPUT, "-i", "palette.png",
            "-lavfi", `${gifFilters()}[x];[x][1:v]paletteuse`,
            "-loop", "0", "output.gif",
          ],
          from: 0.5,
          to: 1,
        },
      ],
      outputName: "output.gif",
      cleanup: ["palette.png"],
      onProgress,
    });
  }
  const args = [...lead];
  if (format === "mp4") {
    args.push("-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart");
  } else if (format === "webm") {
    args.push("-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-c:a", "libopus", "-b:a", "128k");
  } else if (format === "mp3") {
    args.push("-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-q:a", "2");
  } else {
    args.push("-map", "0:a:0", "-vn", "-c:a", "pcm_s16le");
  }
  args.push(`output.${format}`);
  return run(input, inputName, args, `output.${format}`, onProgress);
}

function run(
  input: MediaInput,
  inputName: string,
  args: string[],
  outputName: string,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  return enqueue({ input, inputName, passes: [{ args, from: 0, to: 1 }], outputName, onProgress });
}

function enqueue(job: RunJob): Promise<Uint8Array> {
  const task = queue.then(() => executeRun(job));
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
    // Terminating the worker throws away its MEMFS, including any palette and
    // partial output, so a cancelled job leaves nothing behind.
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
  input: MediaInput,
  inputExt: string,
  edit: MediaEdit,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const args = ["-y", "-i", INPUT];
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
  input: MediaInput,
  inputExt: string,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const args = [
    "-y", "-i", INPUT,
    "-vf", "scale='min(1280,iw)':-2",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart",
    "proxy.mp4",
  ];
  return run(input, `input.${inputExt}`, args, "proxy.mp4", onProgress);
}

export async function makeFilmstrip(
  input: MediaInput,
  inputExt: string,
  fps: number,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const args = [
    "-y", "-i", INPUT,
    "-vf", `fps=${fps.toFixed(3)},scale=160:-2,tile=5x1`,
    "-frames:v", "1", "filmstrip.png",
  ];
  return run(input, `input.${inputExt}`, args, "filmstrip.png", onProgress);
}

export async function extractWaveformAudio(
  input: MediaInput,
  inputExt: string,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const args = [
    "-y", "-i", INPUT,
    "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "8000", "-f", "wav", "waveform.wav",
  ];
  return run(input, `input.${inputExt}`, args, "waveform.wav", onProgress);
}
