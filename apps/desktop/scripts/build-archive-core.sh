#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CRATE="$ROOT/crates/core-archive"
DESKTOP="$ROOT/apps/desktop"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

cargo build --manifest-path "$CRATE/Cargo.toml" --target wasm32-unknown-unknown --release

wasm-bindgen "$CRATE/target/wasm32-unknown-unknown/release/editfiles_core_archive.wasm" \
  --target web \
  --out-dir "$OUT" \
  --out-name core_archive \
  --typescript

mkdir -p "$DESKTOP/src/lib/desk/archive-core" "$DESKTOP/static/desk-assets/archive-core"
sed -i '' "s|new URL('core_archive_bg.wasm', import.meta.url)|'/desk-assets/archive-core/core_archive_bg.wasm'|" "$OUT/core_archive.js"
cp "$OUT/core_archive.js" "$OUT/core_archive.d.ts" "$DESKTOP/src/lib/desk/archive-core/"
cp "$OUT/core_archive_bg.wasm" "$DESKTOP/static/desk-assets/archive-core/"

echo "Built core-archive WASM into src/lib/desk/archive-core and static/desk-assets/archive-core"
