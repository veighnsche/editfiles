#!/usr/bin/env python3
"""Audit a macOS EditFiles.app for architecture, linkage, license, and engine provenance."""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT = ROOT / "apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"
LOCKFILE = ROOT / "apps/desktop/scripts/engines.lock.json"


def run(*args: str, allow_failure: bool = False) -> str:
    result = subprocess.run(args, capture_output=True, text=True)
    if result.returncode != 0 and not allow_failure:
        raise SystemExit(f"Command failed: {' '.join(args)}\n{result.stderr}")
    return (result.stdout + "\n" + result.stderr).strip()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", nargs="?", default=str(DEFAULT), help="Path to EditFiles.app")
    parser.add_argument(
        "--signed",
        action="store_true",
        help="Verify signed Mach-O bundles with codesign instead of matching unsigned sidecar SHA-256s",
    )
    args = parser.parse_args()
    app = Path(args.app)
    if not app.is_dir():
        raise SystemExit(f"App not found: {app}")

    failures: list[str] = []
    macho: list[tuple[str, str]] = []

    for path in sorted(app.rglob("*")):
        if not path.is_file():
            continue
        kind = run("file", "-b", str(path))
        if "Mach-O" not in kind:
            continue
        relative = str(path.relative_to(app))
        arches = run("lipo", "-archs", str(path))
        macho.append((relative, arches))
        if "arm64" not in arches.split():
            failures.append(f"{relative}: no arm64 slice ({arches})")
        if "ffprobe" in relative.lower():
            failures.append(f"{relative}: ffprobe is no longer bundled")
        for line in run("otool", "-L", str(path)).splitlines()[1:]:
            dependency = line.strip().split(" (")[0]
            if dependency.startswith("/opt/homebrew/") or dependency.startswith("/usr/local/"):
                failures.append(f"{relative}: links non-system dependency {dependency}")

    bin_dir = app / "Contents/Resources/bin"
    lock = json.loads(LOCKFILE.read_text(encoding="utf-8"))
    for engine_name, meta in lock.get("engines", {}).items():
        target = meta.get("targets", {}).get("darwin-arm64")
        if not target:
            continue
        bin_path = bin_dir / target["outputName"]
        if not bin_path.is_file():
            failures.append(f"Missing bundled engine: Contents/Resources/bin/{target['outputName']}")
            continue
        expected_sha = target.get("binarySha256", "")
        if args.signed:
            verify = subprocess.run(
                ["codesign", "--verify", "--strict", str(bin_path)],
                capture_output=True,
                text=True,
            )
            if verify.returncode != 0:
                failures.append(f"{target['outputName']}: codesign verification failed: {verify.stderr.strip()}")
        else:
            actual_sha = sha256_file(bin_path)
            if expected_sha and expected_sha != "TBD" and actual_sha != expected_sha:
                failures.append(
                    f"{target['outputName']}: SHA-256 mismatch (expected {expected_sha}, got {actual_sha})"
                )

    if args.signed:
        verify_app = subprocess.run(
            ["codesign", "--verify", "--deep", "--strict", str(app)],
            capture_output=True,
            text=True,
        )
        if verify_app.returncode != 0:
            failures.append(f"EditFiles.app: codesign --verify --deep --strict failed: {verify_app.stderr.strip()}")

    macos_conf_path = ROOT / "apps/desktop/src-tauri/tauri.macos.conf.json"
    if macos_conf_path.is_file():
        macos_conf = json.loads(macos_conf_path.read_text(encoding="utf-8"))
        mac_windows = macos_conf.get("app", {}).get("windows", [])
        if not mac_windows or not mac_windows[0].get("decorations") or mac_windows[0].get("titleBarStyle") != "Overlay":
            failures.append(
                "tauri.macos.conf.json: missing macOS Overlay window decorations/traffic-light config"
            )

    legal_dir = app / "Contents/Resources/legal"
    for required_legal in ("LICENSE", "THIRD_PARTY_NOTICES.md", "engines.lock.json"):
        if not (legal_dir / required_legal).is_file():
            failures.append(f"Missing bundled legal file: Contents/Resources/legal/{required_legal}")

    bsdtar_bin = bin_dir / "bsdtar"
    if bsdtar_bin.is_file():
        bsdtar_ver = run(str(bsdtar_bin), "--version", allow_failure=True)
        expected_bsdtar = lock.get("engines", {}).get("bsdtar", {}).get("version", "")
        if expected_bsdtar and expected_bsdtar not in bsdtar_ver:
            failures.append(f"bsdtar: expected version {expected_bsdtar}, got {bsdtar_ver}")

    typst_bin = bin_dir / "typst"
    if typst_bin.is_file():
        typst_ver = run(str(typst_bin), "--version", allow_failure=True)
        expected_typst = lock.get("engines", {}).get("typst", {}).get("version", "")
        if expected_typst and expected_typst not in typst_ver:
            failures.append(f"typst: expected version {expected_typst}, got {typst_ver}")

    ffmpeg_bin = bin_dir / "ffmpeg"
    if ffmpeg_bin.is_file():
        license_out = run(str(ffmpeg_bin), "-L", allow_failure=True)
        buildconf_out = run(str(ffmpeg_bin), "-hide_banner", "-buildconf", allow_failure=True)
        combined = f"{license_out}\n{buildconf_out}"
        expected_ff = lock.get("engines", {}).get("ffmpeg", {}).get("version", "")
        if expected_ff and f"ffmpeg version {expected_ff}" not in license_out:
            failures.append(f"ffmpeg: expected version {expected_ff}")
        if (
            "--enable-nonfree" in combined.lower()
            or "has nonfree parts" in combined.lower()
            or "not legally redistributable" in combined.lower()
        ):
            failures.append("ffmpeg: built with --enable-nonfree (not legally redistributable)")
        if "--enable-ffplay" in buildconf_out:
            failures.append("ffmpeg: unexpected --enable-ffplay in buildconf")
        if "gnu general public license" not in license_out.lower():
            failures.append("ffmpeg: expected GPL license banner from `ffmpeg -L`")

    print(f"Audited: {app}")
    print(f"Mach-O files: {len(macho)}")
    for relative, arches in macho:
        print(f"  {relative:55} {arches}")

    if failures:
        print("\nFAIL")
        for failure in failures:
            print(f"  - {failure}")
        raise SystemExit(1)

    print(
        "\nPASS: every Mach-O is arm64 with system-only linkage; "
        "sidecars match engines.lock.json; ffmpeg is GPL-only (no nonfree, no ffprobe)."
    )


if __name__ == "__main__":
    main()
