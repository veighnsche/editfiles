// Verify engine delivery after `pnpm build` and `node scripts/stage-cloudflare.mjs`.
//
//   node scripts/check-engines.mjs          compare the manifest with the staged files
//   node scripts/check-engines.mjs --serve  also exercise the Worker against R2 mocks
//
// This does not deploy anything and does not need wrangler.

import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { ENGINE_LIMIT, ENGINE_MANIFEST, engineHash } from "./engines.mjs";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const build = join(desktop, "build");
const staging = join(desktop, ".cloudflare-engines");
const workerManifestPath = join(desktop, "worker", "engine-paths.json");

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

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const manifest = JSON.parse(await readFile(workerManifestPath, "utf8"));
assert.ok(Array.isArray(manifest.paths), "worker/engine-paths.json has no paths array.");
assert.equal(new Set(manifest.paths).size, manifest.paths.length, "Duplicate paths in the manifest.");
assert.deepEqual(manifest.paths, [...manifest.paths].sort(), "Manifest paths are not sorted.");

for (const path of manifest.paths) {
  assert.ok(path.startsWith("/"), `Manifest path is not absolute: ${path}`);
  assert.ok(!path.includes("\\"), `Manifest path uses a backslash: ${path}`);
}

const staged = (await walk(staging)).map((file) => urlPath(file, staging)).sort();
assert.deepEqual(manifest.paths, staged, "worker/engine-paths.json does not match .cloudflare-engines.");

const oversized = [];
for (const file of await walk(build)) {
  const info = await stat(file);
  if (info.size > ENGINE_LIMIT) oversized.push(urlPath(file, build));
}
assert.deepEqual(oversized, [], `Build still contains files over 25 MiB: ${oversized.join(", ")}`);

for (const path of manifest.paths) {
  const info = await stat(join(staging, path));
  assert.ok(
    info.size > ENGINE_LIMIT,
    `${path} is in the manifest but is not larger than 25 MiB (${info.size} bytes).`,
  );
}

// Every hashed engine directory must agree with the hash recorded in manifest.json.
const engines = JSON.parse(await readFile(ENGINE_MANIFEST, "utf8")).engines ?? {};
assert.ok(Object.keys(engines).length > 0, "The engine manifest is empty. Run the copy scripts.");
let engineBytes = 0;
for (const [name, engine] of Object.entries(engines)) {
  const directory = join(ENGINE_MANIFEST, "..", engine.hash, name);
  const files = await Promise.all(
    engine.files.map(async (file) => {
      const path = join(directory, file);
      assert.ok(await exists(path), `Missing engine file ${engine.hash}/${name}/${file}`);
      const bytes = await readFile(path);
      engineBytes += bytes.byteLength;
      return { name: file, bytes };
    }),
  );
  assert.equal(engineHash(files), engine.hash, `Hash mismatch for ${name}.`);
}

// Every old URL maps to a file that exists either in the build or in staging.
for (const [from, to] of Object.entries(manifest.aliases ?? {})) {
  assert.ok(from.startsWith("/desk-assets/"), `Unexpected alias source ${from}.`);
  assert.ok(to.startsWith("/desk-assets/engines/"), `Alias target is not hashed: ${to}`);
  const target = join(build, to);
  assert.ok(
    (await exists(target)) || (await exists(join(staging, to))),
    `Alias target does not exist: ${to}`,
  );
}

const total = manifest.paths.reduce(async (sum, path) => (await sum) + (await stat(join(staging, path))).size, Promise.resolve(0));
console.log(
  `OK: ${manifest.paths.length} staged engine path(s), ${((await total) / 1024 / 1024).toFixed(1)} MiB; ` +
    `${Object.keys(engines).length} engine(s), ${(engineBytes / 1024 / 1024).toFixed(1)} MiB hashed.`,
);

if (process.argv.includes("--serve")) {
  await serveCheck();
}

async function serveCheck() {
  const worker = (await import("../worker/index.js")).default;
  const path = manifest.paths.find((entry) => entry.endsWith(".wasm"));
  assert.ok(path, "No staged WASM asset to serve.");

  const assetSize = (await stat(join(staging, path))).size;
  assert.ok(assetSize > 30 * 1024 * 1024, `Test asset is only ${assetSize} bytes.`);

  const env = {
    ASSETS: {
      async fetch() {
        return new Response("asset miss", { status: 404 });
      },
    },
    ENGINES: {
      async get(key) {
        const file = join(staging, key);
        if (!(await exists(file))) return null;
        return r2Object(file);
      },
      async head(key) {
        const file = join(staging, key);
        if (!(await exists(file))) return null;
        return r2Object(file, false);
      },
    },
  };

  const response = await worker.fetch(new Request(`https://editfiles.app${path}`), env);
  assert.equal(response.status, 200, "The staged asset was not served.");
  assert.equal(response.headers.get("content-type"), "application/wasm");
  assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(response.headers.get("content-length"), String(assetSize));
  const body = await response.arrayBuffer();
  assert.equal(body.byteLength, assetSize, "The served body was truncated.");

  const head = await worker.fetch(new Request(`https://editfiles.app${path}`, { method: "HEAD" }), env);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(assetSize));

  const legacy = Object.entries(manifest.aliases ?? {}).find(([, to]) => to === path);
  if (legacy) {
    const redirect = await worker.fetch(new Request(`https://editfiles.app${legacy[0]}`), env);
    assert.equal(redirect.status, 308, "The old engine URL did not redirect.");
    assert.equal(redirect.headers.get("location"), path);
  }

  // A version bump produces a new hash, so the old hashed URL is not routed to R2.
  const bumped = path.replace(/engines\/[0-9a-f]{12}\//, "engines/000000000000/");
  assert.notEqual(bumped, path);
  const missing = await worker.fetch(new Request(`https://editfiles.app${bumped}`), env);
  assert.equal(missing.status, 404, "A bumped engine hash was still served.");

  console.log(
    `OK: served ${path} (${(assetSize / 1024 / 1024).toFixed(1)} MiB), HEAD, legacy redirect and hash bump checked.`,
  );
}

async function r2Object(file, withBody = true) {
  const info = await stat(file);
  return {
    size: info.size,
    httpEtag: `"${info.size.toString(16)}"`,
    writeHttpMetadata(headers) {
      headers.set("content-type", "application/octet-stream");
    },
    body: withBody ? Readable.toWeb(createReadStream(file)) : null,
  };
}
