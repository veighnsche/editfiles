#!/usr/bin/env python3
"""Fixture-only smoke harness for the built macOS EditFiles.app and DMG."""
from __future__ import annotations

import json
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"
DMG = ROOT / "dist/EditFiles-0.1.0-aarch64.dmg"
FIXTURES = ROOT / "fixtures"


def run(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(args, capture_output=True, text=True)
    if check and result.returncode != 0:
        raise SystemExit(f"Command failed: {' '.join(args)}\n{result.stdout}\n{result.stderr}")
    return result


def verify_sidecars(app: Path) -> None:
    bin_dir = app / "Contents/Resources/bin"
    typst = bin_dir / "typst"
    ffmpeg = bin_dir / "ffmpeg"
    assert typst.is_file(), f"Missing bundled typst: {typst}"
    assert ffmpeg.is_file(), f"Missing bundled ffmpeg: {ffmpeg}"
    assert not (bin_dir / "ffprobe").exists(), "Unexpected ffprobe in bundle"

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
    print("PASS: bundled typst and ffmpeg sidecars verified.")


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
    if not APP.is_dir():
        raise SystemExit(f"App bundle not found: {APP}")
    run("python3", str(ROOT / "scripts/audit-macos-release.py"), str(APP))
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
