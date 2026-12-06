import { mkdir, readdir, rename, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../build", import.meta.url));
const staging = fileURLToPath(new URL("../.cloudflare-engines", import.meta.url));
const limit = 25 * 1024 * 1024;

async function walk(directory, files = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) await walk(full, files);
    else files.push(full);
  }
  return files;
}

for (const file of await walk(root)) {
  if ((await stat(file)).size <= limit) continue;
  const path = relative(root, file).split(sep).join("/");
  const target = join(staging, path);
  await mkdir(join(target, ".."), { recursive: true });
  await rename(file, target);
  console.log(`Staged ${path} for R2 (larger than 25 MiB).`);
}
