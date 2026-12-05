# EditFiles — manual test kit

Every file here is generated for testing. No personal documents are included.

## Start

1. Double-click **`Launch EditFiles.command`**. It opens the release app and this folder.
2. Drag a file onto the app, or right-click → Open With → EditFiles.
3. Work through **`CHECKLIST.md`** and note what fails.
4. Every tool writes a new file. Originals in this kit are never modified.

The app is currently an unsigned macOS build. If Gatekeeper blocks it, right-click the app → Open.

## What is in the kit

```
documents/   PDF, DOCX, PPTX, ODT, ODP, RTF, EPUB, TXT, MD
tables/      CSV, TSV, XLSX, XLS, ODS
images/      PNG, JPG, WebP, AVIF, GIF, TIFF, BMP, ICO, SVG, HEIC
audio/       WAV, MP3, M4A, AAC, OGG, OPUS, FLAC, AIFF, WMA
video/       MP4, MOV, WebM, AVI, MKV, WMV, FLV, MPEG, M4V, H.265, rotated, vertical, no-audio
archives/    ZIP, 7Z, TAR, TGZ, GZ, nested ZIP
text/        TXT, JSON, YAML, XML, HTML, CSS, JS, TS, PY, RS, SQL
fonts/       Source Sans 3 and Source Serif 4 (WOFF2)
```

## Notes

- The Media workspace includes timeline scrubbing, real waveform and filmstrip,
  proxy preview for non-native containers/codecs (WMV, MKV, AVI, FLV, MPEG, HEVC,
  OGG/Opus/WMA), accurate and fast trim, and working-copy crop/resize/rotate/
  speed/compress with undo/redo/reset.
- The Batch workspace is a separate job surface reached from Home, the command
  palette or a multi-file/folder drop. It handles image resize/convert and media
  Compress/Resize/Rotate/Speed/Convert with per-file progress, cancel and results.
- DOC and PPT are omitted because LibreOffice is not bundled; opening
  those formats in EditFiles displays an honest read-only message. RAR/RAR5
  files can be listed and safely extracted (read-only) via bundled `libarchive`.
- See `RELEASE.md` in the repository for the current known limits.
