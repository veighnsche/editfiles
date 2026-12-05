#!/usr/bin/env python3
"""Audit a macOS EditFiles.app for non-arm64 / non-system binaries."""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

DEFAULT = Path(__file__).resolve().parent.parent / "apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app"


def run(*args: str) -> str:
    result = subprocess.run(args, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"Command failed: {' '.join(args)}\n{result.stderr}")
    return result.stdout.strip()


def main() -> None:
    app = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT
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

    print(f"Audited: {app}")
    print(f"Mach-O files: {len(macho)}")
    for relative, arches in macho:
        print(f"  {relative:55} {arches}")

    if failures:
        print("\nFAIL")
        for failure in failures:
            print(f"  - {failure}")
        raise SystemExit(1)

    print("\nPASS: every Mach-O contains arm64 and only system libraries; no ffprobe.")


if __name__ == "__main__":
    main()
