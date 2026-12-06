import { copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const source = join(desktop, "node_modules", "libarchive.js", "dist");
const target = join(desktop, "static", "desk-assets", "archive-core", "libarchive");

await copyFile(join(source, "worker-bundle.js"), join(target, "worker-bundle.js"));
await copyFile(join(source, "libarchive.wasm"), join(target, "libarchive.wasm"));
console.log("Copied libarchive.js worker assets.");
