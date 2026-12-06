#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CRATE="$ROOT/crates/core-office"
DESKTOP="$ROOT/apps/desktop"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

cargo build --manifest-path "$CRATE/Cargo.toml" --target wasm32-unknown-unknown --release

wasm-bindgen "$CRATE/target/wasm32-unknown-unknown/release/editfiles_core_office.wasm" \
  --target web \
  --out-dir "$OUT" \
  --out-name core_office \
  --typescript

mkdir -p "$DESKTOP/src/lib/desk/office-core" "$DESKTOP/static/desk-assets/office-core"
sed -i '' "s|new URL('core_office_bg.wasm', import.meta.url)|'/desk-assets/office-core/core_office_bg.wasm'|" "$OUT/core_office.js"
cp "$OUT/core_office.js" "$OUT/core_office.d.ts" "$DESKTOP/src/lib/desk/office-core/"
cp "$OUT/core_office_bg.wasm" "$DESKTOP/static/desk-assets/office-core/"

echo "Built core-office WASM into src/lib/desk/office-core and static/desk-assets/office-core"
