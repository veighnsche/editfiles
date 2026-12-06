import type { FFmpeg } from "@ffmpeg/ffmpeg";
import { wasmAssetUrl } from "./wasm";

export type MediaProgress = (progress: number) => void;

let engine: Promise<FFmpeg> | null = null;
let activeProgress: MediaProgress | null = null;
let activeLog: ((message: string) => void) | null = null;
let lastLog = "";

async function loadEngine(): Promise<FFmpeg> {
  if (!engine) {
    engine = (async () => {
      const { FFmpeg } = await import("@ffmpeg/ffmpeg");
      const ffmpeg = new FFmpeg();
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

function extension(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "bin";
}

async function run(
  input: Uint8Array,
  inputName: string,
  args: string[],
  outputName: string,
  onProgress?: MediaProgress,
): Promise<Uint8Array> {
  const ffmpeg = await loadEngine();
  activeProgress = onProgress ?? null;
  activeLog = null;
  lastLog = "";
  try {
    await ffmpeg.writeFile(inputName, input);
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

export async function trimMedia(
  input: Uint8Array,
  inputExt: string,
  start: number,
  end: number,
  format: string,
  onProgress?: MediaProgress,
): Promise<{ bytes: Uint8Array; extension: string }> {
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
    if (format === "m4a") args.push("-c:a", "aac", "-b:a", "192k");
    if (format === "mp3") args.push("-c:a", "libmp3lame", "-q:a", "2");
    if (format === "wav") args.push("-c:a", "pcm_s16le");
  } else {
    args.push("-map", "0:v:0", "-map", "0:a:0?");
    if (format === "webm") {
      args.push("-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-c:a", "libopus", "-b:a", "128k");
    } else {
      args.push("-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart");
    }
  }
  args.push(outputName);
  const bytes = await run(input, inputName, args, outputName, onProgress);
  return { bytes, extension: outputExt };
}

export async function extractAudio(
  input: Uint8Array,
  inputExt: string,
  format: "m4a" | "mp3" | "wav",
): Promise<Uint8Array> {
  const args = ["-y", "-i", `input.${inputExt}`, "-map", "0:a:0", "-vn"];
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
): Promise<Uint8Array> {
  const args = [
    "-y", "-ss", time.toFixed(3), "-i", `input.${inputExt}`,
    "-map", "0:v:0", "-frames:v", "1", "output.png",
  ];
  return run(input, `input.${inputExt}`, args, "output.png");
}

export async function convertMedia(
  input: Uint8Array,
  inputExt: string,
  format: "mp4" | "webm" | "mp3" | "wav" | "gif",
): Promise<Uint8Array> {
  const args = ["-y", "-i", `input.${inputExt}`];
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

export function mediaExtension(name: string): string {
  return extension(name);
}
