import { copyFile, mkdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const source = join(desktop, "node_modules", "@duckdb", "duckdb-wasm", "dist");
const target = join(desktop, "static", "desk-assets", "duckdb");
await mkdir(target, { recursive: true });

// Ship the MVP and EH builds. `selectBundle` picks EH where WASM exception handling is
// available (the large-file path needs it) and falls back to MVP elsewhere.
const files = [
  "duckdb-mvp.wasm",
  "duckdb-browser-mvp.worker.js",
  "duckdb-eh.wasm",
  "duckdb-browser-eh.worker.js",
];

for (const file of files) {
  const destination = join(target, file);
  try {
    const existing = await stat(destination);
    if (existing.size > 0) continue;
  } catch {
    // Copy below.
  }
  await copyFile(join(source, file), destination);
}
console.log("Copied the DuckDB WASM bundle.");
