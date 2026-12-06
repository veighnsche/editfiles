export type GeneratorMode = "invoice" | "receipt" | "quote" | "resume" | "qr" | "vcard";

export interface GeneratorQrPreview {
  url: string;
  bytes: number;
}

export interface GeneratorHost {
  renderDocument(mode: GeneratorMode, data: string): Promise<{ bytes: Uint8Array; engine?: string }>;
  renderQrPreview(text: string, size: number): Promise<GeneratorQrPreview>;
  saveQr(
    text: string,
    format: "png" | "svg",
    size: number,
    suggestedName: string,
  ): Promise<string>;
  saveBytes(name: string, bytes: Uint8Array): Promise<string>;
  notify(message: string): void;
  dispose?(): void;
}
