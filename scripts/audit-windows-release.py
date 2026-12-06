#!/usr/bin/env python3
"""Audit bundled Windows x64 EditFiles sidecars for PE arch, license, and engines.lock.json hashes."""
from __future__ import annotations

import hashlib
import json
import struct
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BIN_DIR = ROOT / "apps/desktop/src-tauri/resources/bin"
LOCKFILE = ROOT / "apps/desktop/scripts/engines.lock.json"

IMAGE_FILE_MACHINE_AMD64 = 0x8664


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def pe_machine(path: Path) -> int:
    with path.open("rb") as f:
        dos = f.read(64)
        if len(dos) < 64 or dos[:2] != b"MZ":
            return 0
        pe_offset = struct.unpack_from("<I", dos, 60)[0]
        f.seek(pe_offset)
        pe = f.read(6)
        if len(pe) < 6 or pe[:4] != b"PE\x00\x00":
            return 0
        return struct.unpack_from("<H", pe, 4)[0]


def main() -> None:
    bin_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_BIN_DIR
    if not bin_dir.is_dir():
        raise SystemExit(f"Sidecar directory not found: {bin_dir}")

    failures: list[str] = []
    if (bin_dir / "ffprobe.exe").exists():
        failures.append("ffprobe.exe must not be bundled")

    lock = json.loads(LOCKFILE.read_text(encoding="utf-8"))
    for engine_name, meta in lock.get("engines", {}).items():
        target = meta.get("targets", {}).get("win32-x64")
        if not target:
            continue
        bin_path = bin_dir / target["outputName"]
        if not bin_path.is_file():
            failures.append(f"Missing bundled Windows engine: {target['outputName']}")
            continue
        machine = pe_machine(bin_path)
        if machine != IMAGE_FILE_MACHINE_AMD64:
            failures.append(
                f"{target['outputName']}: expected PE x64 (0x8664), got 0x{machine:04x}"
            )
        expected_sha = target.get("binarySha256", "")
        actual_sha = sha256_file(bin_path)
        if expected_sha and expected_sha != "TBD" and actual_sha != expected_sha:
            failures.append(
                f"{target['outputName']}: SHA-256 mismatch (expected {expected_sha}, got {actual_sha})"
            )

    legal_dir = bin_dir.parent / "legal"
    for required_legal in ("LICENSE", "THIRD_PARTY_NOTICES.md", "engines.lock.json"):
        if not (legal_dir / required_legal).is_file():
            failures.append(f"Missing staged legal file: {legal_dir / required_legal}")

    ffmpeg_bin = bin_dir / "ffmpeg.exe"
    if ffmpeg_bin.is_file() and sys.platform == "win32":
        lic = subprocess.run([str(ffmpeg_bin), "-L"], capture_output=True, text=True)
        cfg = subprocess.run(
            [str(ffmpeg_bin), "-hide_banner", "-buildconf"], capture_output=True, text=True
        )
        combined = f"{lic.stdout}\n{lic.stderr}\n{cfg.stdout}\n{cfg.stderr}"
        if (
            "--enable-nonfree" in combined.lower()
            or "has nonfree parts" in combined.lower()
            or "not legally redistributable" in combined.lower()
        ):
            failures.append("ffmpeg.exe: built with --enable-nonfree (not legally redistributable)")
        if "gnu general public license" not in f"{lic.stdout}\n{lic.stderr}".lower():
            failures.append("ffmpeg.exe: expected GPL license banner from `ffmpeg.exe -L`")

    if failures:
        print("FAIL")
        for failure in failures:
            print(f"  - {failure}")
        raise SystemExit(1)

    print("PASS: Windows x64 sidecars verified (PE x64, GPL-only ffmpeg, no ffprobe).")


if __name__ == "__main__":
    main()
