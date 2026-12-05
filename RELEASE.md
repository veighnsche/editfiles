# EditFiles 0.1.0 — macOS release candidate

Built for Apple Silicon (arm64). Unsigned and not notarized.

## Artifacts

| File | Size | SHA-256 |
|---|---:|---|
| `EditFiles-0.1.0-aarch64.dmg` | 54.79 MB | `20c121acdf71e6cfd4eda5e9b6c2e6d0e35d0a044e844d12d590d5899aa92c2d` |
| `EditFiles-0.1.0-aarch64.zip` | 50.33 MB | `5b4f70c440f05450f27d25571b23d3df862f9766fccffc8a7cad384e6123cfab` |
| `EditFiles-Manual-Test-Kit.zip` | 2.67 MB | `b5b224554f4344cdcc06058e1afcf238eb1117ad201cc5c97e6c13a1543a9ee8` |

`dist/SHA256SUMS` is generated alongside these artifacts by `python3 scripts/package-macos-release.py`.

The app bundle itself is **103.06 MiB** because it carries bundled arm64 `typst` and `ffmpeg` sidecars under `Contents/Resources/bin`. No Intel slices or `ffprobe` binary are included.

## Install

1. Open the DMG and drag EditFiles to Applications.
2. The build is unsigned. On first launch use right-click → Open, or
   System Settings → Privacy & Security → Open Anyway.
3. macOS 13 or newer, Apple Silicon.

No account, network connection or extra engine install is needed. All processing
stays on this computer.

## Manual test kit

`dist/EditFiles-Manual-Test-Kit.zip` contains **77 generated files** across
documents, tables (including legacy `.xls`), images, audio, video (including a
rotated-metadata fixture), archives, text and fonts, plus `Launch EditFiles.command`
and `CHECKLIST.md` (copied from `scripts/test-kit/CHECKLIST.md`). All files are
generated; no personal documents are included.

## What was verified

- **Build & packaging**: `pnpm tauri build --bundles app` (103.06 MiB),
  `python3 scripts/package-macos-release.py` (repeatable DMG via `hdiutil`, ZIP,
  manual test kit ZIP, and `dist/SHA256SUMS`), and
  `python3 scripts/audit-macos-release.py` (3 Mach-O files — `editfiles`,
  `ffmpeg`, `typst` — all arm64, system libraries only, no `ffprobe`).
- **Release smoke tests**: `python3 scripts/smoke-macos-release.py` verified both
  the release `.app` (PDF + XLS + MP4) and the app inside the mounted read-only
  DMG (`--generator` + PDF), plus bundled `typst` and `ffmpeg` sidecar execution.
- **Automated tests**: 53 Rust tests (`cargo test`), 4 frontend unit tests
  (`pnpm test`), and `pnpm check` (0 errors, 0 warnings).
- **Real UI surfaces**: Start screen (real common tasks, `Local only`), searchable
  Formats sheet (all 57 listed types with workspace routing and honest status),
  local Help sheet (Workspaces, Keyboard shortcuts, Known limits), File panel
  (`Open`, `Recent`, `Info`), and `Print` path (`window.print()` with print styles
  for printable workspaces and honest boundary for Media/Archive/Start).
- **PDF workspace**: PDF.js rendering + selectable `TextLayer` overlay verified
  with live text selection, keyboard page navigation, thumbnails, Combine/Split/
  Extract/Rotate/Compress, and explicit read-only Digital Signatures boundary panel.
- **Table & legacy XLS**: Generated BIFF8 `.xls` fixture (`fixtures/sample.xls`
  and `manual-test-kit/tables/projects.xls`) verified in `calamine` unit tests and
  live Table workspace alongside CSV/TSV/XLSX/ODS.
- **Media workspace & batch UI**: Direct MP4/MP3 preview, real waveform and
  filmstrip, proxy preview for WMV/MKV/HEVC/AVI/FLV/MPEG/Ogg/Opus/WMA, accurate
  and fast trim, working-copy crop/resize/rotate/speed/compress with undo/redo/
  reset and visible cache count/size, real-ffmpeg speed factor tests
  (`0.25×`/`0.5×`/`2×`/`4×`), and end-to-end Batch UI Start/Cancel verification
  (mixed MP4 + WAV Resize reporting per-file error, collision-safe `-2` naming,
  and mid-encode Cancel on Speed `0.25×` leaving zero `.part.*` files).
- **Safety & hardening**: Explicit local-only CSP (no remote origins), narrowed
  `assetProtocol.scope` (`$APPCACHE/**`) with dynamic per-file `allow_file` grants,
  atomic temp-file + rename writes with `destination == source` refusal across
  engines, startup image cache pruning, and app-exit media working-copy cleanup.

## Known limits (single source of truth)

- **Unsigned macOS build.** No Apple Developer ID certificate or notarization
  credentials are available on this host. Signing entitlements and scripts are in
  place (`apps/desktop/src-tauri/Entitlements.plist`, `scripts/sign-macos-release.sh`);
  see `SIGNING.md`.
- **Windows is configured, not interactively verified.** CI (`.github/workflows/windows.yml`),
  NSIS packaging, single-instance forwarding, `CREATE_NO_WINDOW`, and sidecar
  checks are in the repo, but no Windows 10/11 host/VM or GitHub remote run has
  verified installation, DPI, codecs, or Windows Authenticode signing yet. See
  `WINDOWS.md`.
- **DOC and PPT** require a headless LibreOffice engine; opening them displays an
  honest read-only message. Office layout editing and Office → PDF conversion are
  not implemented (DOCX/PPTX/ODT/ODP/RTF/EPUB open as read-only text preview).
- **RAR** requires a licensed `unrar` engine; opening RAR files displays an honest
  read-only boundary.
- **HEIC** editing is macOS-only (ImageIO/`sips`); Windows needs a bundled HEIC
  codec or stays read-only/unsupported.
- **PDF forms, annotations, digital signatures, and OCR** are not implemented.
  Cryptographic PDF signing requires a certificate flow and PDF signing engine
  (drawn images are not faked as signatures); forms/annotations remain planned for
  PDFium and OCR for Tesseract.
- **PDF compression** re-saves streams with `lopdf` and does not downsample
  embedded images; the Compress panel states this explicitly and reports real
  before/after byte sizes.
- **Password-protected PDFs** remain read-only with an honest error.
- **Media working copies** are re-encoded H.264/AAC intermediates; repeated edits
  can compound generation loss and long files use cache space until reset or
  window/app close. Batch crop is intentionally omitted (framing is per file).
- **Auto-updater** is not implemented (deferred pending signed macOS and Windows
  releases and founder approval; see `SIGNING.md`).
