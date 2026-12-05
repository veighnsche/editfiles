# Stack decision

Status: committed. The product is a native desktop app, not a PWA.

## The stack

| Layer | Choice |
|---|---|
| Shell | **Tauri v2** |
| UI | **Svelte 5 + Vite + TypeScript** |
| Core | **Rust workspace**, one crate per engine domain |
| IPC | **specta / tauri-specta** generated TypeScript types; Zod at model-output boundaries |
| Storage | **SQLite** in the app data directory (rusqlite/sqlx); working files in app cache; originals untouched |
| Design | Custom token CSS, Source Sans 3 + Source Serif 4, Phosphor regular |
| PDF | PDFium (pdfium-render) for render/forms; lopdf for page operations; Typst for generated documents |
| Images | image, ravif, oxipng, imagequant, resvg/usvg |
| Media | symphonia for audio; ffmpeg sidecar for transcode; native media playback in WebView2 |
| OCR | Tesseract via leptess + traineddata |
| Data | csv, serde_json, serde_yaml, quick-xml, rusqlite |
| Text | pulldown-cmark, similar, regex, encoding_rs; CodeMirror 6 |
| Archives | zip, tar, flate2, zstd, sevenz-rust; RAR later |
| Crypto | RustCrypto / age / aes-gcm; WebCrypto not required |
| Search | Action catalog + SQLite FTS5 + in-memory vectors; ort (ONNX Runtime) for embeddings/reranker; optional llama.cpp sidecar for the decision pack |
| Packaging | MSI/NSIS, WebView2 bootstrapper, code signing, signed updater |
| Target | Human-test build: macOS 13+ (Apple Silicon) first. Release: Windows 10/11 x64 next; macOS release later. |
| CI | GitHub Actions, tauri-action, signed release artifacts |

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
- **macOS minimum: 13.** Windows 10/11 with evergreen WebView2. Avoid WebKit-only surprises; test the web UI in Chromium via Playwright and in Tauri on macOS.

## Current build (macOS)

- `apps/desktop` is scaffolded with Tauri v2, Svelte 5, Vite and TypeScript.
- The first release app is built at `apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app`.
- Shell: one 44px window shell. macOS keeps native traffic lights and the system menu bar; Windows/Linux use custom caption buttons. No in-app brand row, no command bar.
- Current UI: seven file workspaces with real engines, a separate Batch job surface,
  one window per file; command palette, multi-file drag/drop and theme toggle.
- Bundled sidecars: Typst for the Generator; static ffmpeg for media. Media inspection
  uses ffmpeg probe output; no separate ffprobe binary is bundled. Fetched at
  build time by `apps/desktop/scripts/fetch-engines.mjs`; not committed.
- Run: `pnpm tauri dev`; build: `pnpm tauri build --bundles app`. The unsigned macOS
  DMG/ZIP and checksums are in `dist/` (not committed).
- Renderer note: PDF.js renders PDFs; PDFium remains the committed engine for
  forms/annotations and Windows. Windows CI is configured; a successful run and VM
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
