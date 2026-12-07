// Move every build file that Cloudflare's static asset handler cannot serve (over 25 MiB)
// into `.cloudflare-engines`, and record the exact list in `worker/engine-paths.json`.
//
// The Worker imports that list and routes only those paths to R2. There is no hard-coded
// engine path set: bumping an engine changes its hash, so the next build produces a new
// manifest. Run `node scripts/check-engines.mjs` afterwards to verify the two match.
//
// Run it once after a clean `pnpm build`. A second run finds nothing left to move, verifies
// the existing result and leaves it alone instead of wiping the staging folder.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ENGINE_LIMIT, ENGINE_MANIFEST, engineAliases } from "./engines.mjs";

const build = fileURLToPath(new URL("../build", import.meta.url));
const staging = fileURLToPath(new URL("../.cloudflare-engines", import.meta.url));
const workerManifest = fileURLToPath(new URL("../worker/engine-paths.json", import.meta.url));

async function walk(directory, files = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) await walk(full, files);
    else files.push(full);
  }
  return files;
}

function urlPath(file, root) {
  return `/${relative(root, file).split(sep).join("/")}`;
}

async function buildManifest() {
  // The copy scripts write this just before `vite build`, so the built copy is authoritative.
  for (const path of [join(build, "desk-assets", "engines", "manifest.json"), ENGINE_MANIFEST]) {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch {
      // Try the next location.
    }
  }
  console.warn("No engine manifest found; the worker will not rewrite the old engine URLs.");
  return { engines: {} };
}

async function stagedPaths() {
  return (await walk(staging)).map((file) => urlPath(file, staging)).sort();
}

async function verify(moved) {
  const staged = await stagedPaths();
  if (JSON.stringify(staged) !== JSON.stringify(moved)) {
    throw new Error(
      "worker/engine-paths.json does not match the staged files. Run a clean `pnpm build` first.",
    );
  }
}

const oversized = [];
for (const file of await walk(build)) {
  const info = await stat(file);
  if (info.size > ENGINE_LIMIT) oversized.push({ file, size: info.size });
}

if (oversized.length === 0) {
  // Already staged by an earlier run. Do not delete the files a deploy still needs.
  const manifest = JSON.parse(await readFile(workerManifest, "utf8"));
  await verify(manifest.paths);
  console.log("Nothing to stage: worker/engine-paths.json already matches .cloudflare-engines.");
} else {
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });

  const moved = [];
  let movedBytes = 0;
  for (const { file, size } of oversized) {
    const path = urlPath(file, build);
    const target = join(staging, path);
    await mkdir(join(target, ".."), { recursive: true });
    await rename(file, target);
    moved.push(path);
    movedBytes += size;
    console.log(`Staged ${path} for R2 (${(size / 1024 / 1024).toFixed(1)} MiB).`);
  }

  moved.sort();
  const manifest = {
    limit: ENGINE_LIMIT,
    paths: moved,
    aliases: engineAliases(await buildManifest()),
  };
  await writeFile(workerManifest, `${JSON.stringify(manifest, null, 2)}\n`);
  await verify(moved);

  console.log(
    `Staged ${moved.length} file(s), ${(movedBytes / 1024 / 1024).toFixed(1)} MiB, into .cloudflare-engines.`,
  );
  console.log("Wrote worker/engine-paths.json.");
}
