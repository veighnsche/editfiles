import init, { generateQrPng, generateQrSvg } from "./qr-core/core_qr.js";
import { createWasmLoader } from "./wasm";

const load = createWasmLoader("desk-assets/qr-core/core_qr_bg.wasm", (url) =>
  init({ module_or_path: url }),
);

export async function qrPng(text: string, size: number): Promise<Uint8Array> {
  await load();
  return generateQrPng(text, size);
}

export async function qrSvg(text: string, size: number): Promise<string> {
  await load();
  return generateQrSvg(text, size);
}
