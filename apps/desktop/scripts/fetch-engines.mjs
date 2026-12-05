// Copies the bundled engines into src-tauri/resources/bin before a release build.
// Dev builds keep using the system tools.
import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync, realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const targetDir = path.join(desktop, "src-tauri", "resources", "bin");
const exe = process.platform === "win32" ? ".exe" : "";

await mkdir(targetDir, { recursive: true });

const ffmpeg = (await import("ffmpeg-static")).default;

if (!ffmpeg || !existsSync(ffmpeg)) {
  throw new Error("ffmpeg-static did not install a binary. Reinstall dependencies.");
}

// Media inspection now uses ffmpeg itself, so no separate ffprobe is bundled.
await rm(path.join(targetDir, "ffprobe"), { force: true });
await rm(path.join(targetDir, "ffprobe.exe"), { force: true });

await copyFile(ffmpeg, path.join(targetDir, `ffmpeg${exe}`));
if (process.platform !== "win32") {
  await chmod(path.join(targetDir, `ffmpeg${exe}`), 0o755);
}

const typstTarget = path.join(targetDir, `typst${exe}`);
if (!existsSync(typstTarget)) {
  let copied = false;
  try {
    const lookup = process.platform === "win32" ? "where" : "which";
    const found = execFileSync(lookup, ["typst"], { encoding: "utf8" })
      .trim()
      .split(/\r?\n/)[0];
    if (found) {
      await copyFile(realpathSync(found), typstTarget);
      copied = true;
    }
  } catch {
    // Not installed locally; download the matching release below.
  }

  if (!copied) {
    await downloadTypst(typstTarget);
  }
}

if (process.platform !== "win32") {
  await chmod(typstTarget, 0o755);
}

if (process.platform === "darwin") {
  if (process.arch !== "arm64") {
    throw new Error("EditFiles macOS release builds must run on Apple silicon.");
  }
  for (const file of [path.join(targetDir, "ffmpeg"), typstTarget]) {
    const arches = execFileSync("lipo", ["-archs", file], { encoding: "utf8" }).trim();
    if (!arches.split(/\s+/).includes("arm64")) {
      throw new Error(`${path.basename(file)} is not arm64 (${arches}). Reinstall the engine.`);
    }
  }
}

console.log(`Engines ready in ${targetDir}`);

async function downloadTypst(destination) {
  const version = "0.15.1";
  const triples = {
    "darwin-arm64": "aarch64-apple-darwin",
    "darwin-x64": "x86_64-apple-darwin",
    "win32-x64": "x86_64-pc-windows-msvc",
    "linux-x64": "x86_64-unknown-linux-musl",
  };
  const triple = triples[`${process.platform}-${process.arch}`];
  if (!triple) {
    throw new Error(
      `No Typst download is configured for ${process.platform}-${process.arch}. Install Typst on PATH.`,
    );
  }

  const windows = process.platform === "win32";
  const archiveExtension = windows ? "zip" : "tar.xz";
  const url = `https://github.com/typst/typst/releases/download/v${version}/typst-${triple}.${archiveExtension}`;
  const work = path.join(targetDir, ".typst-download");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const archive = path.join(work, `typst.${archiveExtension}`);

  console.log(`Typst not found locally; downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Typst download failed (${response.status}). Install Typst on PATH.`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(archive));

  execFileSync("tar", ["-xf", archive, "-C", work], { stdio: "inherit" });
  const files = await readdir(work, { recursive: true, withFileTypes: true });
  const match = files.find(
    (entry) => entry.isFile() && entry.name === `typst${exe}`,
  );
  if (!match) {
    throw new Error("The Typst download did not contain the expected binary.");
  }
  await copyFile(path.join(match.parentPath ?? work, match.name), destination);
  await rm(work, { recursive: true, force: true });
}
