# EditFiles

A local-first file suite: a native desktop app with real folders and the full engine
set, plus a browser/PWA build with an app-owned desk. No account, no upload, no
telemetry. Built with Tauri v2, Svelte 5 and Rust.

Source: <https://github.com/veighnsche/editfiles> · Releases: <https://github.com/veighnsche/editfiles/releases>

## Workspaces

- **Page** — PDF render, selectable text layer, in-document search, native print, export, stream compress, combine, split, extract, rotate.
- **Canvas** — image inspect, resize, crop, rotate/flip, convert, compress, lossless EXIF/metadata strip (JPEG/PNG/WebP), pure-Rust AVIF decode/encode, SVG rasterization, and macOS HEIC.
- **Table** — editable CSV/TSV, XLSX/XLS/ODS sheets, save active sheet as CSV.
- **Text** — text/code editing with automatic UTF-8 / UTF-16 / legacy encoding detection, save an edited copy.
- **Media** — inspect, proxy preview, real waveform and filmstrip, trim, crop, resize, rotate, speed, compress, undo/redo, audio/frame/GIF extraction and convert (powered by a minimal GPL-3.0 FFmpeg 7.1.6 sidecar).
- **Batch** — start with no file open, queue many images or media files, run one operation into a chosen folder, and see per-file progress, cooperative cancel and real results.
- **Archive** — ZIP/TAR/TGZ/GZ/7Z list, safe extract and create, plus RAR/RAR5 read-only list and safe extract via bundled `libarchive` (`bsdtar`, `BSD-2-Clause`).
- **Generator** — invoices, receipts, quotes, résumés, QR codes and vCards with a live Typst PDF preview.
- **Inspector** — read-only text preview for DOCX/PPTX/ODT/ODP/EPUB/RTF, local font preview, and honest boundaries for blocked formats (DOC/PPT).

## Run from source

```bash
cd apps/desktop
pnpm install
pnpm tauri dev
```

## Run the web app

```bash
cd apps/desktop
pnpm install
pnpm dev
```

Open `/desk` for the web desk and `/download` for the public comparison page.
The browser build stores files in OPFS and workspace state in IndexedDB; the
native app works with real files and folders.

```bash
cd apps/desktop
pnpm build:web
pnpm preview
```

The native release build uses `pnpm build:desktop`, which prunes web-only
wallpapers, sample files, the PDF worker and the service worker from the Tauri
frontend bundle.

After changing the shared PDF core, rebuild its WebAssembly wrapper:

```bash
cd apps/desktop
pnpm build:pdf-core
```

The native app and the web build use the same byte-oriented `crates/core-pdf`
crate for PDF merge, split, extract, rotate and compress. There is no second
PDF manipulation engine.

## Build and package a release

```bash
cd apps/desktop
pnpm tauri build --bundles app
cd ../..
python3 scripts/package-macos-release.py
```

`beforeBuildCommand` runs `apps/desktop/scripts/fetch-engines.mjs`, which verifies pinned SHA-256 digests and engine versions from `apps/desktop/scripts/engines.lock.json` (no `PATH` fallback) for minimal GPL-3.0 `ffmpeg`, `bsdtar` (`libarchive`), and `typst` (no `ffprobe`), and stages `LICENSE`, `THIRD_PARTY_NOTICES.md`, and `engines.lock.json` into the app bundle.
`scripts/package-macos-release.py` builds the DMG (via `hdiutil`, including `LICENSE`, `THIRD_PARTY_NOTICES.md`, and `SOURCE_OFFER.txt`), ZIP, manual test kit ZIP, corresponding source archive (`EditFiles-1.0.0-unsigned-source.tar.xz`), and `SHA256SUMS` in `dist/`.
EditFiles is licensed under **GPL-3.0-or-later** (`LICENSE`). The current macOS release in `dist/` is **`1.0.0-unsigned`**, requires **macOS 14.4+** (Apple Silicon), and is not notarized.

## Verify

```bash
cd apps/desktop
pnpm check
pnpm test
cd src-tauri
cargo test
cd ../../..
cargo test --manifest-path crates/core-pdf/Cargo.toml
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
