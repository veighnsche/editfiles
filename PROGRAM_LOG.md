# Engine program

Goal: all seven workspaces and all 57 file types, with real local engines.

## Protocol
- Blocks in order: Canvas, Table/Office, Archive, Media, PDF advanced, Generator,
  Windows, tool parity, release hardening.
- Each block ends green: checks, tests, release build, screenshots, commit and tag.
- Hard blockers are marked read-only and the next block continues.
- Origins are never overwritten. No fake sizes or simulated engine results.

## Status

- [x] B01 Canvas image engine — core
- [x] B02 Table/Office
- [x] B03 Archive
- [x] B04 Media
- [x] B05 PDF advanced
- [x] B06 Generator
- [ ] B07 Windows — configured; needs a Windows host/CI run
- [x] B08 Tool parity
- [x] B09 Release hardening — unsigned
- [x] B10 Batch-first workspace
- [x] B11 macOS v1.0.0-unsigned

## B11 macOS v1.0.0-unsigned

Implemented:
- Added in-document PDF search: `Cmd+F` and the Page-rail Find action scan the
  PDF.js text layer, jump to matching pages, highlight matches, and step through
  previous/next hits. Verified live on `sample-3-page.pdf` with two “Payment”
  matches on page 3.
- Published the public source/engine repository at
  `https://github.com/veighnsche/editfiles`.
- Published the pinned `engines-v1` GitHub Release with minimal GPL FFmpeg
  7.1.6, BSD-2-Clause `bsdtar` 3.8.11, complete corresponding source tarballs,
  licenses, `engines.lock.json`, `SHA256SUMS.txt`, and exact build scripts.
- Repointed `engines.lock.json` at the GitHub release assets; a clean
  `fetch-engines.mjs` run downloads and verifies both engine archives.
- Raised the app version to 1.0.0 and named the unsigned release
  `1.0.0-unsigned`; packaging defaults to
  `EditFiles-1.0.0-unsigned-*` and a signed future build can override
  `EDITFILES_RELEASE_VERSION`.
- Updated the signing script for `bsdtar` and versioned signed artifacts.

Verified:
- `pnpm check` clean; 71 Rust tests pass; 6 frontend tests pass.
- Release build: 73.03 MiB app, 41.49 MB DMG, 37.68 MB ZIP,
  28.57 MB source archive.
- `audit-macos-release.py` passes with four arm64 Mach-O files, pinned sidecar
  hashes, GPL-only FFmpeg and no `ffprobe`.
- `smoke-macos-release.py` passes for the `.app` and mounted DMG, including
  Typst, FFmpeg, bundled `bsdtar` against real RAR4/RAR5 fixtures, and legal
  files.

Limits:
- The release is unsigned and not notarized by decision; Gatekeeper requires
  right-click → Open.
- Windows, PDF forms/annotations/OCR, Office layout, and a signed updater remain
  post-v1 work.

## B10 Batch-first workspace

Implemented:
- New top-level Batch workspace, opened from Home, the command palette or a
  multi-file/folder drop. No document needs to be open first.
- Separate Images and Media queues; a mixed drop opens a type chooser.
- Image batch: resize (pixels/percent, preserve aspect, optional upscale) and
  convert/compress with “Keep original” or an explicit format. Backed by a new
  cancellable `batch_images` job that emits real per-file progress.
- Media batch: compress, resize, rotate, speed and convert, using the existing
  cancellable `batch_media` job. Crop remains per file.
- Recursive folder scan with hidden/symlink skipping, a 2,000-file cap and an
  explicit skipped-file count. `batch_files_info` provides real names and bytes.
- Results view with actual output bytes/dimensions/duration, per-file failures,
  retry failed, start another, and a Home return. No fake estimated sizes.
- Removed the old file-first Batch modal from the media workspace and the
  “Batch resize” action from the image workspace. No Batch action requires an
  open file.

Verified:
- `cargo test`: 58 tests pass, including image batch output, target dimensions,
  collision naming and folder scan.
- `pnpm test`: 6 tests pass, including batch input classification.
- `pnpm check`: clean.
- Browser preview: Home batch cards, empty Image/Media setup, populated queue,
  destination gating, results table; light and dark themes at 800px and the app
  1280px window.

Limits:
- Batch crop is intentionally omitted (framing is per file).
- The new workspace still needs a manual release-app run on macOS and Windows.
- Image batch cancellation stops between files; an in-flight single image may
  finish before the job reports canceled.

## B01 Canvas image engine

Implemented:
- Rust image engine: inspect, resize (pixels/percent, preserve aspect), crop,
  rotate/flip, convert, compress, batch resize.
- Real working copy per operation; originals untouched; cache paths in app cache.
- PNG, JPEG, WebP, BMP, TIFF, GIF and ICO decode/encode; AVIF output is enabled, while AVIF input still needed an optional decoder at B01 (historical — superseded in 1.0 below with pure-Rust `avif-decode`).
- Lossy JPEG and WebP quality. Batch writes actual per-file results.
- Image workspace: real preview, fit/actual size, resize/crop/rotate/flip/convert/compress,
  undo/redo, reset, save-a-copy. Actual output dimensions/bytes shown. Batch lives in
  the separate B10 Batch workspace.

Verified:
- 1200x800 fixture → resize 600x400 → crop 300x200 → rotate to 200x300 → JPEG 70%.
- Batch resize to WebP 320px, actual 1830 bytes.
- `pnpm check` clean; Rust tests pass.

Limits:
- SVG transforms, animated GIF, HEIC and PSD need extra engines; preview/read-only for now.
- AVIF output honors the quality setting; AVIF input remains an honest decode error until the decoder is enabled.


## B02 Table/Office

Implemented:
- CSV/TSV loaded into a real editable grid; save active sheet as a CSV copy.
- XLSX/XLS/ODS read through calamine, sheet tabs, cells and real row/column counts.
- Active sheet can be saved as CSV; the original workbook is untouched.
- DOCX, PPTX, ODT, ODP and EPUB text extraction through the ZIP/XML package.
- Document text preview is read-only; legacy DOC/PPT/RTF and layout/editing remain an engine block.
- Table import limits: 200 rows, 30 columns per sheet, with a visible truncation note.

Verified:
- sample.xlsx: 2 sheets (People, Totals), real cells.
- sample.csv: editable table, 4 columns.
- sample.docx: real paragraph extraction.
- 14 Rust tests pass; pnpm check clean.


## B03 Archive

Implemented:
- ZIP and TAR/TGZ listing with real names, sizes and folders.
- ZIP and TAR/TGZ extraction with traversal protection and a chosen output folder.
- GZ single-file decompression.
- ZIP creation from selected files and folders, deflated, originals untouched.
- At B03, RAR and 7Z were read-only boundaries pending optional engines (historical — 7Z added in B08 and migrated to `sevenz-rust2` in 1.0; RAR/RAR5 read-only extraction added via bundled `libarchive` `bsdtar` in 1.0 below).

Verified:
- sample.zip listed and extracted; archive screenshot.
- Created a ZIP from sample.md, listed it back, entries match.
- 16 Rust tests pass; pnpm check clean.

## B04 Media

Implemented:
- ffprobe inspection: real duration, container, codecs, dimensions, audio/video flags.
- ffmpeg trim (stream copy), audio extraction (M4A/MP3/WAV via extension), frame export to PNG.
- Media workspace shows the real details and Trim / Extract audio / Extract frame actions.
- Every operation writes a new file; the original media is never changed.

Verified:
- sample-video.mp4 (1200x800, h264 + aac, 1.0s) inspected from the engine.
- Trim 0.2–0.8s produced a 0.8s MP4; audio produced M4A; frame produced a real 1200x800 PNG.
- 16 Rust tests pass; pnpm check clean.

Limits (historical — at B04):
- ffmpeg/ffprobe were resolved from the system at B04; bundling moved to arm64 `ffmpeg`
  in `Contents/Resources/bin` in B09 and ffprobe was removed after the Apple silicon audit.
- Transcoding presets, GIF creation, timeline, waveform/filmstrip and core edits were
  added in B08 and the post-release Media blocks below.


## B05 PDF advanced

Implemented:
- Combine two or more PDFs in the order chosen, with move up/down in the panel.
- Split every page into its own PDF in a chosen folder; existing output names get a
  numeric suffix instead of being overwritten.
- Extract selected pages/ranges (for example 1-3, 5) into one new PDF in the order given.
- Rotate the current page or every page by 90/180/270 degrees into a copy.
- All operations copy page objects and resources through lopdf and write a new file.
  A source can never be chosen as the destination.

Verified:
- 3-page fixture: extract [2, 1] produced a 2-page PDF.
- Combining the fixture with itself produced a valid 6-page PDF.
- Rotating page 1 wrote Rotate 90; splitting produced 3 one-page PDFs.
- 20 Rust tests pass; pnpm check clean; Split, Combine and Rotate panels screenshotted.

Limits:
- Form fields, annotations, digital signatures and text editing still need PDFium.
  Sign remains an honest "next phase" boundary; nothing is simulated.
- Password-protected PDFs stay read-only until unlocked.


## B06 Generator

Implemented:
- A real Generator window: form on the left, live PDF page in the centre, export on the right.
- Invoice, receipt and quote from the same form: parties, number, dates, currency,
  line items, discount, tax and notes. Totals are computed by the template.
- Résumé with identity, profile and repeatable experience entries.
- Typst compiles the actual PDF; the preview is that PDF rendered with PDF.js.
  Edits regenerate after a short debounce, and the shown size and pages are real.
- Save PDF and save document data (JSON) to a chosen location.
- QR codes: real encoder, live PNG preview, PNG or SVG export at 256/512/1024 px.
- Contact cards: vCard 3.0 preview and .vcf export.
- Entered from the Start task "Create a document" and the command palette.

Verified:
- Invoice, receipt, quote and résumé each compiled to a valid one-page PDF.
- A scripted edit of the From field updated both the form and the rendered PDF.
- QR PNG and SVG outputs are non-empty; vCard text preview matches the form.
- 22 Rust tests pass; pnpm check clean; five generator screenshots.

Limits (historical — at B06):
- Typst was resolved from the system at B06; bundling moved to arm64 `typst` in
  `Contents/Resources/bin` in B09. Without the engine the preview shows the error
  instead of a fake document.
- There is one US Letter layout per document type; custom themes and barcodes are later.


## B07 Windows (configured, verification blocked)

Implemented:
- File associations for PDF, images, Office/EPUB, spreadsheets, text/code, archives,
  media and fonts in `tauri.conf.json` (macOS Info.plist and Windows registry).
- Startup file arguments open real files; a helper test covers flags and missing paths.
- `tauri-plugin-single-instance` forwards a second launch's file arguments to the
  running app on Windows and Linux.
- Cold-start "Open With" on macOS now works: the Open event arrives before `setup`,
  so paths are queued and drained once the app state exists. Verified with the release
  app and Finder (`open -a EditFiles.app sample-3-page.pdf`).
- NSIS per-user installer, WebView2 download bootstrapper, and a Windows CI workflow
  that runs type-check, Rust tests, builds the installer and uploads artifacts.
- `WINDOWS.md` documents the build, verification matrix and known gaps.

Still blocked:
- No Windows machine or VM is available here, and no CI runner ran the workflow yet.
  Interactive install, WebView2 bootstrap, DPI, dialogs, media codecs and SmartScreen
  remain unverified. Do not call Windows green until the workflow and a VM run pass.
- Windows installers are unsigned (B09).


## B08 Tool parity

Implemented:
- 7Z listing, extraction and creation through `sevenz-rust`, with the same traversal
  protection as ZIP and TAR. Password-protected archives report a real error.
- TAR and TAR.GZ creation, plus single-file GZ compression. ZIP, TAR, TGZ, GZ and 7Z
  can all be read and extracted; ZIP, 7Z, TAR, TGZ and GZ can be created.
- RTF text extraction: cp1252 escapes, `\u` escapes, paragraphs/tabs, destination
  groups such as font tables, stylesheets and images skipped.
- SVG support: `resvg` rasterizes with system fonts for preview and editing; resize,
  crop, rotate, convert and batch now work on SVG. The original vector file is never
  changed; the rail says the preview is rasterized.
- HEIC support on macOS through ImageIO (`sips`) for preview and transforms; real
  1200x800 decode verified. Windows still needs a HEIC codec.
- Media conversion: MP4 (H.264), WebM (VP9), MP3, WAV and looping GIF (12 fps, 640px).
- Image batch and HEIC/SVG tools show actual output dimensions and bytes.

Verified:
- 7Z: created from fixture files, listed (3 entries), extracted; screenshot.
- TAR, TAR.GZ and GZ: created, listed and extracted in tests.
- SVG: 640x400 preview with text; transforms produced 600x375 -> 300x200 -> 200x300
  JPEG and a 320x200 WebP batch.
- HEIC: 1200x800 preview and the same transform chain, batch WebP 320x213.
- RTF: real paragraphs, café and € extracted; screenshot.
- Media: GIF 640x427 and MP3 produced from the MP4 fixture.
- 27 Rust tests pass; pnpm check clean; release app 15.15 MiB and opens 7Z via Finder.

Format coverage (the 57 listed types):
- 54/57 have real open/preview or extraction plus the relevant tools on macOS.
- DOC and PPT still need a LibreOffice headless engine.
- At B08: RAR was still blocked pending an engine (historical — superseded in 1.0 below by bundled `BSD-2-Clause` `libarchive` `bsdtar` for read-only RAR/RAR5 listing and extraction).
- HEIC is macOS-only until the Windows HEIC codec is bundled (B09).


## B09 Release hardening

Implemented:
- Bundled sidecars in the app: Typst 0.15.1, static ffmpeg 6.0 and ffprobe 4.4 under
  `Contents/Resources/bin`, mapped by `bundle.resources`.
- `scripts/fetch-engines.mjs` copies ffmpeg/ffprobe from the pinned npm packages and
  finds or downloads the matching Typst release. `beforeBuildCommand` runs it; dev
  builds still use system tools. The Windows workflow uses the same script.
- Tool lookup now checks `bin/<name>` and `bin/<name>.exe` first on both platforms.
- Unsigned macOS release candidate: 174 MB app, 76 MB DMG, 69 MB ZIP, SHA-256 sums.
- The Tauri DMG bundler timed out in Finder AppleScript, so the DMG was created with
  `hdiutil` from the same app bundle and an Applications symlink.
- `THIRD_PARTY_NOTICES.md`, `SIGNING.md`, `RELEASE.md` and `README.md`.
- A `--generator` launch flag for release smoke tests.

Verified:
- Release app and the app inside the mounted DMG render an invoice with the bundled
  Typst; the mounted DMG screenshot is `b09-dmg-generator`.
- Bundled ffmpeg produced a real 640x427 GIF from the fixture video.
- Finder opens PDF, 7Z and HEIC files into the release app, including cold start.
- 27 Rust tests pass; `pnpm check` clean; release app 174.21 MiB.

Not verified / blocked:
- The build is unsigned and not notarized. No Developer ID certificate is available;
  `SIGNING.md` has the exact steps. Gatekeeper will warn.
- Windows installer and interactive checks still need the CI workflow and a VM.
- At B09: DOC/PPT needed LibreOffice; RAR was blocked (historical — RAR/RAR5 read-only extraction added in 1.0 below); HEIC on Windows needs a codec; PDF forms,
  signatures and OCR need PDFium/Tesseract; Office layout conversion is not implemented.
- CSP is still null and the asset protocol scope is broad. No remote content is loaded.


## Post-release: Apple silicon cleanup

- The macOS 28 Rosetta cutoff prompted an architecture audit. The app and Typst were
  arm64, but the bundled ffprobe from `ffprobe-static` was x86_64.
- ffprobe was removed. Media inspection now parses the arm64 ffmpeg probe output for
  duration, container, stream codecs and dimensions, with tests for MP4, WMV and
  cover-art handling.
- The app bundle dropped from 175.74 MiB to 102.78 MiB; the DMG is 52 MB and the ZIP
  48 MB. Every bundled executable is arm64, so no Rosetta prompt and no macOS 28
  breakage.
- Video-extension routing was fixed at the same time: m4v, wmv, flv, mpeg and mpg now
  use the video player instead of the audio player.
- 30 Rust tests pass; the manual test kit was used to verify WMV and MKV inspection
  and the honest unsupported-playback message.
- `scripts/audit-macos-release.py` now audits every Mach-O in the app, requires arm64,
  rejects Homebrew-linked binaries and stray ffprobe. `fetch-engines.mjs` refuses a
  macOS build that is not Apple silicon and checks the sidecar architectures.


## Post-release: Media workspace shell

Implemented:
- The approved media mockup is now the real workspace: 220px tool rail, dark
  preview/transport, timeline with real ruler, in/out handles, playhead, zoom and
  snap, and a 300px trim inspector with a fixed action footer.
- `MediaWorkspace`, `MediaTimeline`, `MediaInspector`, `Waveform`, media helpers
  and a dedicated media icon sprite live under `apps/desktop/src/lib/media/`.
  `FileWorkspace.svelte` no longer carries the old native media player.
- Probe now reports container, start time, fps, frame count, video/audio codecs,
  audio rate and channels; MP4 no longer displays as “MOV”.
- A shared async ffmpeg job runner adds progress events, cancellation, temp-file
  cleanup and Windows no-console flags. Preview jobs are cached by a hashed file
  fingerprint; nothing is written into the user's folder.
- Real waveform peaks from 8 kHz mono PCM, real filmstrip sprites (6 frames, 160x90),
  and real proxy previews (H.264/AAC MP4 or AAC M4A) for WMV, MKV, AVI, FLV, MPEG,
  HEVC and Ogg/Opus/WMA.
- Accurate and fast-copy trim, MP4/MOV/WebM/M4A/MP3/WAV output, resolution/quality/
  audio options, actual output duration and bytes, keyframe-drift reporting, and
  no-overwrite checks. Exports are written to a temp file and renamed only on success.
- Shell media mode with real undo/redo for committed in/out changes, disabled states,
  command-palette actions, footer status, and `Local only` instead of `Offline`.
- Extended routing for m4v, wmv, flv, mpeg, mpg, wma, aiff and opus in the frontend,
  open dialog, drag/drop and Tauri file associations.

Verified:
- Direct MP4/MP3 playback, WMV/MKV/HEVC proxy playback, audio-only layout, vertical
  source, no-audio source, portrait/landscape preview scaling, zoom to 400%.
- Real waveform and filmstrip for the 10s, WMV and audio fixtures; quiet fixtures
  render honestly rather than being amplified.
- In/out via keyboard and pointer drag, frame snapping, undo/redo through the macOS
  menu and shell, selection dimming, loop and playback.
- Accurate trim export (real bytes/duration) and fast-copy export (keyframe drift
  reported); cancel during trim leaves no partial file and no destination.
- DMG launch: media workspace and WMV proxy work from the mounted read-only image.
- 40 Rust tests pass; `pnpm check` clean; release app 102.92 MiB; arm64 audit passes
  (app, ffmpeg, Typst; no ffprobe).

Limits (historical — superseded by "Media core edits" below):
- At the shell-only milestone, crop, resize, rotate, speed, compress and batch media
  were disabled with a tooltip; all six were implemented in the next block below.
- Audio/Frame/GIF/Format panels operate on the whole file and say so. Trim is the
  range-aware tool.
- Windows media preview remains unverified on a Windows host.


## Media core edits: crop, resize, rotate, speed, compress, batch

Implemented:
- Applied working-copy editing. Crop/resize/rotate/speed/compress write a cached
  H.264/AAC intermediate and leave the original untouched; undo/redo restores the
  previous working version and the in/out range. Reset to original is undoable.
- Working copies live under `app_cache/media-working/<session>/`, are removed when
  the window closes, and stale sessions are pruned after 24 hours.
- Crop uses a draggable preview overlay with rule-of-thirds, aspect presets and
  numeric X/Y/W/H fields. Resize supports pixels/percent, keep proportions and an
  allow-upscale guard. Rotate supports 90°/180°, left/right and flips.
- Speed uses `setpts` plus an `atempo` chain, preserving pitch, and rescales the
  timeline selection. Compress exposes Smaller/Balanced/Best, max height and audio
  bitrate, and reports the real before/after bytes.
- Display-rotation metadata is parsed and normalized; a rotated fixture verifies
  upright display and no double rotation.
- Batch applies Compress, Resize, Rotate, Speed or Convert to multiple originals
  in a chosen folder. Names are collision-safe, progress is per-file overall,
  cancel stops the running item, and per-file errors are reported.
- Export/trim/exact-copy now use the current working file. Fast copy reports
  keyframe drift; accurate mode reports actual duration and bytes.

Verified:
- Crop 1200×800 → 800×800 at the selected square.
- Resize 50% → 600×400; rotate 90° → 400×600; speed 2× → 5.08s; compress
  54 KB → 52 KB, all in one working-copy chain with 4 history entries.
- Undo/redo across applied edits and in/out changes; reset to original; export
  from a resized working copy produced a 600×400, 10s file.
- Batch command compressed two mixed fixtures successfully; the dialog exposes
  file list, operation tabs, output folder, progress and results.
- Rotated-metadata source displayed correctly and rotated to 1200×800.
- 47 Rust tests pass; `pnpm check` clean.

Limits:
- Working copies are re-encoded intermediates; repeated edits can compound
  generation loss. Long media can use cache space until the window closes.
- Windows media editing is still unverified on a Windows host.
- Batch crop is intentionally omitted; framing is per file.


## Loose-ends closure

Implemented:
- Removed remaining stale `"next build"` / `"next phase"` product surfaces:
  - Start screen tasks open real actions and Canvas/Media flows directly; removed
    hardcoded `Team-photo.jpg` rows and stale Canvas placeholders.
  - Added a searchable `FormatsDialog` covering all 57 listed file types across 6
    families with workspace routing and honest status (`Full`, `Read-only text
    preview`, `macOS only`, `Blocked`).
  - Added a local `HelpDialog` covering all 7 workspaces plus the Inspector,
    platform-aware keyboard shortcuts, and known limits.
  - Built real File-panel `Open`, `Recent`, and `Info` tabs, and a real `Print`
    path (`window.print()` with `@media print` rules for printable workspaces and
    an honest boundary message for Media/Archive/Start).
- PDF workspace honesty and selection:
  - Added a real PDF.js `TextLayer` overlay (`renderTextLayer`) synced with page,
    zoom, and viewport resize for selecting and copying PDF text, plus keyboard
    page navigation (`ArrowLeft`/`ArrowRight`/`PageUp`/`PageDown`).
  - Replaced the sample-only PDF Sign flow with an explicit read-only boundary
    panel stating that cryptographic signing is not implemented.
  - Documented directly in the Compress panel that lopdf re-saves PDF streams
    without image downsampling.
- Legacy XLS verification:
  - Added a generated BIFF8 `.xls` fixture (`fixtures/sample.xls`) and added
    `tables/projects.xls` to `scripts/make-test-kit.py` (77 generated files total).
  - Verified `calamine` reads `.xls` cleanly in Rust unit tests and live UI.
- Atomic writes and overwrite protection:
  - Added shared `refuse_same_path`, `temp_sibling`, `finish_atomic`, and
    `write_atomic` helpers in `files.rs` and applied them across PDF, Canvas,
    Table, Archive, Text, Generator, and Media outputs.
- Security and hygiene hardening:
  - Replaced `csp: null` with an explicit local-only Content Security Policy in
    `tauri.conf.json` (no remote origins; allows bundled assets, PDF.js worker,
    and local media/image previews).
  - Narrowed `assetProtocol.scope` from `["**"]` to `["$APPCACHE/**"]` and added
    per-file `asset_protocol_scope().allow_file(...)` grants on open/inspect.
  - Added `"generator"` to `capabilities/default.json`, `heic`/`heif`/`tgz` to
    `fileAssociations`, and Windows `CREATE_NO_WINDOW` to `typst` invocations.
  - Added startup image cache pruning and app-exit active media session cleanup.
- Media and release verification:
  - Added real-ffmpeg Rust tests for speed factors (`0.25×`, `0.5×`, `2×`, `4×`)
    and batch mixed-type errors, collision-safe `-2` naming, and mid-encode cancel
    cleanup (zero `.part.*` files left behind).
  - Added frontend unit tests (`pnpm test`, Node built-in test runner) for batch
    start/summary and media working-copy history transitions.
  - Surfaced working-copy cache size/count and reset control in `MediaInspector`
    and clarified `Approx. duration` in the Speed panel.
  - Added repeatable macOS packaging (`scripts/package-macos-release.py`), smoke
    verification (`scripts/smoke-macos-release.py`), signing prep
    (`apps/desktop/src-tauri/Entitlements.plist`, `scripts/sign-macos-release.sh`),
    macOS CI (`.github/workflows/macos.yml`), and sidecar verification in
    `.github/workflows/windows.yml`.

Still externally blocked / deferred product decisions:
- macOS Developer ID signing & notarization (no certificate/account on host).
- Windows CI execution, Windows 10/11 VM verification, and Windows Authenticode
  signing (no GitHub remote configured and no Windows host/cert available).
- Large-scope engine decisions requiring founder approval: headless LibreOffice
  for DOC/PPT/Office layout, PDFium for PDF forms/
  annotations, Tesseract for OCR, cryptographic PDF signing, Windows HEIC codec,
  and signed auto-updater (historical note: RAR read-only extraction was subsequently
  implemented in 1.0 below via bundled `BSD-2-Clause` `libarchive`). See `RELEASE.md` for the single source of truth.


## 1.0 Dependency, license & provenance migration

Implemented:
- **GPL-3.0-or-later licensing & CI gates:** Added official root `LICENSE` (GNU
  GPLv3), updated `Cargo.toml` and `package.json` to `GPL-3.0-or-later`, added
  `apps/desktop/src-tauri/deny.toml` (`cargo-deny`) and
  `scripts/verify-pnpm-licenses.py`, removed `ffmpeg-static` (and 19 transitive
  npm packages), and migrated 7Z handling from abandoned `sevenz-rust 0.6.1`
  (`RUSTSEC-2026-0246`) to `sevenz-rust2 0.26.0` (`Apache-2.0`).
- **Minimal GPL-3.0 FFmpeg & `libarchive` (`bsdtar`) sidecars:** Built minimal
  arm64 `ffmpeg 7.1.6` from pinned sources (`scripts/build-ffmpeg.sh`, 11 MiB vs
  43 MiB — `--enable-gpl --enable-version3 --disable-nonfree --disable-network`,
  no `ffplay`/`ffprobe`) and minimal arm64 `bsdtar 3.8.11`
  (`scripts/build-libarchive.sh`, 765 KB, `BSD-2-Clause`), downloaded official
  SHA-256-verified `typst 0.15.1 (9dfd3a08)`, locked hashes in
  `apps/desktop/scripts/engines.lock.json`, added `.github/workflows/engines.yml`,
  rewrote `fetch-engines.mjs` to enforce SHA-256 with no `PATH` fallback, gated
  runtime `PATH` fallbacks behind `#[cfg(debug_assertions)]`, and hardened
  `audit-macos-release.py` + `audit-windows-release.py`.
- **macOS 14.4+, pure-Rust AVIF decode, cooperative image-batch cancel & HEIC scoping:**
  Set `bundle.macOS.minimumSystemVersion = "14.4"` (aligning with `pdfjs-dist@6.5.438`
  and Safari 17.4 `Promise.withResolvers`), moved `heic`/`heif` associations to
  `tauri.macos.conf.json`, added pure-Rust `avif-decode 3.0.0` (`rav1d` BSD-2 +
  `avif-parse` MPL-2.0) for zero-dylib static AVIF decode/inspect/batch, and
  added cooperative mid-file cancellation to `batch_images` so canceled items
  write zero output or temp files.
- **Native Print:** Added `print_window` Tauri command (`WebviewWindow::print()`,
  calling `WKWebView.printOperationWithPrintInfo:` / `NSPrintOperation` on macOS)
  and File → Print (`⌘P`) menu wiring.
- **Lightweight 1.0 additions:** Added `encoding_rs` + `chardetng` legacy text
  encoding detection in `files.rs`, lossless JPEG/PNG/WebP EXIF/IPTC/XMP/comment
  stripping (`img-parts 0.4.2`) + Canvas rail action, and `BSD-2-Clause` `libarchive`
  (`bsdtar`) RAR/RAR5 read-only listing & staging-verified extraction with
  path-traversal and symlink guards.

Verified:
- `EditFiles.app` shrank from **103.11 MiB → 73.03 MiB** (DMG **41.48 MB**, ZIP
  **37.68 MB**, plus `EditFiles-0.1.0-source.tar.xz` and bundled `Contents/Resources/legal/`
  + DMG-root `LICENSE`/`THIRD_PARTY_NOTICES.md`/`SOURCE_OFFER.txt`);
  `audit-macos-release.py` and `smoke-macos-release.py` (`.app` + mounted read-only
  DMG + bundled `typst`/`ffmpeg`/`bsdtar` on real RAR4 & RAR5 fixtures) pass;
  `Info.plist` confirms `LSMinimumSystemVersion = 14.4` and macOS-only `heic`/`heif`.
- 71 Rust tests (0 warnings — including real RAR4/RAR5, traversal/symlink, encrypted,
  corrupt, and JPEG/PNG/WebP metadata strip + mismatched-extension tests), 6 frontend
  unit tests, `pnpm check` (0 errors/warnings), and `verify-pnpm-licenses.py` (63/63
  packages pass).
- Live verification screenshots: `sample.avif` in release `.app` (`1200 × 800`, 5 KB),
  native macOS `NSPrintOperation` print sheet on `sample-3-page.pdf`, and
  `BatchWorkspace` with AVIF + PNG.
