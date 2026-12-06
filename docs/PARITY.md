# Platform parity

EditFiles ships the same capabilities in the browser/PWA and the native Tauri
app. The storage mechanism and OS integration differ; the jobs and results do
not.

## Engines

| Capability | Native | Browser |
|---|---|---|
| PDF render/search | PDF.js | PDF.js |
| PDF rotate/merge/split/extract/compress | `core-pdf` (Rust) | `core-pdf` WASM worker |
| Tables: CSV/TSV/XLSX/XLS/ODS | `core-table` (Rust) | `core-table` WASM worker |
| Office text: DOCX/PPTX/ODT/ODP/EPUB/RTF | `core-office` (Rust) | `core-office` WASM worker |
| Text decoding | `core-text` (Rust) | `core-text` WASM |
| Archives: ZIP/7Z/TAR/TAR.GZ/GZ | `core-archive` (Rust) | `core-archive` WASM worker |
| RAR list/extract | `bsdtar` (libarchive) | libarchive WASM |
| Images: PNG/JPEG/WebP/BMP/TIFF/GIF/ICO/AVIF output | `image` / `webp` / AVIF | Canvas + `core-image` WASM |
| HEIC/HEIF input | macOS `sips` | heic2any |
| SVG input | resvg | browser SVG decode + Canvas |
| Media inspect/trim/crop/resize/rotate/speed/compress/convert | `ffmpeg` sidecar | `ffmpeg.wasm` |
| Media proxy/waveform/filmstrip | `ffmpeg` sidecar | `ffmpeg.wasm` + Web Audio |
| Typst documents | `typst` sidecar | typst.ts WASM + local fonts |
| QR PNG/SVG | `qrcode` Rust | `core-qr` WASM |
| Fonts TTF/OTF/WOFF/WOFF2 | FontFace API | FontFace API |

Fonts used by `generator.typ` are bundled under
`apps/desktop/static/desk-assets/typst-core/fonts/`. The Typst compiler and
ffmpeg cores are lazy-loaded and excluded from the service-worker precache.

## Platform differences

These are mechanics, not missing capabilities:

- Native uses real folders and OS dialogs. Browser uses OPFS/IndexedDB, file
  pickers and the File System Access API where available.
- Batch outputs go to a chosen folder where the browser supports it; otherwise
  they are added to the workspace.
- Browser size limits are lower than native: PDF input is limited to 256 MB and
  50-page operations; archive input/extraction is limited to 512 MB/1 GB; images
  are limited to 12,000 px per side and 40 megapixels. The app reports these
  limits explicitly.
- File associations, menu-bar commands and background filesystem access remain
  native-shell features and are not attempted in the browser.
- PSD files are recognized but preview/editing is unsupported on both
  platforms; the web app shows the same honest error.

## Verification

- `pnpm check` — clean.
- `pnpm test` — 20/20, including a format-coverage test against the native
  extension list, a capability-registry gate that fails if anything is still
  `planned` or unavailable on one platform, and a workspace-boundary test that
  keeps shared views free of Tauri, web-state and shell imports.
- Native Rust — 77/77.
- Shared cores — PDF, table, office, text, archive, image and QR fixtures pass.
- axe WCAG 2.1/2.2 A/AA — clean for desk, palette, dialogs, document, image,
  archive, media, font, generator and batch surfaces in light and dark.
- Lighthouse — 1.0 Accessibility, Best Practices and SEO on `/desk` and
  `/download`.

## Remaining architecture work

Feature parity is complete. Table, text, font, document, archive, image, PDF,
batch, generator and media workspaces now have one shared view each, with native
and browser adapters for file access, dialogs and engine calls. What remains is
release verification, the native PDF sample-page cleanup and the documented
media adapter differences (browser metadata is probed from media elements and
some native extract/convert commands are not cancelable).
