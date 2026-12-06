#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CRATE="$ROOT/crates/core-text"
DESKTOP="$ROOT/apps/desktop"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

cargo build --manifest-path "$CRATE/Cargo.toml" --target wasm32-unknown-unknown --release

wasm-bindgen "$CRATE/target/wasm32-unknown-unknown/release/editfiles_core_text.wasm" \
  --target web \
  --out-dir "$OUT" \
  --out-name core_text \
  --typescript

mkdir -p "$DESKTOP/src/lib/desk/text-core" "$DESKTOP/static/desk-assets/text-core"
sed -i '' "s|new URL('core_text_bg.wasm', import.meta.url)|'/desk-assets/text-core/core_text_bg.wasm'|" "$OUT/core_text.js"
cp "$OUT/core_text.js" "$OUT/core_text.d.ts" "$DESKTOP/src/lib/desk/text-core/"
cp "$OUT/core_text_bg.wasm" "$DESKTOP/static/desk-assets/text-core/"

echo "Built core-text WASM into src/lib/desk/text-core and static/desk-assets/text-core"
