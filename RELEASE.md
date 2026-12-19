# EditFiles 1.3.1-unsigned — macOS release

Built for Apple Silicon (arm64), macOS 14.4+. Licensed under **GPL-3.0-or-later** (`LICENSE`). Unsigned and not notarized.

Release: <https://github.com/vinchtech/editfiles/releases/tag/v1.3.1-unsigned>  
Pinned engines: <https://github.com/vinchtech/editfiles/releases/tag/engines-v1>

## What's new in 1.3.1

- **Stability with concurrent external edits (AI agents, build tools, formatters):**
  - Fixed a macOS release crash (`SIGABRT`) when an open file changed on disk while WebKit requests were in flight (`panic = "unwind"` so `wry`'s `WKURLSchemeHandler` catches cancelled-task exceptions cleanly).
  - Hardened live reload with a dedicated `DiskWatcher`: detects nanosecond mtime and Unix inode changes, coalesces rapid write bursts over a 400 ms settle window, retries transient read failures with backoff, tolerates atomic-replace unlinks, surfaces a non-destructive banner if a file is moved or deleted, and never clobbers unsaved edits.
  - Added cache-busting `asset://` URLs across PDF, image, font, and media hosts, preserved PDF page/zoom across reloads, fixed non-raw text views (Markdown preview, formatted view, JSON tree) on reload, and switched `read_text_file` to bounded reads.

## What's new in 1.3

- **Larger archives:** the native app opens archives up to 16 GB and extracts up to 100,000
  files; the browser lists archives by ranged reads, extracts ZIPs up to 4 GB and other
  archives up to 16 GB. Extraction is atomic, and zipped logs are no longer mistaken for
  zip bombs.
- **Larger images:** images can be edited up to 300 MP on the Mac and 100 MP in the browser,
  with a fast preview first.
- **Larger documents:** document text is read from the text parts only, up to 256 MB, so a
  media-heavy DOCX/PPTX opens without decoding its images.
- **Larger text, logs and CSV:** text opens up to 2 GB (read-only over 64 MB), 1 GB CSV
  transforms run through DuckDB, and the browser cap is 700 MB.
- **Batch checks sizes per file:** large files are reported as “too large” instead of
  failing the whole batch, and web batch reads one file at a time.
- **Versioned engines:** FFmpeg, Typst and DuckDB are served from content-hashed paths with
  immutable caching; the Worker's R2 list is generated from the staged files.
- **Text editor:** syntax highlighting for JSON, YAML, XML, HTML, CSS, JavaScript,
  Markdown, Python, Rust and SQL, and a collapsible tree view for JSON, YAML and XML.
- **File details:** the Mac app shows a file's real type, details and SHA-256, and New from
  Clipboard makes a file from what you copied.
- **Usage stats and error reports, browser version only:** editfiles.app counts visits
  without cookies (statsfor.app) and sends scrubbed error reports (alertfor.app); neither
  includes file names, file contents or personal identifiers. The Mac app stays offline.
- **Fixes:** a 60 MB XLSX shows a reading message instead of appearing stalled; a 250 MP
  native image edit completes without the image-library size limit; a 770 MB PDF save-back
  replaces the original and keeps Revert.

## Artifacts

| File | Size | SHA-256 |
|---|---:|---|
| `EditFiles-1.3.0-unsigned-aarch64.dmg` | 61.76 MB | `ec4b3ca3dc411fdd3e1bc18e7d4d94e58cc269b88c937d09f4d82944c9529d9e` |
| `EditFiles-1.3.0-unsigned-aarch64.zip` | 56.25 MB | `17e9b054406d2daa962cb46d0924cd1890ab3107291c7795d8e5f1677e88b159` |
| `EditFiles-Manual-Test-Kit.zip` | 2.92 MB | `23b02caf356388fa8679abfd656220e716fa6d003586f7a78cd6da8ff4e1b1a2` |
| `EditFiles-1.3.0-unsigned-source.tar.xz` | 63.80 MB | `379074c8aa0f06d2ff405342db9a7ea964f2ab28caba74693cf70ec272d0130d` |

`dist/SHA256SUMS` is generated alongside all four artifacts by `python3 scripts/package-macos-release.py`.

The app bundle itself is **122.62 MiB** (1.2 was 76.07 MiB; 1.3 adds the native DuckDB engine for large CSV transforms) because it carries:
- Minimal GPL-3.0-or-later **FFmpeg 7.1.6** (**11 MiB**, `--enable-gpl --enable-version3 --disable-nonfree --disable-network`; no `ffprobe`, no `ffplay`),
- Official **Typst 0.15.1** (**43 MiB**, `Apache-2.0`, SHA-256 verified),
- Minimal **libarchive `bsdtar 3.8.11`** (**768 KB**, `BSD-2-Clause`, RAR/RAR5 read-only),
- Bundled GPL legal notices (`LICENSE`, `THIRD_PARTY_NOTICES.md`, `engines.lock.json`) in `EditFiles.app/Contents/Resources/legal/` (plus `LICENSE`, `THIRD_PARTY_NOTICES.md`, and `SOURCE_OFFER.txt` at the root of the DMG).

No Intel slices or `ffprobe` binary are included. Upstream source tarballs (and published `typst` binary/archive digests) are SHA-256 pinned in `apps/desktop/scripts/engines.lock.json`, and `scripts/build-ffmpeg.sh` / `scripts/build-libarchive.sh` build with fixed prefixes and `SOURCE_DATE_EPOCH`.

## What's new in 1.2

- **Transform for text and spreadsheets:** a Transform menu and panel with:
  - **Spreadsheet:** Clean up (trim, dedupe, fill, split and join columns), Reshape,
    Convert to…, Save as XLSX, and Inspect.
  - **Text:** Lines, Case and character tools, Encode/Decode, line endings, and regex Find.
  - **Structured data:** JSON, YAML, XML and NDJSON pretty-print, minify, validate and
    convert, plus a Markdown preview with HTML and PDF export.
  - **Files:** Append Files, Merge with File and Split File, and Batch for text and
    spreadsheets.
- **Visual redesign:**
  - shared sizes, spacing and status colours, with one side rail, footer and control style
    in every workspace;
  - fewer dividers and better alignment;
  - layouts that fit narrow windows and phones in the browser version;
  - submenus in the menu bar, Undo and Redo for workspace history in the Edit menu, and
    commands in Title Case.

## What's new in 1.1

The whole app was redesigned around one save model and one vocabulary, on both the Mac app
and the browser version at editfiles.app (docs/REDESIGN.md):

- **Saving:** Save writes to the open file, Save a Copy… and Export… write new ones, and
  "Edited" plus Revert to Original show where you are. Undo names its step ("Undo Crop"),
  including in the menu bar.
- **Home, New and Templates:** a new Home window, a New chooser, and templates.
- **Mac menus and windows:** a full menu bar with a Tools menu per workspace, a title menu
  (Rename, Show in Finder, Revert), and Settings.
- **Workspaces:**
  - **PDF:** live page edits with thumbnails and Export.
  - **Spreadsheet:** grid keys, find, sort, and Export All Sheets as CSV.
  - **Text:** Find and Replace, plus encoding and line-ending status.
  - **Image:** Compress to a size, Compare, and Export. Strip metadata now also works on
    GIF, keeps the photo's orientation, and says what it removed.
  - **Video & audio:** Remove audio, In/Out ranges for extracts, and an estimated size and
    Quality choice before Export.
  - **Archive:** open entries, extract a selection, and archives with a single file open
    that file directly.
  - **Document and font:** a read-only preview with text export; Install Font.
  - **Batch:** outputs go next to the originals, the start button names the job, and
    results show before → after sizes. Images gain Rotate/Flip and Strip metadata.
- **Copy and accessibility:** Help and copy were rewritten, and an axe accessibility pass
  was run in light and dark.

Automated checks for this release: **94 Rust tests** (`cargo test`), **51 frontend unit
tests** (`pnpm test`), `pnpm check` with 0 errors, plus the release audit and smoke test
(`scripts/audit-macos-release.py`, `scripts/smoke-macos-release.py`). The sections below
describe the 1.0 baseline and still apply.

## Install

1. Open the DMG and drag EditFiles to Applications.
2. The build is unsigned. On first launch use right-click → Open, or
   System Settings → Privacy & Security → Open Anyway.
3. **macOS 14.4 or newer**, Apple Silicon (`LSMinimumSystemVersion = 14.4`).

No account, network connection or extra engine install is needed. All processing
stays on this computer.

## Manual test kit

`dist/EditFiles-Manual-Test-Kit.zip` contains **79 generated files** across
documents, tables (including legacy `.xls`), images (including `.avif` and `.heic`),
audio, video (including a rotated-metadata fixture), archives (including `sample-v4.rar`
and `sample-v5.rar`), text and fonts, plus `Launch EditFiles.command` and `CHECKLIST.md`
(copied from `scripts/test-kit/CHECKLIST.md`). All files are generated; no personal
documents are included.

## What was verified

- **Build, audit & packaging**: `pnpm tauri build --bundles app` (**73.03 MiB**),
  `python3 scripts/package-macos-release.py` (repeatable DMG via `hdiutil` with
  `LICENSE`, `THIRD_PARTY_NOTICES.md`, and `SOURCE_OFFER.txt`, ZIP, 79-file manual
  test kit ZIP, `EditFiles-1.0.0-unsigned-source.tar.xz`, and `dist/SHA256SUMS`), and hardened
  `python3 scripts/audit-macos-release.py` (4 arm64 Mach-O files — `editfiles`,
  `ffmpeg`, `bsdtar`, `typst` — system libraries only, exact sidecar version checks,
  GPL-3.0-or-later `ffmpeg -L` with zero `--enable-nonfree`, no `ffprobe`, and
  bundled `Contents/Resources/legal/` files).
- **Release smoke & Info.plist checks**: `python3 scripts/smoke-macos-release.py`
  verified both the release `.app` (PDF + XLS + MP4) and the app inside the
  mounted read-only DMG (`--generator` + PDF, plus DMG-root `LICENSE`,
  `THIRD_PARTY_NOTICES.md`, and `SOURCE_OFFER.txt`), along with bundled `typst`,
  `ffmpeg`, and `bsdtar` (real RAR4 & RAR5 listing and extraction). Verified
  `LSMinimumSystemVersion = 14.4` and macOS-only `heic`/`heif` associations in
  `Info.plist`.
- **Automated tests & license gates**: **71 Rust tests** (`cargo test`, 0 warnings),
  **6 frontend unit tests** (`pnpm test`), `pnpm check` (0 errors, 0 warnings),
  `python3 scripts/verify-pnpm-licenses.py` (63/63 packages GPL-3.0-or-later
  compatible), and `apps/desktop/src-tauri/deny.toml` (`sevenz-rust` replaced by
  maintained `sevenz-rust2 0.26.0`, clearing `RUSTSEC-2026-0246`).
- **Native Print**: `print_window` Tauri command (`WebviewWindow::print()` /
  macOS `NSPrintOperation`) verified live with a real macOS print sheet showing
  clean `@media print` output over `sample-3-page.pdf`.
- **PDF search**: `Cmd+F` and the Page-rail Find action search the PDF.js text
  layer, jump to matching pages, highlight matching text, and step through
  previous/next hits. Verified live against `sample-3-page.pdf` with two
  “Payment” matches on page 3.
- **Images, AVIF & metadata**: Pure-Rust `avif-decode 3.0.0` (`rav1d`) verified
  with real AVIF open/inspect/preview in the built release `.app` (`1200 × 800`,
  5 KB) plus round-trip AVIF batch conversion tests; lossless EXIF/IPTC/XMP/comment
  stripping (`img-parts 0.4.2`) verified on JPEG, PNG (`eXIf`/`tEXt`/`iTXt`), and
  WebP (`EXIF`/`XMP `, with `VP8X` cleanup) without re-encoding pixels, using the
  active working copy's extension and rejecting mismatched target extensions;
  cooperative mid-file image-batch cancellation verified leaving zero output or
  temp files.
- **Archives & RAR**: ZIP/TAR/TGZ/GZ/7Z (`sevenz-rust2`) list/extract/create, plus
  `BSD-2-Clause` `libarchive` (`bsdtar 3.8.11`) RAR4 and RAR5 read-only list and
  staging-verified extraction tested against real `fixtures/sample-v4.rar` and
  `fixtures/sample-v5.rar` via the bundled `bsdtar` sidecar, plus real-RAR
  path-traversal/symlink blocking, encrypted RAR4/RAR5 password errors, and
  corrupt RAR4/RAR5 error tests.
- **Text encoding**: `encoding_rs` + `chardetng` verified on UTF-16LE BOM and
  Windows-1252 text while preserving binary NUL rejection.
- **Batch workspace & Media**: Top-level `BatchWorkspace` (Images + Media tabs)
  verified with AVIF + PNG queueing, folder scanning, and minimal GPL FFmpeg
  (WebM VP9+Opus, MP3, GIF palette, WMV H.264/AAC proxy, speed factors
  `0.25×`–`4×`, mixed batch errors, collision-safe `-2`, and cancel cleanup).
- **Safety & provenance**: Explicit local-only CSP, narrowed `$APPCACHE/**` asset
  protocol scope with per-file `allow_file`, atomic temp-file + rename writes,
  `destination == source` refusal, and release-mode removal of `PATH`/Homebrew
  sidecar fallbacks.

## Known limits (single source of truth)

- **Unsigned macOS build.** This release is intentionally named
  `1.0.0-unsigned`. No Apple Developer ID certificate or notarization credentials
  are available, so Gatekeeper will warn on first launch. Signing entitlements
  and a prepared signing script remain in
  `apps/desktop/src-tauri/Entitlements.plist` and
  `scripts/sign-macos-release.sh`; see `SIGNING.md`.
- **Windows is configured, not interactively verified.** CI (`engines.yml` +
  `windows.yml` with MSYS2 MinGW64 toolchain for sidecar builds), NSIS packaging,
  `audit-windows-release.py`, single-instance forwarding, `CREATE_NO_WINDOW`, and
  macOS-only HEIC scoping are in the repo, but no Windows 10/11 host/VM or GitHub
  remote run has verified installation, DPI, codecs, or Windows Authenticode
  signing yet. See `WINDOWS.md`.
- **DOC and PPT** require a headless LibreOffice engine; opening them displays an
  honest read-only message. Office layout editing and Office → PDF conversion are
  not implemented (DOCX/PPTX/ODT/ODP/RTF/EPUB open as read-only text preview).
- **RAR** is read-only listing and extraction via bundled `libarchive` (`bsdtar`);
  RAR creation is not supported, and password-protected RAR archives return an
  honest error.
- **HEIC** editing is macOS-only (ImageIO/`sips`); Windows returns an honest
  unsupported boundary pending patent review.
- **PDF forms, annotations, digital signatures, and OCR** are not implemented
  (deferred to post-1.0: PDFium, `qpdf`, Tesseract). Cryptographic PDF signing
  requires a user certificate flow and PDF signing engine; drawn images are not
  faked as signatures.
- **PDF compression** re-saves streams with `lopdf` and does not downsample
  embedded images; the Compress panel states this explicitly and reports real
  before/after byte sizes. Password-protected PDFs remain read-only.
- **Media working copies** are re-encoded H.264/AAC intermediates; repeated edits
  can compound generation loss and long files use cache space until reset or
  window/app close. Batch crop is intentionally omitted (framing is per file).
- **Auto-updater** is not implemented (deferred pending signed macOS and Windows
  releases; see `SIGNING.md`).
- **Codec patents:** GPL-3.0 covers copyright, not third-party media codec
  patents (H.264, HEVC, AAC); see `THIRD_PARTY_NOTICES.md`.
