#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CRATE="$ROOT/crates/core-image"
DESKTOP="$ROOT/apps/desktop"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

cargo build --manifest-path "$CRATE/Cargo.toml" --target wasm32-unknown-unknown --release

wasm-bindgen "$CRATE/target/wasm32-unknown-unknown/release/editfiles_core_image.wasm" \
  --target web \
  --out-dir "$OUT" \
  --out-name core_image \
  --typescript

mkdir -p "$DESKTOP/src/lib/desk/image-core" "$DESKTOP/static/desk-assets/image-core"
sed -i '' "s|new URL('core_image_bg.wasm', import.meta.url)|'/desk-assets/image-core/core_image_bg.wasm'|" "$OUT/core_image.js"
cp "$OUT/core_image.js" "$OUT/core_image.d.ts" "$DESKTOP/src/lib/desk/image-core/"
cp "$OUT/core_image_bg.wasm" "$DESKTOP/static/desk-assets/image-core/"

echo "Built core-image WASM into src/lib/desk/image-core and static/desk-assets/image-core"
