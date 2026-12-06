#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CRATE="$ROOT/crates/core-pdf"
DESKTOP="$ROOT/apps/desktop"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

cargo build --manifest-path "$CRATE/Cargo.toml" --target wasm32-unknown-unknown --release

wasm-bindgen "$CRATE/target/wasm32-unknown-unknown/release/editfiles_core_pdf.wasm" \
  --target web \
  --out-dir "$OUT" \
  --out-name core_pdf \
  --typescript

mkdir -p "$DESKTOP/src/lib/desk/pdf-core" "$DESKTOP/static/desk-assets/pdf-core"
python3 "$DESKTOP/scripts/patch-pdf-core.py" "$OUT/core_pdf.js"
cp "$OUT/core_pdf.js" "$OUT/core_pdf.d.ts" "$DESKTOP/src/lib/desk/pdf-core/"
cp "$OUT/core_pdf_bg.wasm" "$DESKTOP/static/desk-assets/pdf-core/"

echo "Built core-pdf WASM into src/lib/desk/pdf-core and static/desk-assets/pdf-core"
