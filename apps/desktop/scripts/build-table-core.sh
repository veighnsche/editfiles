#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CRATE="$ROOT/crates/core-table"
DESKTOP="$ROOT/apps/desktop"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

cargo build --manifest-path "$CRATE/Cargo.toml" --target wasm32-unknown-unknown --release

wasm-bindgen "$CRATE/target/wasm32-unknown-unknown/release/editfiles_core_table.wasm" \
  --target web \
  --out-dir "$OUT" \
  --out-name core_table \
  --typescript

mkdir -p "$DESKTOP/src/lib/desk/table-core" "$DESKTOP/static/desk-assets/table-core"
sed -i '' "s|new URL('core_table_bg.wasm', import.meta.url)|'/desk-assets/table-core/core_table_bg.wasm'|" "$OUT/core_table.js"
cp "$OUT/core_table.js" "$OUT/core_table.d.ts" "$DESKTOP/src/lib/desk/table-core/"
cp "$OUT/core_table_bg.wasm" "$DESKTOP/static/desk-assets/table-core/"

echo "Built core-table WASM into src/lib/desk/table-core and static/desk-assets/table-core"
