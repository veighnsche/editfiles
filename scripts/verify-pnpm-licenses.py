#!/usr/bin/env python3
"""Verify pnpm dependency licenses are GPL-3.0-or-later compatible."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DESKTOP = ROOT / "apps/desktop"

ALLOWED = {
    "0BSD",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "CC0-1.0",
    "GPL-2.0-or-later",
    "GPL-3.0-only",
    "GPL-3.0-or-later",
    "ISC",
    "LGPL-2.1-or-later",
    "LGPL-3.0-or-later",
    "MIT",
    "MIT-0",
    "MPL-2.0",
    "OFL-1.1",
    "Unlicense",
    "Zlib",
}


def is_allowed(expr: str) -> bool:
    cleaned = expr.replace("(", "").replace(")", "").strip()
    if not cleaned:
        return False
    # For OR expressions, any allowed license satisfies GPL-3.0-or-later compatibility.
    if " OR " in cleaned:
        return any(is_allowed(part) for part in cleaned.split(" OR "))
    if " AND " in cleaned:
        return all(is_allowed(part) for part in cleaned.split(" AND "))
    return cleaned in ALLOWED


def main() -> None:
    raw = subprocess.check_output(
        ["pnpm", "--dir", str(DESKTOP), "licenses", "list", "--json"],
        text=True,
    )
    data = json.loads(raw)
    failures: list[str] = []
    total = 0
    for license_expr, packages in sorted(data.items()):
        for pkg in packages:
            total += 1
            if not is_allowed(license_expr):
                failures.append(f"{pkg['name']}@{','.join(pkg['versions'])}: {license_expr}")

    if failures:
        print("FAIL: disallowed or unknown pnpm licenses:")
        for f in failures:
            print(f"  - {f}")
        raise SystemExit(1)

    print(f"PASS: all {total} pnpm packages have GPL-3.0-or-later-compatible licenses.")


if __name__ == "__main__":
    main()
