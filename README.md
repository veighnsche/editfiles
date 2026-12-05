# EditFiles

A local-first desktop file suite: one window per file, real engines, no account,
no upload and no telemetry. Built with Tauri v2, Svelte 5 and Rust.

## Workspaces

- **Page** — PDF render, selectable text layer, print, export, stream compress, combine, split, extract, rotate.
- **Canvas** — image inspect, resize, crop, rotate/flip, convert and compress (including SVG rasterization and macOS HEIC).
- **Table** — editable CSV/TSV, XLSX/XLS/ODS sheets, save active sheet as CSV.
- **Text** — text/code editing, save an edited copy.
- **Media** — inspect, proxy preview, real waveform and filmstrip, trim, crop, resize, rotate, speed, compress, undo/redo, audio/frame/GIF extraction and convert.
- **Batch** — start with no file open, queue many images or media files, run one operation into a chosen folder, and see per-file progress, cancel and real results.
- **Archive** — ZIP/TAR/TGZ/GZ/7Z list, safe extract and create.
- **Generator** — invoices, receipts, quotes, résumés, QR codes and vCards with a live Typst PDF preview.
- **Inspector** — read-only text preview for DOCX/PPTX/ODT/ODP/EPUB/RTF, local font preview, and honest boundaries for blocked formats (DOC/PPT/RAR).

## Run from source

```bash
cd apps/desktop
pnpm install
pnpm tauri dev
```

## Build and package a release

```bash
cd apps/desktop
pnpm tauri build --bundles app
cd ../..
python3 scripts/package-macos-release.py
```

`beforeBuildCommand` fetches the bundled sidecar engines (`ffmpeg` and `typst`, no `ffprobe`) into
`src-tauri/resources/bin` (verified on macOS arm64; the Windows CI workflow runs the same script).
`scripts/package-macos-release.py` builds the DMG (via `hdiutil`), ZIP, manual test kit ZIP and `SHA256SUMS` in `dist/`.
The current macOS release in `dist/` is **unsigned**.

## Verify

```bash
cd apps/desktop
pnpm check
pnpm test
cd src-tauri
cargo test
cd ../..
python3 scripts/audit-macos-release.py
python3 scripts/smoke-macos-release.py
```

## Docs

- `RELEASE.md` — current release artifacts, verified features and single source of truth for known limits.
- `PROGRAM_LOG.md` — block-by-block engine history and current state.
- `WINDOWS.md` — Windows build, associations, verification matrix and blockers.
- `SIGNING.md` — signing, notarization and updater checklist.
- `THIRD_PARTY_NOTICES.md` — bundled engines and licenses.
- `SHELL.md` — frozen shell rules.
- `STACK.md` — stack decisions.
