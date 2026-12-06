import type { ToastAction } from "../capabilities";
import type { TemplateMode, TemplateStorage } from "./templates";

export type GeneratorMode = TemplateMode;

export interface GeneratorQrPreview {
  url: string;
  bytes: number;
}

export interface GeneratorHost {
  /** "native" saves through a save panel; "web" adds outputs to Files. */
  surface: "native" | "web";
  renderDocument(mode: GeneratorMode, data: string): Promise<{ bytes: Uint8Array; engine?: string }>;
  renderQrPreview(text: string, size: number): Promise<GeneratorQrPreview>;
  saveQr(
    text: string,
    format: "png" | "svg",
    size: number,
    suggestedName: string,
  ): Promise<string>;
  saveBytes(name: string, bytes: Uint8Array): Promise<string>;
  /** Where drafts and number counters are kept. */
  storage?: TemplateStorage;
  /** The form holds work that was not written to a file yet. */
  setUnsaved?(unsaved: boolean): void;
  notify(message: string, actions?: ToastAction[]): void;
  dispose?(): void;
}
