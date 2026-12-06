#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CRATE="$ROOT/crates/core-qr"
DESKTOP="$ROOT/apps/desktop"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

cargo build --manifest-path "$CRATE/Cargo.toml" --target wasm32-unknown-unknown --release

wasm-bindgen "$CRATE/target/wasm32-unknown-unknown/release/editfiles_core_qr.wasm" \
  --target web \
  --out-dir "$OUT" \
  --out-name core_qr \
  --typescript

mkdir -p "$DESKTOP/src/lib/desk/qr-core" "$DESKTOP/static/desk-assets/qr-core"
sed -i '' "s|new URL('core_qr_bg.wasm', import.meta.url)|'/desk-assets/qr-core/core_qr_bg.wasm'|" "$OUT/core_qr.js"
cp "$OUT/core_qr.js" "$OUT/core_qr.d.ts" "$DESKTOP/src/lib/desk/qr-core/"
cp "$OUT/core_qr_bg.wasm" "$DESKTOP/static/desk-assets/qr-core/"

echo "Built core-qr WASM into src/lib/desk/qr-core and static/desk-assets/qr-core"
