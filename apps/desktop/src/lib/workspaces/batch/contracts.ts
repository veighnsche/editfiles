export type BatchKind = "images" | "media";

export interface BatchItem {
  /** Opaque platform handle (native path or web item id). */
  ref: string;
  name: string;
  bytes: number;
  kind: "image" | "media";
}

export interface BatchDestination {
  label: string;
  ref: string;
}

export type BatchImageOperation = "resize" | "convert";
export type BatchMediaOperation = "compress" | "resize" | "rotate" | "speed" | "convert";
export type BatchMediaQuality = "smaller" | "balanced" | "better";

export interface ImageBatchSettings {
  operation: BatchImageOperation;
  resizeMode: "pixels" | "percent";
  width: number;
  height: number;
  percent: number;
  preserve: boolean;
  allowUpscale: boolean;
  format: string;
  quality: number;
}

export interface MediaBatchSettings {
  operation: BatchMediaOperation;
  quality: BatchMediaQuality;
  maxHeight: "source" | "1080" | "720" | "480";
  audioBitrate: number;
  resizeMode: "pixels" | "percent";
  width: number;
  height: number;
  percent: number;
  preserve: boolean;
  allowUpscale: boolean;
  quarterTurns: number;
  flipH: boolean;
  flipV: boolean;
  speed: number;
  format: string;
}

export interface BatchSettings {
  kind: BatchKind;
  destinationRef: string;
  images: ImageBatchSettings;
  media: MediaBatchSettings;
}

export interface BatchOutcome {
  /** Ref of the source item. */
  ref: string;
  source: string;
  destination: string | null;
  bytes: number;
  width: number;
  height: number;
  duration: number;
  error: string | null;
}

export interface BatchHost {
  resolveRefs(refs: string[]): Promise<BatchItem[]>;
  pickFiles(kind: BatchKind | null): Promise<BatchItem[]>;
  scanFolder(kind: BatchKind | null): Promise<{
    items: BatchItem[];
    truncated: boolean;
    skipped: number;
  }>;
  chooseDestination(): Promise<BatchDestination | null>;
  run(
    items: BatchItem[],
    settings: BatchSettings,
    options: {
      signal: AbortSignal;
      onProgress(percent: number | null, label: string, index: number, total: number): void;
    },
  ): Promise<{ results: BatchOutcome[]; canceled: boolean }>;
  notify(message: string): void;
  guardClose?(isBusy: () => boolean, notify: (message: string) => void): () => void;
}
