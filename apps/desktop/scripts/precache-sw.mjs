import { createHash } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../build", import.meta.url));
const swPath = join(root, "sw.js");

async function walk(directory, files = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) await walk(full, files);
    else files.push(full);
  }
  return files;
}

// Files for crawlers and link previews, not for the offline app.
const skip = new Set(["sw.js", "robots.txt", "sitemap.xml", "llms.txt", "404.html"]);
const entries = (await walk(root))
  .map((file) => relative(root, file).split(sep).join("/"))
  .filter((file) => !skip.has(file))
  .filter((file) => !file.startsWith("og/"))
  .filter((file) => !file.startsWith("desk-assets/media-core/"))
  .filter((file) => !file.startsWith("desk-assets/typst-core/"))
  .filter((file) => !file.startsWith("desk-assets/duckdb/"))
  .sort();

const precache = entries.map((file) => `/${file}`);
const digest = createHash("sha256");
for (const file of entries) {
  digest.update(file);
  digest.update(await readFile(join(root, file)));
}
const hash = digest.digest("hex").slice(0, 12);
const targets = [swPath, join(root, "..", ".svelte-kit", "output", "client", "sw.js")];
for (const target of targets) {
  try {
    const source = await readFile(target, "utf8");
    const output = source
      .replace(/const CACHE = "editfiles-desk-[^"]+";/, `const CACHE = "editfiles-desk-${hash}";`)
      .replace(/const PRECACHE = \[[\s\S]*?\];/, `const PRECACHE = ${JSON.stringify(precache, null, 2)};`);
    await writeFile(target, output);
  } catch {
    // A target that does not exist for this build is ignored.
  }
}
const bytes = precache.reduce(async (total, path) => (await total) + (await stat(join(root, path))).size, Promise.resolve(0));
console.log(`Precached ${precache.length} files (${((await bytes) / 1024 / 1024).toFixed(1)} MB) in ${hash}`);
