# EditFiles

A local-first desktop file suite: one window per file, real engines, no account,
no upload and no telemetry. Built with Tauri v2, Svelte 5 and Rust.

## Workspaces

- **Page** — PDF render, selectable text layer, native print, export, stream compress, combine, split, extract, rotate.
- **Canvas** — image inspect, resize, crop, rotate/flip, convert, compress, lossless EXIF/metadata strip (JPEG/PNG/WebP), pure-Rust AVIF decode/encode, SVG rasterization, and macOS HEIC.
- **Table** — editable CSV/TSV, XLSX/XLS/ODS sheets, save active sheet as CSV.
- **Text** — text/code editing with automatic UTF-8 / UTF-16 / legacy encoding detection, save an edited copy.
- **Media** — inspect, proxy preview, real waveform and filmstrip, trim, crop, resize, rotate, speed, compress, undo/redo, audio/frame/GIF extraction and convert (powered by a minimal GPL-3.0 FFmpeg 7.1.6 sidecar).
- **Batch** — start with no file open, queue many images or media files, run one operation into a chosen folder, and see per-file progress, cooperative cancel and real results.
- **Archive** — ZIP/TAR/TGZ/GZ/7Z list, safe extract and create, plus clean-room RAR/RAR5 read-only list and safe extract via bundled `libarchive` (`bsdtar`).
- **Generator** — invoices, receipts, quotes, résumés, QR codes and vCards with a live Typst PDF preview.
- **Inspector** — read-only text preview for DOCX/PPTX/ODT/ODP/EPUB/RTF, local font preview, and honest boundaries for blocked formats (DOC/PPT).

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

`beforeBuildCommand` runs `apps/desktop/scripts/fetch-engines.mjs`, which verifies pinned SHA-256 digests from `apps/desktop/scripts/engines.lock.json` (no `PATH` fallback) for minimal GPL-3.0 `ffmpeg`, `bsdtar` (`libarchive`), and `typst` (no `ffprobe`).
`scripts/package-macos-release.py` builds the DMG (via `hdiutil`), ZIP, manual test kit ZIP and `SHA256SUMS` in `dist/`.
EditFiles is licensed under **GPL-3.0-or-later** (`LICENSE`). The current macOS release in `dist/` is **unsigned** and requires **macOS 14.4+** (Apple Silicon).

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
