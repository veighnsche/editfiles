import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const source = join(desktop, "node_modules", "@myriaddreamin", "typst-ts-web-compiler", "pkg", "typst_ts_web_compiler_bg.wasm");
const target = join(desktop, "static", "desk-assets", "typst-core");
await mkdir(target, { recursive: true });
await copyFile(source, join(target, "typst_ts_web_compiler_bg.wasm"));
console.log("Copied the Typst compiler WASM.");
