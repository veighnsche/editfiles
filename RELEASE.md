# EditFiles 0.1.0 — macOS release candidate

Built for Apple Silicon (arm64). Unsigned and not notarized.

## Artifacts

| File | Size | SHA-256 |
|---|---:|---|
| `EditFiles-0.1.0-aarch64.dmg` | 52 MB | `ecf0c09496365064aa7f59b69a6ef4638d63982bb97c7cc27c133fc58e47f229` |
| `EditFiles-0.1.0-aarch64.zip` | 48 MB | `c03022f12c609ab4f141aabed60f785611b2bd75059edd44202f5a039ce85a8e` |
| `EditFiles-Manual-Test-Kit.zip` | 2.4 MB | `43f71aa1c96db968bd8e234dccebfef5b42bc138edb29a800c91a0aac5a57929` |

The app bundle itself is 103 MB because it carries Typst and ffmpeg. No Intel slices are included.

## Install

1. Open the DMG and drag EditFiles to Applications.
2. The build is unsigned. On first launch use right-click → Open, or
   System Settings → Privacy & Security → Open Anyway.
3. macOS 13 or newer, Apple Silicon.

No account, network connection or extra engine install is needed. All processing
stays on this computer.

## Manual test kit

`dist/EditFiles-Manual-Test-Kit.zip` contains documents, tables, images, audio, video,
archives, text and fonts, a launch script and a checklist. Unzip it and double-click
`Launch EditFiles.command`. All files are generated; no personal documents.

## What was verified

- Release app and DMG launched from a mounted, read-only disk image.
- Manual test kit includes 75 generated files across every workspace, plus a checklist.
- macOS resolves the app icon to Diamond Fold, including the 16/32px folded cut.
- Generator rendered a real Typst invoice from the bundled Typst 0.15.1.
- Bundled ffmpeg produced a real 640×427 GIF from a fixture video.
- File associations and Finder cold-start open of a PDF, 7Z and HEIC.
- 30 Rust tests and `pnpm check` on the final tree.
- All bundled binaries are arm64: the app, ffmpeg and Typst. Rosetta is not required.
- `python3 scripts/audit-macos-release.py` passes: three Mach-O files, all arm64, no
  non-system libraries, no ffprobe.
- PDF, Canvas, Table, Text, Timeline, Archive, Generator and Inspector flows from
  earlier blocks; see `PROGRAM_LOG.md`.

## Known limits

- **Unsigned.** No Developer ID certificate is available. See `SIGNING.md`.
- **Windows is configured, not verified.** CI and NSIS packaging are in the repo;
  a Windows host or successful CI run is still required. See `WINDOWS.md`.
- **DOC and PPT** need a LibreOffice headless engine; they open with an honest
  read-only message. **RAR** needs the licensed unrar engine.
- **HEIC** editing is macOS-only until a Windows codec is bundled.
- PDF forms, annotations, digital signatures and OCR are not implemented; PDFium
  remains the committed engine for those.
- Office layout editing and Office → PDF conversion are not implemented.
- The webview has `csp: null` and the asset protocol scope is open so arbitrary
  local files can be previewed. There is no remote content, but hardening this is
  still on the list.
