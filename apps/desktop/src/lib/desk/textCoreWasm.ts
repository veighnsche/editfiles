import init, { decodeTextBytes as wasmDecodeText } from "./text-core/core_text.js";
import { createWasmLoader } from "./wasm";

const load = createWasmLoader("desk-assets/text-core/core_text_bg.wasm", (url) =>
  init({ module_or_path: url }),
);

export async function decodeTextBytes(bytes: Uint8Array): Promise<string> {
  await load();
  return wasmDecodeText(bytes);
}
