/** Images, Video & audio, or Text & spreadsheets ("data"). */
export type BatchKind = "images" | "media" | "data";

export interface BatchItem {
  /** Opaque platform handle (native path or web item id). */
  ref: string;
  name: string;
  bytes: number;
  kind: "image" | "media" | "data";
}

export interface BatchDestination {
  label: string;
  ref: string;
}

export type BatchImageOperation = "resize" | "convert" | "rotate" | "strip";
export type BatchMediaOperation = "compress" | "resize" | "rotate" | "speed" | "convert";
/** Text & spreadsheets: one change for every file (docs/REDESIGN.md 9.5). */
export type DataBatchOperation = "utf8" | "lf" | "crlf" | "trim" | "remove-empty" | "pretty-json" | "csv-tsv" | "to-json" | "to-xlsx";

export interface DataBatchSettings {
  operation: DataBatchOperation;
}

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
  /** Rotate: clockwise quarter turns (0 to 3), then the flips. */
  quarterTurns: number;
  flipH: boolean;
  flipV: boolean;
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
  data: DataBatchSettings;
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
  /** Where the output is: a native path, or "doc:<id>" for a file added to Files. */
  output?: string | null;
  /** Nothing to change (already UTF-8, no empty rows): no file was written. */
  skipped?: boolean;
  /** What changed, such as "14 line endings to LF". */
  message?: string;
}

export interface BatchHost {
  resolveRefs(refs: string[]): Promise<BatchItem[]>;
  pickFiles(kind: BatchKind | null): Promise<BatchItem[]>;
  scanFolder(kind: BatchKind | null): Promise<{
    items: BatchItem[];
    truncated: boolean;
    skipped: number;
    /** Supported files left out because they are over their kind's cap. */
    tooLarge?: number;
  }>;
  /** Where outputs go until another folder is chosen: next to the originals, or Files. */
  defaultDestination(): BatchDestination;
  chooseDestination(): Promise<BatchDestination | null>;
  /** Web: files already in EditFiles that can join the queue ("doc:<id>" refs). */
  listStored?(kind: BatchKind | null): Promise<BatchItem[]>;
  /** Next steps for written files. */
  revealLabel?: string;
  openOutput?(outcome: BatchOutcome): Promise<void>;
  revealOutput?(outcome: BatchOutcome): Promise<void>;
  revealAll?(outcomes: BatchOutcome[]): Promise<void>;
  downloadOutput?(outcome: BatchOutcome): Promise<void>;
  downloadAll?(outcomes: BatchOutcome[]): Promise<void>;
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
