# EditFiles

A local-first file suite: a native desktop app with real folders and the full engine
set, plus a browser/PWA build with an app-owned desk. No account, no upload, no
telemetry. Built with Tauri v2, Svelte 5 and Rust.

Source: <https://github.com/veighnsche/editfiles> · Releases: <https://github.com/veighnsche/editfiles/releases>

## Workspaces

- **PDF** — render with selectable text, find, go to page, print; rotate, delete, insert, extract and split pages with thumbnails; compress; combine; export pages as PNG or the text as TXT.
- **Image** — resize, crop, rotate/flip, compress to a chosen size (PNG palette, JPEG, WebP, AVIF), compare with the original, strip metadata, Export… to another format; SVG rasterization and macOS HEIC.
- **Spreadsheet** — editable CSV/TSV and XLSX/XLS/ODS sheets with keyboard navigation, undo, add rows and columns, sort, header toggle and find; CSV/TSV save in place, workbooks save as values-only XLSX after a warning. **Transform** cleans up (trim, empty and duplicate rows, case), reshapes (sort, filter, split, join, transpose), converts to XLSX/CSV/TSV/JSON/Markdown/HTML/SQL/PDF, appends, merges and splits files, and shows column stats.
- **Text** — text and code editing with Find and Replace (with regular expressions), line numbers, word counts, encoding detection and line endings kept on save. **Transform** sorts and cleans up lines, changes case, encodes Base64/URL and switches to UTF-8 or LF/CRLF; JSON, YAML, XML and NDJSON get Validate, Pretty-Print, Minify and Convert to…; Markdown gets a preview and HTML/PDF export.
- **Video & audio** — preview, waveform and filmstrip; trim, crop, resize, rotate, speed, compress and remove audio with undo/redo; In/Out-aware audio, GIF and frame extracts; Export… defaults to the source format.
- **Batch** — many images (resize, convert, rotate or flip, strip metadata), many video and audio files, or many text and spreadsheet files (UTF-8, line endings, trim, empty lines, pretty JSON, CSV ↔ TSV, CSV to JSON or XLSX), with one setting. Outputs go next to the originals (browser: into Files) with a shared naming rule, and results show before → after sizes with Open and Show actions.
- **Archive** — ZIP/7Z/TAR/TGZ/GZ and read-only RAR: open entries, extract the selection into a folder named after the archive, Extract to…. Compress files… makes ZIPs.
- **Templates** — invoices, receipts, quotes, résumés, PDF documents, QR codes and contact cards (.vcf) with a live preview.
- **Document** — read-only text preview of DOCX/PPTX/ODT/ODP/EPUB/RTF with Copy All Text, Export as Text… and Open in Default App.
- **Font** — sample text, glyph grid, family/style/version/glyph count, and Install Font on macOS.

Saving: on macOS, Save writes into the open file where the format allows and keeps the opened version for 7 days so Revert to Original always works. Save a Copy… and Export… write new files next to the original. In the browser, Save keeps edits in browser storage and Download writes a file. See `docs/REDESIGN.md` for the full model and vocabulary.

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
cargo test --manifest-path crates/core-table/Cargo.toml
cargo test --manifest-path crates/core-text/Cargo.toml
python3 scripts/audit-macos-release.py
python3 scripts/smoke-macos-release.py
```

## Docs

- `RELEASE.md` — current release artifacts, verified features and single source of truth for known limits.
- `PROGRAM_LOG.md` — block-by-block engine history and current state.
- `WINDOWS.md` — Windows build, associations, verification matrix and blockers.
- `SIGNING.md` — signing, notarization and updater checklist.
- `THIRD_PARTY_NOTICES.md` — bundled engines and licenses.
- `SHELL.md` — window shell rules.
- `docs/REDESIGN.md` — the UX model: places, save and export, vocabulary, per-workspace actions.
- `docs/PARITY.md` — native and browser engines and differences.
- `docs/ACCESSIBILITY.md` — accessibility target, audits and known limits.
- `STACK.md` — stack decisions.
