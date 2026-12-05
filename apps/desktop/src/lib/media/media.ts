export type MediaInfo = {
  duration: number;
  start: number;
  bytes: number;
  rotation: number;
  format: string;
  container: string;
  detail: string;
  width: number;
  height: number;
  audio: boolean;
  video: boolean;
  fps: number;
  frames: number;
  videoCodec: string;
  audioCodec: string;
  audioChannels: number;
  audioRate: number;
};

export type Peak = [number, number];
export type MediaPeaks = { duration: number; buckets: Peak[] };
export type MediaArtifact = {
  path: string;
  bytes: number;
  width: number;
  height: number;
  frames: number;
  duration: number;
  kind: string;
};
export type MediaProgress = {
  job: string;
  stage: string;
  percent: number | null;
  index?: number;
  total?: number;
  label?: string;
};

export type MediaTool =
  | "trim"
  | "crop"
  | "resize"
  | "rotate"
  | "speed"
  | "compress"
  | "audio"
  | "frame"
  | "gif"
  | "format";

export type CropRect = { x: number; y: number; width: number; height: number };

export type MediaEdit =
  | { kind: "crop"; x: number; y: number; width: number; height: number }
  | {
      kind: "resize";
      width: number | null;
      height: number | null;
      percent: number | null;
      preserveAspect: boolean;
      allowUpscale: boolean;
    }
  | {
      kind: "rotate";
      quarterTurns: number;
      flipHorizontal: boolean;
      flipVertical: boolean;
    }
  | { kind: "speed"; factor: number }
  | {
      kind: "compress";
      quality: TrimQuality;
      maxHeight: number | null;
      audioBitrate: number | null;
    };

export type MediaEditResult = {
  path: string;
  bytes: number;
  info: MediaInfo;
  audioCopied: boolean;
};

export type BatchOperation =
  | {
      kind: "compress";
      quality: TrimQuality;
      maxHeight: number | null;
      audioBitrate: number | null;
    }
  | {
      kind: "resize";
      width: number | null;
      height: number | null;
      percent: number | null;
      preserveAspect: boolean;
      allowUpscale: boolean;
    }
  | {
      kind: "rotate";
      quarterTurns: number;
      flipHorizontal: boolean;
      flipVertical: boolean;
    }
  | { kind: "speed"; factor: number }
  | { kind: "convert"; format: string };

export type BatchItemResult = {
  source: string;
  destination: string | null;
  bytes: number;
  width: number;
  height: number;
  duration: number;
  error: string | null;
};

export type BatchResult = {
  items: BatchItemResult[];
  canceled: boolean;
};

export type SessionVersion = {
  path: string;
  info: MediaInfo;
  bytes: number;
  label: string;
  peaks: Peak[] | null;
  filmstripUrl: string;
  filmstripFrames: number;
  proxyPath: string | null;
  previewKind: "direct" | "proxy";
};

export type SessionSnapshot = {
  versionIndex: number;
  inPoint: number;
  outPoint: number;
};
export type TrimMode = "copy" | "accurate";
export type TrimFormat = "source" | "mp4" | "mov" | "webm" | "m4a" | "mp3" | "wav";
export type TrimQuality = "better" | "balanced" | "smaller";
export type TrimAudio = "keep" | "aac" | "remove";
export type TrimHeight = "source" | "1080" | "720" | "480";

export type TrimSettings = {
  mode: TrimMode;
  format: TrimFormat;
  height: TrimHeight;
  quality: TrimQuality;
  audio: TrimAudio;
};

export type TrimRequest = {
  source: string;
  destination: string;
  start: number;
  end: number;
  mode: TrimMode;
  format: TrimFormat;
  height: number | null;
  quality: TrimQuality;
  audio: TrimAudio;
};

export type TrimResult = {
  path: string;
  bytes: number;
  duration: number;
  width: number;
  height: number;
};

export type HistoryEntry = {
  id: number;
  label: string;
  undoable?: boolean;
};

export type MediaStatus = {
  size: string;
  duration: string;
  selection: string;
  zoom: number;
  saved: string;
  mode: string;
};

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Precise media timecode: MM:SS.mmm, or H:MM:SS.mmm past an hour. */
export function formatTimecode(seconds: number, withMilliseconds = true): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const totalMilliseconds = Math.round(safe * 1000);
  const milliseconds = totalMilliseconds % 1000;
  const totalSeconds = Math.floor(totalMilliseconds / 1000);
  const secs = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const base =
    hours > 0
      ? `${hours}:${pad(minutes)}:${pad(secs)}`
      : `${pad(minutes)}:${pad(secs)}`;
  return withMilliseconds ? `${base}.${String(milliseconds).padStart(3, "0")}` : base;
}

export function formatRuler(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const total = Math.round(safe);
  const secs = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

export function formatDuration(seconds: number): string {
  return formatTimecode(seconds, false);
}

export function parseTimecode(input: string): number | null {
  const text = input.trim();
  if (!text) return null;
  if (!text.includes(":")) {
    const seconds = Number(text);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }
  const parts = text.split(":");
  if (parts.length > 3) return null;
  let total = 0;
  for (const part of parts) {
    const value = Number(part);
    if (!Number.isFinite(value) || value < 0) return null;
    total = total * 60 + value;
  }
  return total;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileStem(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

export function frameDuration(fps: number): number {
  return fps > 0 && Number.isFinite(fps) ? 1 / fps : 0.04;
}

export function snapToFrame(seconds: number, fps: number): number {
  if (!(fps > 0) || !Number.isFinite(fps)) return Math.round(seconds * 1000) / 1000;
  return Math.round(seconds * fps) / fps;
}

export function canPlayDirect(info: MediaInfo, extension: string): boolean {
  const ext = extension.toLowerCase();
  if (info.video) {
    if (!["mp4", "mov", "m4v", "webm"].includes(ext)) return false;
    const codec = info.videoCodec.toLowerCase();
    if (ext === "webm") return codec === "vp8" || codec === "vp9";
    return codec === "h264" || codec === "avc1";
  }
  if (info.audio) {
    if (!["mp3", "wav", "m4a", "aac", "aiff", "flac"].includes(ext)) return false;
    return [
      "mp3",
      "aac",
      "alac",
      "pcm_s16le",
      "pcm_s16be",
      "pcm_s24le",
      "flac",
    ].includes(info.audioCodec.toLowerCase());
  }
  return false;
}

export function defaultTrimFormat(info: MediaInfo): TrimFormat {
  return info.video ? "mp4" : "m4a";
}

export function extensionForFormat(format: TrimFormat, sourceExtension: string): string {
  return format === "source" ? sourceExtension : format;
}

export function formatLabel(format: string): string {
  const labels: Record<string, string> = {
    source: "Same as source",
    mp4: "MP4 · H.264",
    mov: "MOV · H.264",
    webm: "WebM · VP9",
    m4a: "M4A · AAC",
    mp3: "MP3",
    wav: "WAV",
  };
  return labels[format] ?? format.toUpperCase();
}

export function isAudioFormat(format: string): boolean {
  return format === "m4a" || format === "mp3" || format === "wav";
}

export function stageLabel(stage: string): string {
  const labels: Record<string, string> = {
    proxy: "Building preview",
    waveform: "Reading audio",
    filmstrip: "Building filmstrip",
    trim: "Writing copy",
  };
  return labels[stage] ?? "Working";
}

export function canStartBatch(
  busy: boolean,
  fileCount: number,
  destination: string,
): boolean {
  return !busy && fileCount > 0 && destination.trim().length > 0;
}

export function formatBatchSummary(
  items: BatchItemResult[],
  canceled: boolean,
): string {
  const written = items.filter((item) => !item.error).length;
  return canceled
    ? `Batch canceled after ${written} of ${items.length} files.`
    : `Batch finished: ${written} of ${items.length} files written.`;
}

export type HistoryState = {
  versionIndex: number;
  inPoint: number;
  outPoint: number;
  undoStack: SessionSnapshot[];
  redoStack: SessionSnapshot[];
};

export function recordHistoryTransition(
  state: HistoryState,
  next: SessionSnapshot,
): HistoryState {
  return {
    versionIndex: next.versionIndex,
    inPoint: next.inPoint,
    outPoint: next.outPoint,
    undoStack: [
      ...state.undoStack,
      {
        versionIndex: state.versionIndex,
        inPoint: state.inPoint,
        outPoint: state.outPoint,
      },
    ],
    redoStack: [],
  };
}

export function applyHistoryUndo(state: HistoryState): HistoryState | null {
  const previous = state.undoStack[state.undoStack.length - 1];
  if (!previous) return null;
  return {
    versionIndex: previous.versionIndex,
    inPoint: previous.inPoint,
    outPoint: previous.outPoint,
    undoStack: state.undoStack.slice(0, -1),
    redoStack: [
      ...state.redoStack,
      {
        versionIndex: state.versionIndex,
        inPoint: state.inPoint,
        outPoint: state.outPoint,
      },
    ],
  };
}

export function applyHistoryRedo(state: HistoryState): HistoryState | null {
  const next = state.redoStack[state.redoStack.length - 1];
  if (!next) return null;
  return {
    versionIndex: next.versionIndex,
    inPoint: next.inPoint,
    outPoint: next.outPoint,
    undoStack: [
      ...state.undoStack,
      {
        versionIndex: state.versionIndex,
        inPoint: state.inPoint,
        outPoint: state.outPoint,
      },
    ],
    redoStack: state.redoStack.slice(0, -1),
  };
}
