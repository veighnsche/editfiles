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
| Text decoding, encoding and line endings | `core-text` (Rust) | `core-text` WASM |
| Spreadsheet Transform: clean up, reshape, Convert to…, Combine, column stats | `core-table` (Rust) | `core-table` WASM |
| Text Transform: lines, case, Base64/URL, Validate, Pretty-Print, Minify, conversions | `core-text` (Rust) | `core-text` WASM |
| Markdown preview, HTML page and Typst markup | `core-text` (`pulldown-cmark`) | `core-text` WASM |
| Table and Markdown PDF | `typst` sidecar with `table.typ` / `markdown.typ` | typst.ts WASM with the same templates |
| Find with regular expressions | the webview's RegExp | the browser's RegExp |
| Batch for text and spreadsheets | `batch_data.rs` picks `core-text` or `core-table` per file | `dataBatch.ts`, the same rules, WASM engines |
| Archives: ZIP/7Z/TAR/TAR.GZ/GZ | `core-archive` (Rust) | `core-archive` WASM worker |
| RAR list/extract | `bsdtar` (libarchive) | libarchive WASM |
| Images: PNG/JPEG/WebP/BMP/TIFF/GIF/ICO/AVIF output | `image` / `webp` / AVIF | Canvas + `core-image` WASM |
| Image Compress (PNG palette, target size) | `core-image` (Rust) | `core-image` WASM worker |
| HEIC/HEIF input | macOS `sips` | heic2any |
| SVG input | resvg | browser SVG decode + Canvas |
| Media inspect/trim/crop/resize/rotate/speed/compress/convert | `ffmpeg` sidecar | `ffmpeg.wasm` |
| Media proxy/waveform/filmstrip | `ffmpeg` sidecar | `ffmpeg.wasm` + Web Audio |
| Typst documents | `typst` sidecar | typst.ts WASM + local fonts |
| QR PNG/SVG | `qrcode` Rust | `core-qr` WASM |
| Fonts TTF/OTF/WOFF/WOFF2 | FontFace API | FontFace API |
| Font details (family, style, version, glyphs) | `fontInfo.ts` | `fontInfo.ts` |
| Install Font | `fonts.rs` (copies to ~/Library/Fonts) | Download instead |
| Batch output names | `naming.ts` rule, mirrored by the Rust suffixes | `naming.ts` |

Fonts used by `generator.typ` are bundled under
`apps/desktop/static/desk-assets/typst-core/fonts/`. The Typst compiler and
ffmpeg cores are lazy-loaded and excluded from the service-worker precache.

## Platform differences

These are mechanics, not missing capabilities:

- Native uses real folders and OS dialogs. Browser uses OPFS/IndexedDB, file
  pickers and the File System Access API where available.
- Save writes into the open file on native, keeping the opened version for 7
  days for Revert to Original. In the browser, Save keeps edits in browser
  storage and Download writes a file.
- Batch outputs go next to the originals on native, or into Files in the
  browser, unless a folder is chosen. Both name them the same way
  (`photo-resized.jpg`).
- Transform edits change the open file on both and are kept with Save. Convert
  to… asks where to save on native and adds the new file to Files in the
  browser; Split File writes a "<name> parts" folder on native and adds the
  parts to Files (with Download All) in the browser.
- Archive Extract writes a folder named after the archive next to it on
  native; in the browser it adds the files to Files. Extract to… asks in both.
- Document windows offer Open in Default App and Show in Finder on native,
  Download in the browser. Fonts offer Install Font on native, Download in the
  browser.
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
- `pnpm test` — 66/66, including a Transform test that keeps the native menu's
  ids, labels and order equal to the shared list, a Batch test that keeps the
  Rust and TypeScript output suffixes equal, a format-coverage test against the native
  extension list, a capability-registry gate that fails if anything is still
  `planned` or unavailable on one platform, a workspace-boundary test that
  keeps shared views free of Tauri, web-state and shell imports, and a
  vocabulary test that bans retired words and engine names in UI copy.
- Native Rust — 97/97.
- Shared cores — PDF, table (32), office, text (17), archive, image and QR fixtures pass.
- axe WCAG 2.1/2.2 A/AA — clean for desk, palette, dialogs, document, image,
  archive, media, font, generator and batch surfaces in light and dark (rerun
  after the redesign; see `ACCESSIBILITY.md`).
- Lighthouse — 1.0 Accessibility, Best Practices and SEO on `/desk` and
  `/download`.

## Remaining architecture work

Feature parity is complete. Table, text, font, document, archive, image, PDF,
batch, generator and media workspaces now have one shared view each, and the Transform panel is shared by Spreadsheet and Text, with native
and browser adapters for file access, dialogs and engine calls. What remains is
release verification, the native PDF sample-page cleanup and the documented
media adapter differences (browser metadata is probed from media elements and
some native extract/convert commands are not cancelable).
