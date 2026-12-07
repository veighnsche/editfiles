import type {
  MediaEdit,
  MediaInfo,
  Peak,
  TrimAudio,
  TrimFormat,
  TrimQuality,
} from "../../media/media";
import type { WorkspaceMenuItem } from "../contracts";

export type {
  CropRect,
  HistoryEntry,
  MediaEdit,
  MediaInfo,
  MediaTool,
  Peak,
  TrimAudio,
  TrimFormat,
  TrimQuality,
  TrimSettings,
} from "../../media/media";

/**
 * A media document shared by the native and browser workspaces. Only the
 * opaque `id` is required; platform hosts own the file handle behind it.
 */
export interface MediaDoc {
  id: string;
  name: string;
  ext: string;
  size: number | string;
  detail?: string;
}

/**
 * Open media or a working copy produced by an edit. The `ref` is opaque to the
 * workspace: native hosts use paths, browser hosts use in-memory handles.
 */
export interface MediaSnapshot {
  ref: string;
  /** Working extension, used for suggested names and trim formats. */
  ext: string;
  /** Playable URL, ready to feed a video or audio element. */
  previewUrl: string;
  info: MediaInfo;
  bytes: number;
  previewKind: "direct" | "proxy";
}

/** A cached preview derivative such as a proxy or filmstrip. */
export interface MediaArtifact {
  ref: string;
  url: string;
  bytes: number;
  width: number;
  height: number;
  frames: number;
  duration: number;
  kind: string;
}

export interface MediaWaveform {
  duration: number;
  peaks: Peak[];
}

export interface MediaProcessOptions {
  signal?: AbortSignal;
  /** Progress from 0 to 100, or null when the engine cannot estimate it. */
  onProgress?: (percent: number | null) => void;
  /** Only this part of the source (the In/Out range), in seconds. */
  range?: { start: number; end: number };
}

export interface MediaTrimRequest {
  /** Opaque source ref. */
  source: string;
  start: number;
  end: number;
  mode: "copy" | "accurate";
  format: TrimFormat;
  height: number | null;
  quality: TrimQuality;
  audio: TrimAudio;
  suggestedName: string;
}

export interface MediaTrimOutcome {
  name: string;
  bytes: number;
  duration: number;
  width: number;
  height: number;
}

export interface MediaActionResult {
  name: string;
  bytes: number;
}

export interface MediaLimits {
  maxBytes?: number;
}

export interface MediaCapabilities {
  proxy?: boolean;
  waveform?: boolean;
  filmstrip?: boolean;
  nativeSave?: boolean;
}

/**
 * Platform adapter for the shared media workspace. Large media never crosses
 * the boundary as bytes: the workspace passes opaque refs and receives URLs.
 */
export interface MediaHost {
  /** Inspect the document and prepare its first preview. */
  open(): Promise<MediaSnapshot>;
  /** Resolve a playable URL for a ref returned by this host. */
  previewUrl(ref: string): string;
  proxy(ref: string, options?: MediaProcessOptions): Promise<MediaArtifact>;
  waveform(ref: string, options?: MediaProcessOptions): Promise<MediaWaveform>;
  filmstrip(ref: string, options?: MediaProcessOptions): Promise<MediaArtifact>;
  applyEdit(
    ref: string,
    edit: MediaEdit,
    options?: MediaProcessOptions,
  ): Promise<MediaSnapshot>;
  /** Ask the host where to write the trimmed copy, then write it. */
  trim(
    request: MediaTrimRequest,
    options?: MediaProcessOptions,
  ): Promise<MediaTrimOutcome | null>;
  extractFrame(
    ref: string,
    time: number,
    suggestedName: string,
    options?: MediaProcessOptions,
  ): Promise<MediaActionResult | null>;
  extractAudio(
    ref: string,
    format: string,
    suggestedName: string,
    options?: MediaProcessOptions,
  ): Promise<MediaActionResult | null>;
  convert(
    ref: string,
    format: string,
    suggestedName: string,
    options?: MediaProcessOptions,
  ): Promise<MediaActionResult | null>;
  saveCopy(ref: string, suggestedName: string): Promise<MediaActionResult | null>;
  notify(message: string): void;
  /** Release preview URLs, cancel jobs and clear platform caches. */
  dispose(): void | Promise<void>;
  cleanCache?(): Promise<void>;
  /** Show a context menu for the preview and timeline. Without it the shell's menu shows. */
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
  limits?: MediaLimits;
  capabilities?: MediaCapabilities;
}
