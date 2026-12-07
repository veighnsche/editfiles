import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../build", import.meta.url));
const targets = [
  "desk-assets",
  "sw.js",
  "manifest.webmanifest",
  "_app/immutable/workers",
  "robots.txt",
  "sitemap.xml",
  "llms.txt",
  "404.html",
  "og",
];

for (const target of targets) {
  await rm(join(root, target), { recursive: true, force: true });
}

console.log("Removed web-only assets from the native build.");
