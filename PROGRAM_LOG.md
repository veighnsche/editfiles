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
- [ ] B02 Table/Office
- [ ] B03 Archive
- [ ] B04 Media
- [ ] B05 PDF advanced
- [ ] B06 Generator
- [ ] B07 Windows
- [ ] B08 Tool parity
- [ ] B09 Release hardening

## B01 Canvas image engine

Implemented:
- Rust image engine: inspect, resize (pixels/percent, preserve aspect), crop,
  rotate/flip, convert, compress, batch resize.
- Real working copy per operation; originals untouched; cache paths in app cache.
- PNG, JPEG, WebP, AVIF, BMP, TIFF, GIF, ICO decode/encode where the image crate supports it.
- Lossy JPEG and WebP quality. Batch writes actual per-file results.
- Image workspace: real preview, fit/actual size, resize/crop/rotate/flip/convert/compress,
  batch, undo/redo, reset, save-a-copy. Actual output dimensions/bytes shown.

Verified:
- 1200x800 fixture → resize 600x400 → crop 300x200 → rotate to 200x300 → JPEG 70%.
- Batch resize to WebP 320px, actual 1830 bytes.
- `pnpm check` clean; Rust tests pass.

Limits:
- SVG transforms, animated GIF, HEIC and PSD need extra engines; preview/read-only for now.
- AVIF encode uses the image crate default quality; explicit quality later.
