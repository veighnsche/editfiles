# EditFiles

A local-first desktop file suite: one window per file, real engines, no account,
no upload and no telemetry. Built with Tauri v2, Svelte 5 and Rust.

## Workspaces

- **Page** — PDF render, export, compress, combine, split, extract, rotate.
- **Canvas** — image inspect, resize, crop, rotate, convert, compress, batch.
- **Table** — editable CSV/TSV, XLSX/XLS/ODS sheets, save sheet as CSV.
- **Text** — text/code editing, save an edited copy.
- **Timeline** — media inspect, trim, audio/frame extraction, convert, GIF.
- **Archive** — ZIP/TAR/TGZ/GZ/7Z list, extract and create.
- **Generator** — invoices, receipts, quotes, résumés, QR codes and vCards with a
  live Typst PDF preview.
- **Inspector** — documents, fonts and unsupported formats with honest limits.

## Run from source

```bash
cd apps/desktop
pnpm install
pnpm tauri dev
```

## Build a release

```bash
cd apps/desktop
pnpm tauri build --bundles app
```

`beforeBuildCommand` fetches the sidecar engines into
`src-tauri/resources/bin` (tested on macOS; the Windows CI workflow does the same).
The current macOS release is in `dist/` and is **unsigned**.

## Verify

```bash
cd apps/desktop
pnpm check
cd src-tauri
cargo test
cd ../..
python3 scripts/audit-macos-release.py
```

## Docs

- `PROGRAM_LOG.md` — block-by-block engine status and limits.
- `WINDOWS.md` — Windows build, associations, verification.
- `SIGNING.md` — signing and notarization checklist.
- `THIRD_PARTY_NOTICES.md` — bundled engines and licenses.
- `SHELL.md` — frozen shell rules.
- `STACK.md` — stack decisions.
