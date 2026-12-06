import init, { readDocumentText } from "./office-core/core_office.js";
import { createWasmLoader } from "./wasm";

const load = createWasmLoader("desk-assets/office-core/core_office_bg.wasm", (url) =>
  init({ module_or_path: url }),
);

export async function extractDocumentText(bytes: Uint8Array, extension: string): Promise<string> {
  await load();
  return readDocumentText(bytes, extension);
}
