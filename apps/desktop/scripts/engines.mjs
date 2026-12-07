// Shared engine layout for the web desk (docs/LARGE_FILES_PLAN.md Phase 4E).
//
// Every WASM engine lives under an immutable, content-addressed directory:
//
//   /desk-assets/engines/<hash>/<name>/<file>
//
// <hash> is the first 12 hex characters of SHA-256 over the engine's files (name and
// bytes, sorted). Bumping a dependency therefore changes the URL, which is what lets the
// Worker serve the files with `immutable` caching.
//
// `manifest.json` in the same tree is the app's map from an engine name to its current
// hash and file list. The staging step turns it into `worker/engine-paths.json`.

import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const desktop = fileURLToPath(new URL("..", import.meta.url));
export const ENGINE_ROOT = join(desktop, "static", "desk-assets", "engines");
export const ENGINE_MANIFEST = join(ENGINE_ROOT, "manifest.json");
/** Files above this size cannot be served by Cloudflare's static asset handler. */
export const ENGINE_LIMIT = 25 * 1024 * 1024;

/** The engines the desk loads lazily. Paths inside `name` stay the same in every version. */
export const ENGINES = [
  {
    name: "media-core",
    source: join(desktop, "node_modules", "@ffmpeg", "core", "dist", "esm"),
    files: ["ffmpeg-core.js", "ffmpeg-core.wasm"],
    // Un-versioned copies left behind by earlier builds.
    legacy: [join(desktop, "static", "desk-assets", "media-core")],
  },
  {
    name: "typst-core",
    source: join(desktop, "node_modules", "@myriaddreamin", "typst-ts-web-compiler", "pkg"),
    files: ["typst_ts_web_compiler_bg.wasm"],
    legacy: [join(desktop, "static", "desk-assets", "typst-core", "typst_ts_web_compiler_bg.wasm")],
  },
  {
    // Both the EH and MVP bundles are engine assets. EH is primary; MVP is the fallback for
    // browsers without WASM exception handling. Keeping both under one hash means a version
    // bump invalidates both URLs together.
    name: "duckdb",
    source: join(desktop, "node_modules", "@duckdb", "duckdb-wasm", "dist"),
    files: [
      "duckdb-mvp.wasm",
      "duckdb-browser-mvp.worker.js",
      "duckdb-eh.wasm",
      "duckdb-browser-eh.worker.js",
    ],
    legacy: [join(desktop, "static", "desk-assets", "duckdb")],
  },
];

export function engineHash(files) {
  const digest = createHash("sha256");
  for (const { name, bytes } of [...files].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    digest.update(name);
    digest.update("\0");
    digest.update(bytes);
  }
  return digest.digest("hex").slice(0, 12);
}

export async function readEngineManifest() {
  try {
    return JSON.parse(await readFile(ENGINE_MANIFEST, "utf8"));
  } catch {
    return { engines: {} };
  }
}

async function writeEngineManifest(engines) {
  const sorted = Object.fromEntries(Object.entries(engines).sort(([a], [b]) => (a < b ? -1 : 1)));
  await mkdir(ENGINE_ROOT, { recursive: true });
  // The tree is generated. Keep the WASM copies out of git but allow the small manifest to be
  // committed, so the app can import it (and `pnpm check` works on a fresh clone). The root
  // ignore file is outside this phase's lane, hence a self-contained rule here.
  await writeFile(join(ENGINE_ROOT, ".gitignore"), "*\n!manifest.json\n");
  await writeFile(ENGINE_MANIFEST, `${JSON.stringify({ engines: sorted }, null, 2)}\n`);
}

/** Remove older hash directories for one engine after a version bump. */
async function pruneEngines(name, keepHash) {
  let entries;
  try {
    entries = await readdir(ENGINE_ROOT, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === keepHash) continue;
    await rm(join(ENGINE_ROOT, entry.name, name), { recursive: true, force: true });
  }
}

/**
 * Copy one engine into its hashed directory and record it in `manifest.json`.
 * Existing files of the right size are left alone, so `dev` starts stay fast.
 */
export async function stageEngine(engine) {
  const bytes = await Promise.all(
    engine.files.map(async (file) => ({
      name: file,
      bytes: await readFile(join(engine.source, file)),
    })),
  );
  const hash = engineHash(bytes);
  const target = join(ENGINE_ROOT, hash, engine.name);
  await mkdir(target, { recursive: true });

  for (const { name, bytes: content } of bytes) {
    const destination = join(target, name);
    try {
      const existing = await stat(destination);
      if (existing.size === content.byteLength) continue;
    } catch {
      // Copy below.
    }
    await copyFile(join(engine.source, name), destination);
  }

  const manifest = await readEngineManifest();
  manifest.engines[engine.name] = { hash, files: [...engine.files].sort() };
  await writeEngineManifest(manifest.engines);
  await pruneEngines(engine.name, hash);

  // Remove the pre-4E copies so they cannot reach `build` and be staged twice.
  for (const path of engine.legacy ?? []) {
    await rm(path, { recursive: true, force: true });
  }

  console.log(`Staged ${engine.name} at engines/${hash}/${engine.name} (${engine.files.length} files).`);
  return hash;
}

/** The public URL for one engine file. */
export function engineUrl(name, file, hash) {
  return `/desk-assets/engines/${hash}/${name}/${file}`;
}

/** Old un-versioned URL -> current hashed URL, for clients that predate the manifest. */
export function engineAliases(manifest) {
  const aliases = {};
  for (const [name, engine] of Object.entries(manifest.engines ?? {})) {
    for (const file of engine.files) {
      aliases[`/desk-assets/${name}/${file}`] = engineUrl(name, file, engine.hash);
    }
  }
  return aliases;
}
