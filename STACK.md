# Stack decision

Status: committed. The product is a native desktop app, not a PWA.

## Actual 1.0 stack (source of truth)

| Layer | Choice |
|---|---|
| License | **GPL-3.0-or-later** (`LICENSE`, enforced via `cargo-deny` and `scripts/verify-pnpm-licenses.py`) |
| Shell | **Tauri 2.13** (`WebviewWindow::print()` for native Print, narrowed `$APPCACHE/**` asset scope, explicit local-only CSP) |
| UI | **Svelte 5 + Vite 8 + TypeScript 6** |
| Core | **Rust 2024** (`apps/desktop/src-tauri`) |
| Storage | **SQLite** (`rusqlite` bundled) for recents; working copies in app cache; originals never overwritten |
| Design | Custom token CSS, Source Sans 3 + Source Serif 4 (`OFL-1.1`), Phosphor regular (`MIT`) |
| PDF | **PDF.js** (`pdfjs-dist@6.5.438`, render + selectable `TextLayer`) + **`lopdf`** (combine, split, extract, rotate, stream compress) |
| Images | **`image`** + **`avif-decode`** (`rav1d`, pure-Rust AVIF decode) + **`webp`** + **`resvg`** + **`img-parts`** (lossless EXIF/metadata strip) + macOS `/usr/bin/sips` (HEIC macOS-only) |
| Media | **Minimal GPL-3.0 FFmpeg 7.1.6** sidecar (`--enable-gpl --enable-version3 --disable-nonfree --disable-network`; `libx264`, `libvpx`, `libopus`, `libmp3lame`, native AAC) — built by `scripts/build-ffmpeg.sh`, pinned in `engines.lock.json` |
| Tables & Office | **`calamine`** (XLS/XLSX/ODS), **`csv`**, **`quick-xml`** + **`zip`** + RTF parser (read-only DOCX/PPTX/ODT/ODP/EPUB/RTF text preview) |
| Text | Plain editor + **`encoding_rs`** / **`chardetng`** legacy encoding detection |
| Archives | **`zip`**, **`tar`**, **`flate2`**, **`sevenz-rust2`** (`Apache-2.0`), and bundled **`libarchive` (`bsdtar`)** sidecar (`BSD-2-Clause`) for clean-room RAR/RAR5 read-only extraction |
| Generator | Bundled **Typst 0.15.1** (`Apache-2.0`, SHA-256 pinned in `engines.lock.json`), **`qrcode`**, vCard 3.0 |
| Platform targets | **macOS 14.4+ arm64** (primary, `LSMinimumSystemVersion = 14.4`); **Windows 10/11 x64** (configured in CI; requires CI + VM verification) |
| Post-1.0 roadmap (not in 1.0) | PDFium (forms/annotations/redaction), `qpdf` (PDF encryption), Tesseract OCR, LibreOffice headless (DOC/PPT/Office layout), cryptographic PDF signing, Windows HEIC codec, signed Tauri updater |

### Historical architecture notes (initial scaffold plan)

## Why this stack

- The hard parts are native: PDF rendering, image codecs, media, OCR, Office conversion, large feature packs. Tauri calls Rust directly; no wasm ceiling.
- The UI is the asset. Svelte 5 keeps it small, compiled and scoped; no SSR or SEO needed for a desktop app.
- Native file access, file associations, printing, installers and updater are first-class.
- SQLite is enough for recents, projects, drafts, settings and the action index.
- Typed IPC keeps the frontend and Rust core in sync; the action catalog is the single source of truth.
- Local-only: no cloud, no account, no telemetry by default.

## Explicit non-choices

- **PWA as the product.** Browser storage quotas, wasm limits and File System Access are the wrong constraints. The PWA mockups are design references only.
- **Electron.** Larger, heavier, Node surface, and no advantage for Rust engines on Windows.
- **WinUI 3 / MAUI / WPF.** Windows-only, C#/WinRT shell, and a second language for engines. Tauri already uses WebView2 on Windows.
- **Flutter / Qt / Slint / Dioxus / egui.** They require rewriting the design system and workspaces. The web UI is the asset.
- **File System Access API / OPFS / service worker.** Native paths, SQLite and bundled assets replace them.

## Repo layout

```
apps/desktop/
  src/                 Svelte UI
  src-tauri/           Tauri shell and commands
crates/
  core-pdf/
  core-image/
  core-media/
  core-data/
  core-text/
  core-archive/
  core-doc/            Typst, generators
  core-security/
  core-search/         action index, embeddings, reranker
  ipc-types/           specta-exported types
packages/
  ui/                  tokens.css, fonts, icons, components
  actions/             action catalog and schemas
resources/
  engines/             PDFium, Tesseract data, ffmpeg sidecar
  models/              optional embedding/reranker/decision packs
```

## Platform order

- **macOS first for human testing.** The first build is a macOS `.app` so the workspaces, history, Generator and decision search can be tested by hand.
- **Windows in CI from day one.** The same UI and Rust core build for `windows-latest`; Windows becomes the first release target after the macOS flows settle.
- Platform differences stay in `#[cfg]` modules. The product is one codebase.

## Development without a Windows machine

- **macOS is the development machine.** Tauri dev/build runs locally; the Svelte UI and most Rust engines compile and run on macOS.
- **GitHub Actions `windows-latest` is the Windows source of truth.** Build MSI/NSIS, run `cargo test --workspace`, `pnpm test`, and a Tauri smoke test on every push. Upload the installers as artifacts.
- **Interactive Windows checks** happen in a Windows 11 VM (UTM/VMware/Parallels) and, before beta, on a cheap x64 mini PC or used office laptop. That is the only reliable way to test file dialogs, printing, file associations, SmartScreen and installer behavior.
- **Platform code stays behind `#[cfg]`.** No browser-only APIs. Engine libraries are linked per target; CI downloads the Windows PDFium/Tesseract/ffmpeg binaries.
- **Signing is CI work.** Use Azure Trusted Signing or an EV certificate with a cloud HSM; do not wait for release week.
- **macOS minimum: 14.4.** Windows 10/11 with evergreen WebView2. Avoid WebKit-only surprises; test the web UI in Chromium and in Tauri on macOS.

## Current build (macOS)

- `apps/desktop` is scaffolded with Tauri v2, Svelte 5, Vite and TypeScript.
- The first release app is built at `apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app`.
- Shell: one 44px window shell. macOS keeps native traffic lights and the system menu bar; Windows/Linux use custom caption buttons. No in-app brand row, no command bar.
- Current UI: seven file workspaces with real engines, a separate Batch job surface,
  one window per file; command palette, multi-file drag/drop and theme toggle.
- Bundled sidecars: minimal GPL-3.0 `ffmpeg` 7.1.6 (no `ffprobe`, no `--enable-nonfree`), `bsdtar` (`libarchive` 3.8.11, clean-room RAR read-only), and official `typst` 0.15.1. Pinned with SHA-256 in `apps/desktop/scripts/engines.lock.json` and verified by `apps/desktop/scripts/fetch-engines.mjs`; not committed.
- Run: `pnpm tauri dev`; build: `pnpm tauri build --bundles app`. The unsigned macOS
  DMG/ZIP and checksums are in `dist/` (not committed).
- Renderer note: PDF.js renders PDFs (including selectable text); PDFium is deferred
  to post-1.0 for forms/annotations. Windows CI is configured; a successful run and VM
  checks are still pending.
- Shell rules: `SHELL.md`.

## Build order

1. Scaffold Tauri v2 + Svelte 5 + TypeScript + Cargo workspace.
2. Move tokens, fonts and Phosphor into `packages/ui`.
3. Define the action catalog and typed IPC.
4. Page workspace end to end with PDFium + lopdf, SQLite recents/projects.
5. Canvas workspace with the image engine.
6. Command palette with deterministic search.
7. Embeddings + reranker (ort) when the catalog is stable.
8. Generator workspace with Typst/QR/canvas renderers.
9. Table, Text, Timeline, Archive.
10. Packaging, signing, updater, Intune/MSI.

## Conditions for revisiting

- A hard, contractual **MSIX-only** requirement with first-party Windows APIs: evaluate WinUI 3 + WebView2, but keep the Rust core.
- A **macOS-first** launch where WebKit parity is a problem: test early; do not switch to Electron without evidence.
- A team that cannot maintain Rust: the shell/core decision changes, not the UI.
