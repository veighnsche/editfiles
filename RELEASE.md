# EditFiles 0.1.0 — macOS release candidate

Built for Apple Silicon (arm64). Unsigned and not notarized.

## Artifacts

| File | Size | SHA-256 |
|---|---:|---|
| `EditFiles-0.1.0-aarch64.dmg` | 52 MB | `5a4e88e25d581fe3188155f06ec95a47fe141c8af8fb04c7b0a89fce56a74c4d` |
| `EditFiles-0.1.0-aarch64.zip` | 48 MB | `9725a6f84b08130675a86104ee8fd22d453c9d126b8d2ceccf3fd0c1c4cc549d` |
| `EditFiles-Manual-Test-Kit.zip` | 2.5 MB | `17c1315574b709f694e26823a79c70156a83091fce9a8b2decf08f77acd609b3` |

The app bundle itself is 103.05 MiB because it carries Typst and ffmpeg. No Intel slices are included.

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
- Media workspace: direct MP4/MP3 preview, real waveform and filmstrip, timeline
  in/out, proxy preview for WMV/MKV/HEVC, accurate and fast trim, undo/redo, and
  progress/cancel. WMV proxy playback was verified from the mounted DMG.
- Media core edits: crop with a visual overlay, resize, rotate (including a
  rotated-metadata fixture), speed with preserved pitch, and compression with
  real before/after bytes. Applied edits use cached working copies; undo/redo
  restores versions, and export uses the current working file.
- Batch media: Compress, Resize, Rotate, Speed and Convert to a folder, with
  collision-safe names, per-file progress and per-file errors.
- Manual test kit includes 76 generated files across every workspace, plus a checklist.
- macOS resolves the app icon to Diamond Fold, including the 16/32px folded cut.
- Generator rendered a real Typst invoice from the bundled Typst 0.15.1.
- Bundled ffmpeg produced a real 640×427 GIF from a fixture video and real
  media proxy/waveform/filmstrip/trim outputs.
- File associations and Finder cold-start open of a PDF, 7Z and HEIC.
- 47 Rust tests and `pnpm check` on the final tree.
- All bundled binaries are arm64: the app, ffmpeg and Typst. Rosetta is not required.
- `python3 scripts/audit-macos-release.py` passes: three Mach-O files, all arm64, no
  non-system libraries, no ffprobe.
- PDF, Canvas, Table, Text, Media, Archive, Generator and Inspector flows from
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
- Working copies are re-encoded H.264/AAC intermediates; repeated edits can
  compound generation loss and long files can use cache space until the window
  closes. Batch crop is intentionally omitted; framing is per file.
- The webview has `csp: null` and the asset protocol scope is open so arbitrary
  local files can be previewed. There is no remote content, but hardening this is
  still on the list.
