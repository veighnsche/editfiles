# EditFiles 0.1.0 — macOS release candidate

Built for Apple Silicon (arm64). Unsigned and not notarized.

## Artifacts

| File | Size | SHA-256 |
|---|---:|---|
| `EditFiles-0.1.0-aarch64.dmg` | 77 MB | `1878c74ac993eda3ec37c6b4672b05148c290e200e11469cb0490a08fa6fbadf` |
| `EditFiles-0.1.0-aarch64.zip` | 71 MB | `71d779cf9f4acafab76732d7d891ff5ae14d3d6a75b67cb3aefb89b9a3596b65` |

The app bundle itself is 176 MB because it carries Typst, ffmpeg and ffprobe.

## Install

1. Open the DMG and drag EditFiles to Applications.
2. The build is unsigned. On first launch use right-click → Open, or
   System Settings → Privacy & Security → Open Anyway.
3. macOS 13 or newer, Apple Silicon.

No account, network connection or extra engine install is needed. All processing
stays on this computer.

## What was verified

- Release app and DMG launched from a mounted, read-only disk image.
- macOS resolves the app icon to Diamond Fold, including the 16/32px folded cut.
- Generator rendered a real Typst invoice from the bundled Typst 0.15.1.
- Bundled ffmpeg produced a real 640×427 GIF from a fixture video.
- File associations and Finder cold-start open of a PDF, 7Z and HEIC.
- 27 Rust tests and `pnpm check` on the final tree.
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
