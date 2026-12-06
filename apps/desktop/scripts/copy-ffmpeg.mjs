import { copyFile, mkdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const source = join(desktop, "node_modules", "@ffmpeg", "core", "dist", "esm");
const target = join(desktop, "static", "desk-assets", "media-core");
await mkdir(target, { recursive: true });

for (const file of ["ffmpeg-core.js", "ffmpeg-core.wasm"]) {
  const destination = join(target, file);
  try {
    const existing = await stat(destination);
    if (existing.size > 0) continue;
  } catch {
    // Copy below.
  }
  await copyFile(join(source, file), destination);
}
console.log("Copied the ffmpeg WASM core.");
