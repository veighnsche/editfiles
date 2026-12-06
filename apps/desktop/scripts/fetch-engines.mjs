// Fetches, builds (when uncached without a published URL), and verifies release
// sidecars declared in engines.lock.json, and stages legal notices into resources/legal.
// Never copies binaries from PATH.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const repoRoot = path.resolve(desktop, "..", "..");
const targetDir = path.join(desktop, "src-tauri", "resources", "bin");
const legalDir = path.join(desktop, "src-tauri", "resources", "legal");
const lockPath = path.join(here, "engines.lock.json");

const platformKey = `${process.platform}-${process.arch}`;
if (process.platform === "darwin" && process.arch !== "arm64") {
  throw new Error("EditFiles macOS release builds must run on Apple silicon (arm64).");
}

const lock = JSON.parse(await readFile(lockPath, "utf8"));
await mkdir(targetDir, { recursive: true });
await mkdir(legalDir, { recursive: true });

// Stage GPL-3.0 license, third-party notices, and engine manifest into bundle resources.
for (const [src, destName] of [
  [path.join(repoRoot, "LICENSE"), "LICENSE"],
  [path.join(repoRoot, "THIRD_PARTY_NOTICES.md"), "THIRD_PARTY_NOTICES.md"],
  [lockPath, "engines.lock.json"],
]) {
  if (!existsSync(src)) {
    throw new Error(`Required release legal/provenance file missing: ${src}`);
  }
  await copyFile(src, path.join(legalDir, destName));
}

// Media inspection uses ffmpeg itself; ffprobe must never be bundled.
await rm(path.join(targetDir, "ffprobe"), { force: true });
await rm(path.join(targetDir, "ffprobe.exe"), { force: true });

for (const [name, spec] of Object.entries(lock.engines)) {
  const target = spec.targets?.[platformKey];
  if (!target) {
    throw new Error(`No ${name} entry configured in engines.lock.json for ${platformKey}.`);
  }

  const dest = path.join(targetDir, target.outputName);
  const expectedBinSha =
    target.binarySha256 && target.binarySha256 !== "TBD" ? target.binarySha256 : "";

  if (existsSync(dest)) {
    const actualSha = await sha256File(dest);
    if (!expectedBinSha || actualSha === expectedBinSha) {
      console.log(`Verified cached ${target.outputName} (sha256=${actualSha})`);
    } else if (target.url) {
      console.log(`Cached ${target.outputName} hash mismatch; re-fetching pinned release...`);
      await fetchPinnedArchive(name, target, dest);
    } else {
      throw new Error(
        `Cached ${target.outputName} sha256 mismatch: expected ${expectedBinSha}, got ${actualSha}. Rebuild via ${spec.buildScript}.`,
      );
    }
  } else if (target.url) {
    await fetchPinnedArchive(name, target, dest);
  } else if (spec.buildScript) {
    const scriptPath = path.join(repoRoot, spec.buildScript);
    console.log(
      `${target.outputName} not present; building from pinned source via ${spec.buildScript}...`,
    );
    execFileSync("bash", [scriptPath, targetDir], { stdio: "inherit" });
  } else {
    throw new Error(`No download URL or build script configured for ${name} (${platformKey}).`);
  }

  if (process.platform !== "win32") {
    await chmod(dest, 0o755);
  }

  if (expectedBinSha) {
    const finalSha = await sha256File(dest);
    if (finalSha !== expectedBinSha) {
      throw new Error(
        `Pinned binary SHA-256 mismatch for ${target.outputName}: expected ${expectedBinSha}, got ${finalSha}.`,
      );
    }
  }

  if (process.platform === "darwin") {
    const arches = execFileSync("lipo", ["-archs", dest], { encoding: "utf8" }).trim();
    if (!arches.split(/\s+/).includes("arm64")) {
      throw new Error(`${target.outputName} is not arm64 (${arches}).`);
    }
    const deps = execFileSync("otool", ["-L", dest], { encoding: "utf8" });
    if (/\/opt\/homebrew\/|\/usr\/local\//.test(deps)) {
      throw new Error(`${target.outputName} links a non-system library:\n${deps}`);
    }
  }

  if (name === "ffmpeg") {
    const licRun = spawnSync(dest, ["-L"], { encoding: "utf8" });
    const lic = `${licRun.stdout ?? ""}\n${licRun.stderr ?? ""}`;
    if (/--enable-nonfree|has nonfree parts|not legally redistributable/i.test(lic)) {
      throw new Error("Refusing to bundle a nonfree FFmpeg binary.");
    }
    if (!/GNU General Public License/i.test(lic)) {
      throw new Error("Expected GPL license output from `ffmpeg -L`.");
    }
    if (!lic.includes(`ffmpeg version ${spec.version}`)) {
      throw new Error(`Expected ffmpeg version ${spec.version}, got:\n${lic.split("\n")[0]}`);
    }
  } else if (name === "bsdtar") {
    const ver = execFileSync(dest, ["--version"], { encoding: "utf8" });
    if (!ver.includes(spec.version)) {
      throw new Error(`Expected bsdtar/libarchive ${spec.version}, got: ${ver.trim()}`);
    }
  } else if (name === "typst") {
    const ver = execFileSync(dest, ["--version"], { encoding: "utf8" });
    if (!ver.includes(spec.version)) {
      throw new Error(`Expected typst ${spec.version}, got: ${ver.trim()}`);
    }
  }
}

console.log(`Verified engines and legal notices ready in ${targetDir}`);

async function fetchPinnedArchive(name, target, destination) {
  const work = path.join(targetDir, `.${name}-download`);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  try {
    const isZip = target.url.endsWith(".zip");
    const ext = isZip ? "zip" : "tar.xz";
    const archive = path.join(work, `${name}.${ext}`);
    console.log(`Downloading ${name} from ${target.url}`);
    const response = await fetch(target.url);
    if (!response.ok || !response.body) {
      throw new Error(`${name} download failed (${response.status}).`);
    }
    await pipeline(Readable.fromWeb(response.body), createWriteStream(archive));

    if (target.archiveSha256 && target.archiveSha256 !== "TBD") {
      const archiveSha = await sha256File(archive);
      if (archiveSha !== target.archiveSha256) {
        throw new Error(
          `${name} archive SHA-256 mismatch: expected ${target.archiveSha256}, got ${archiveSha}.`,
        );
      }
    }

    if (isZip && process.platform === "win32") {
      // Use PowerShell Expand-Archive on Windows so GNU tar in PATH cannot break .zip extraction.
      const escapedArchive = archive.replace(/'/g, "''");
      const escapedWork = work.replace(/'/g, "''");
      execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `Expand-Archive -LiteralPath '${escapedArchive}' -DestinationPath '${escapedWork}' -Force`,
        ],
        { stdio: "inherit" },
      );
    } else if (isZip) {
      execFileSync("unzip", ["-q", archive, "-d", work], { stdio: "inherit" });
    } else {
      execFileSync("tar", ["-xf", archive, "-C", work], { stdio: "inherit" });
    }

    const entries = await readdir(work, { recursive: true, withFileTypes: true });
    const match = entries.find((entry) => entry.isFile() && entry.name === target.outputName);
    if (!match) {
      throw new Error(`${name} archive did not contain ${target.outputName}.`);
    }
    await copyFile(path.join(match.parentPath ?? work, match.name), destination);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(filePath), hash);
  return hash.digest("hex");
}
