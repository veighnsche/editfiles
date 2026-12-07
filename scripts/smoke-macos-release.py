#!/usr/bin/env python3
"""Fixture-only smoke harness for the built macOS EditFiles.app and DMG."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"
VERSION = os.environ.get("EDITFILES_RELEASE_VERSION", "1.1.0-unsigned")
DMG = ROOT / f"dist/EditFiles-{VERSION}-aarch64.dmg"
FIXTURES = ROOT / "fixtures"


def run(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(args, capture_output=True, text=True)
    if check and result.returncode != 0:
        raise SystemExit(f"Command failed: {' '.join(args)}\n{result.stdout}\n{result.stderr}")
    return result


def verify_sidecars(app: Path) -> None:
    bin_dir = app / "Contents/Resources/bin"
    legal_dir = app / "Contents/Resources/legal"
    typst = bin_dir / "typst"
    ffmpeg = bin_dir / "ffmpeg"
    bsdtar = bin_dir / "bsdtar"
    assert typst.is_file(), f"Missing bundled typst: {typst}"
    assert ffmpeg.is_file(), f"Missing bundled ffmpeg: {ffmpeg}"
    assert bsdtar.is_file(), f"Missing bundled bsdtar: {bsdtar}"
    assert not (bin_dir / "ffprobe").exists(), "Unexpected ffprobe in bundle"
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md", "engines.lock.json"):
        assert (legal_dir / name).is_file(), f"Missing bundled legal file: {legal_dir / name}"

    with tempfile.TemporaryDirectory(prefix="editfiles-smoke-") as tmp_raw:
        tmp = Path(tmp_raw)
        # 1. Verify bundled Typst compiles real invoice PDF
        template = (ROOT / "apps/desktop/src-tauri/templates/generator.typ").read_text()
        (tmp / "main.typ").write_text(template)
        (tmp / "data.json").write_text(
            json.dumps(
                {
                    "kind": "invoice",
                    "title": "Invoice",
                    "number": "INV-SMOKE",
                    "date": "March 14, 2026",
                    "due": "April 14, 2026",
                    "currency": "$",
                    "from": {"name": "Northwind Studio", "lines": ["1200 Market Street"]},
                    "to": {"name": "Acme Corporation", "lines": ["Accounts Payable"]},
                    "items": [{"description": "Smoke item", "quantity": 1, "rate": 100}],
                    "discount": 0,
                    "taxRate": 0,
                    "notes": "Smoke verification.",
                    "resume": {},
                }
            )
        )
        pdf_out = tmp / "invoice.pdf"
        run(str(typst), "compile", "--ignore-system-fonts", "--root", str(tmp), str(tmp / "main.typ"), str(pdf_out))
        assert pdf_out.is_file() and pdf_out.stat().st_size > 1000, "Typst PDF output invalid"

        # 2. Verify bundled ffmpeg probes and converts fixture video to GIF
        probe = run(str(ffmpeg), "-hide_banner", "-nostdin", "-i", str(FIXTURES / "sample-video.mp4"), check=False)
        assert "Input #0," in probe.stderr and "h264" in probe.stderr, "ffmpeg probe failed"
        gif_out = tmp / "smoke.gif"
        run(
            str(ffmpeg),
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(FIXTURES / "sample-video.mp4"),
            "-vf",
            "fps=12,scale=640:-1:flags=lanczos",
            "-loop",
            "0",
            str(gif_out),
        )
        assert gif_out.is_file() and gif_out.stat().st_size > 1000, "ffmpeg GIF output invalid"

        # 3. Verify bundled bsdtar lists and extracts real RAR4 & RAR5 fixtures
        for rar_name in ("sample-v4.rar", "sample-v5.rar"):
            rar_path = FIXTURES / rar_name
            listing = run(str(bsdtar), "-tf", str(rar_path))
            assert "sample.md" in listing.stdout and "nested/note.txt" in listing.stdout, f"bsdtar list failed for {rar_name}"
            out_dir = tmp / rar_name.replace(".rar", "")
            out_dir.mkdir()
            run(str(bsdtar), "--no-same-owner", "--no-same-permissions", "-xf", str(rar_path), "-C", str(out_dir))
            assert (out_dir / "sample.md").is_file() and (out_dir / "nested/note.txt").is_file(), f"bsdtar extract failed for {rar_name}"
    print("PASS: bundled typst, ffmpeg, bsdtar sidecars, and legal files verified.")


def verify_app_launch(binary: Path, args: list[str], label: str) -> None:
    proc = subprocess.Popen(
        [str(binary), *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    time.sleep(3.0)
    alive = proc.poll() is None
    proc.terminate()
    try:
        stdout, stderr = proc.communicate(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        stdout, stderr = proc.communicate()
    if not alive:
        raise SystemExit(f"{label} exited prematurely ({proc.returncode}):\n{stdout}\n{stderr}")
    print(f"PASS: {label} stayed running cleanly.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--signed", action="store_true", help="Audit the bundle as already code-signed")
    args = parser.parse_args()

    if not APP.is_dir():
        raise SystemExit(f"App bundle not found: {APP}")
    audit_args = ["python3", str(ROOT / "scripts/audit-macos-release.py"), str(APP)]
    if args.signed:
        audit_args.append("--signed")
    run(*audit_args)
    verify_sidecars(APP)

    # Exercise release app directly with real fixtures
    app_bin = APP / "Contents/MacOS/editfiles"
    verify_app_launch(
        app_bin,
        [str(FIXTURES / "sample-3-page.pdf"), str(FIXTURES / "sample.xls"), str(FIXTURES / "sample-video.mp4")],
        "Release .app launch with PDF + XLS + MP4 fixtures",
    )

    if DMG.is_file():
        mount_dir = Path(tempfile.mkdtemp(prefix="editfiles-dmg-mount-"))
        try:
            run("hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", str(mount_dir), str(DMG))
            dmg_app = mount_dir / "EditFiles.app"
            assert dmg_app.is_dir(), "Mounted DMG missing EditFiles.app"
            assert (mount_dir / "Applications").is_symlink(), "Mounted DMG missing Applications symlink"
            for name in ("LICENSE", "THIRD_PARTY_NOTICES.md", "SOURCE_OFFER.txt"):
                assert (mount_dir / name).is_file(), f"Mounted DMG missing {name}"
            verify_sidecars(dmg_app)
            verify_app_launch(
                dmg_app / "Contents/MacOS/editfiles",
                ["--generator", str(FIXTURES / "sample-3-page.pdf")],
                "Mounted read-only DMG app launch with --generator + PDF",
            )
        finally:
            run("hdiutil", "detach", str(mount_dir), "-force", check=False)
            try:
                mount_dir.rmdir()
            except OSError:
                pass
    else:
        print(f"Note: {DMG} not present; skipped mounted-DMG smoke check.")


if __name__ == "__main__":
    main()
