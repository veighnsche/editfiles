#!/usr/bin/env python3
"""Repeatable macOS release packager: DMG (via hdiutil), ZIP, Manual Test Kit ZIP, Source archive, and SHA256SUMS."""
from __future__ import annotations

import argparse
import hashlib
import lzma
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"
DIST = ROOT / "dist"
VERSION = os.environ.get("EDITFILES_RELEASE_VERSION", "1.0.0-unsigned")
DMG = DIST / f"EditFiles-{VERSION}-aarch64.dmg"
ZIP = DIST / f"EditFiles-{VERSION}-aarch64.zip"
KIT_ZIP = DIST / "EditFiles-Manual-Test-Kit.zip"
SOURCE_TAR = DIST / f"EditFiles-{VERSION}-source.tar.xz"
KIT_DIR = ROOT / "manual-test-kit"
SUMS = DIST / "SHA256SUMS"

SOURCE_OFFER_TEXT = f"""EditFiles {VERSION} — GPL-3.0 Corresponding Source Notice

EditFiles is free software distributed under the GNU General Public License,
version 3 or later (GPL-3.0-or-later). See LICENSE and THIRD_PARTY_NOTICES.md
in this image and inside EditFiles.app/Contents/Resources/legal/.

Corresponding source:
- Application source archive: EditFiles-{VERSION}-source.tar.xz (distributed
  alongside the release binaries and listed in SHA256SUMS).
- Bundled sidecar build recipes and pinned upstream source hashes:
  apps/desktop/scripts/engines.lock.json, scripts/build-ffmpeg.sh,
  scripts/build-libarchive.sh, and .github/workflows/engines.yml.
- Upstream GPL/LGPL codec & FFmpeg source bundle: engines-gpl-sources.tar.xz
  (produced by .github/workflows/engines.yml and distributed alongside
  published releases).
"""


def run(*args: str, cwd: Path | None = None) -> None:
    print("+", " ".join(args))
    result = subprocess.run(args, cwd=cwd, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"Command failed: {' '.join(args)}\n{result.stdout}\n{result.stderr}")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def dir_size(path: Path) -> int:
    return sum(entry.stat().st_size for entry in path.rglob("*") if entry.is_file() and not entry.is_symlink())


def ensure_clean_worktree(allow_dirty: bool) -> None:
    if allow_dirty or os.environ.get("EDITFILES_ALLOW_DIRTY") == "1":
        return
    proc = subprocess.run(
        ["git", "status", "--porcelain"],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise SystemExit(f"git status failed:\n{proc.stderr}")
    if proc.stdout.strip():
        raise SystemExit(
            "Refusing to package corresponding source from a dirty git worktree.\n"
            "Commit your changes first (or pass --allow-dirty for a local test build)."
        )


def build_source_archive(output: Path) -> None:
    print("+", f"git archive HEAD -> {output.name}")
    proc = subprocess.run(
        ["git", "archive", "--format=tar", f"--prefix=editfiles-{VERSION}/", "HEAD"],
        cwd=ROOT,
        capture_output=True,
    )
    if proc.returncode != 0:
        raise SystemExit(f"git archive failed:\n{proc.stderr.decode('utf-8', 'replace')}")
    with lzma.open(output, "wb", preset=6) as handle:
        handle.write(proc.stdout)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--signed",
        action="store_true",
        help="Audit the bundle as already code-signed",
    )
    parser.add_argument(
        "--allow-dirty",
        action="store_true",
        help="Allow packaging a source archive when the git worktree has uncommitted changes",
    )
    args = parser.parse_args()

    if not APP.is_dir():
        raise SystemExit(f"App bundle not found: {APP}. Build with `pnpm tauri build --bundles app` first.")

    ensure_clean_worktree(args.allow_dirty)

    audit_cmd = ["python3", str(ROOT / "scripts/audit-macos-release.py"), str(APP)]
    if args.signed:
        audit_cmd.append("--signed")
    run(*audit_cmd)
    run("python3", str(ROOT / "scripts/make-test-kit.py"))

    DIST.mkdir(parents=True, exist_ok=True)
    for target in (DMG, ZIP, KIT_ZIP, SOURCE_TAR):
        if target.exists():
            target.unlink()

    # Build ZIP with ditto to preserve bundle structure and permissions.
    # EditFiles.app/Contents/Resources/legal/ already contains LICENSE, THIRD_PARTY_NOTICES.md, and engines.lock.json.
    run("ditto", "-c", "-k", "--keepParent", str(APP), str(ZIP))

    # Build DMG with hdiutil directly (avoids Tauri Finder AppleScript DMG timeout).
    with tempfile.TemporaryDirectory(prefix="editfiles-dmg-") as stage_raw:
        stage = Path(stage_raw)
        run("ditto", str(APP), str(stage / "EditFiles.app"))
        (stage / "Applications").symlink_to("/Applications")
        shutil.copy2(ROOT / "LICENSE", stage / "LICENSE")
        shutil.copy2(ROOT / "THIRD_PARTY_NOTICES.md", stage / "THIRD_PARTY_NOTICES.md")
        (stage / "SOURCE_OFFER.txt").write_text(SOURCE_OFFER_TEXT)
        run(
            "hdiutil",
            "create",
            "-volname",
            "EditFiles",
            "-srcfolder",
            str(stage),
            "-ov",
            "-format",
            "UDZO",
            str(DMG),
        )

    # Package manual test kit ZIP and corresponding source archive.
    run("ditto", "-c", "-k", "--keepParent", str(KIT_DIR), str(KIT_ZIP))
    build_source_archive(SOURCE_TAR)

    artifacts = (DMG, ZIP, KIT_ZIP, SOURCE_TAR)
    lines = [f"{sha256(artifact)}  {artifact.name}" for artifact in artifacts]
    SUMS.write_text("\n".join(lines) + "\n")

    app_mib = dir_size(APP) / (1024 * 1024)
    print(f"\nApp bundle: {app_mib:.2f} MiB")
    for artifact in artifacts:
        mb = artifact.stat().st_size / 1_000_000
        print(f"  {artifact.name:34} {mb:6.2f} MB  {sha256(artifact)}")


if __name__ == "__main__":
    main()
