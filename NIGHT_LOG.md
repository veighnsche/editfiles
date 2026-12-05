# EditFiles night shift

Started: 2026-12-05 (local)
Goal: wake up to a real PDF workspace: open from disk, one window per file,
real metadata, rendering, export, SQLite recents, search if time.

Design is frozen. No shell/divider/workspace changes.

## Checkpoints

### 00:00 Phase 0 — baseline
- Git initialized locally.
- Baseline commit: shell, per-file windows, sample PDF workspace.
- Fixture generated: `fixtures/sample-3-page.pdf` (Typst source committed).
- No personal documents used.

## Rules
- Checkpoint every phase: `pnpm check`, `cargo check`, build, launch, screenshot.
- Commit after every phase.
- Never fake file sizes or compression results.
- Originals are never overwritten.
- PDFium primary; PDF.js fallback at the 4:30 gate.
- Test fixture only.

### Phase 1 — real open, metadata, per-file windows, recents
Done:
- Native dialog plugin added; Open uses the plugin in the Tauri app.
- `open_document` accepts a real path; validates, canonicalizes, reads size/page count with lopdf.
- Stable window label from SHA-256 of the canonical path; same path focuses its window.
- Document windows derive their chrome config from the main window (`from_config`), so all
  windows share the same native traffic-light setup.
- Recents stored in SQLite at `~/Library/Application Support/site.editfiles.app/editfiles.sqlite`.
- Start and File panel show real recents; sample rows remain only as fallback samples.
- Real docs show honest metadata and a render placeholder; Compress, Sign and Export are
  explicitly disabled for real docs until their engines exist. No fake sizes.
- Debug hooks: `EF_OPEN_DOC` opens a sample; `EF_OPEN_PDF=/path/file.pdf` opens a real one.

Verified:
- `cargo test` 4 passed.
- `pnpm check` clean.
- `EF_OPEN_PDF=fixtures/sample-3-page.pdf` opened a second window with 27 KB, 3 pages.
- SQLite row matches: sample-3-page.pdf | 28035 | 3.
- Fixture only; no personal files used.

Incident:
- A stale `target/debug/bundle/macos/EditFiles.app` built at 03:03 relaunched and showed the
  old four-layer shell. It was deleted. Only `target/debug/editfiles` is the current app.
- Before handoff, delete stale bundles and rebuild the release.

Still fake:
- Page content is a metadata placeholder until Phase 2.
- Sample thumbnails are skeleton art; real thumbnails come in Phase 2.
- Sample docs still use simulated compress/sign/export.

### Phase 2 — real rendering
Done:
- PDF.js (pdfjs-dist 6.5.438) renders real pages in the document window. This is the planned
  PDF.js fallback, chosen to get actual pages working tonight. PDFium remains the target for
  forms/annotations; the interface is isolated in the page component for a later swap.
- Real page image and thumbnails; page rail, page selection, zoom in/out/fit.
- Loading and render-error states; no fake document content for real files.
- Verified with `fixtures/sample-3-page.pdf`: page 1 renders, 3 real thumbnails, 27 KB,
  Page 1 of 3.

Still open:
- Text layer/selection is not implemented.
- Compress, Sign and Export are still disabled for real files until Phase 3.
- Worker uses the bundled PDF.js worker; no network.

### Phase 3 — real export
Done:
- Export panel now uses native save dialogs for real PDFs.
- PDF: exact copy of the source, refuses to overwrite the source file.
- PNG/JPG: current page rendered by PDF.js at 1600px and written as a real image.
- Text: all pages extracted with PDF.js and written as UTF-8.
- Actual output bytes are read from disk and shown. The original is never touched.
- Export history entries use real sizes.
- Rust tests for copy/write-base64, including source-overwrite refusal.

Still open:
- Compress is still disabled for real PDFs; a real lopdf re-save is the next step.
- Sign is still sample-only.
- Text layer/selection is not implemented.

### Phase 4 — command palette and drop
Done:
- `⌘K` / `Ctrl+K` and the Search button open a real command palette.
- Actions are context-aware: open, export, close, page navigation, zoom, undo/redo when present,
  theme, help and shortcuts.
- Keyboard: arrow keys, Enter, Escape; mouse selection; focus starts in the input.
- Real files can be dropped on any window; PDFs open in their own windows. Non-PDF drops show
  an honest “PDF files are the first format” message.
- Palette uses existing tokens; one floating surface, no new divider pattern.

Verified:
- Browser preview: palette opens, filters, Escape closes; document actions match the open doc.
- No page errors.

Still open:
- Drag/drop needs a real Tauri smoke test in the release.
- Search is deterministic substring matching, not the later embedding/reranker system.

### Phase 3.5 — real compress-a-copy
Done:
- Real Compress panel for local PDFs. Native save dialog; lopdf re-saves with compressed streams.
- Reports actual before/after bytes. If it does not shrink, it says so and the copy stays on disk.
- Source overwrite refused; original untouched.
- Rust test covers a real compressed copy.

Still open:
- No image downsampling yet; image-heavy PDFs may not shrink.
- Sign is still sample-only.

### Production build and handoff
- `pnpm check` clean, 7 Rust tests pass, release built at 7.04 MiB.
- Production PDF.js worker verified by launching the release with
  `EF_OPEN_PDF=fixtures/sample-3-page.pdf`: real page 1, 3 real thumbnails, 27 KB,
  Page 1 of 3, real Start recents.
- Release is running (PID 55017) with the fixture open. Normal launches start at the
  Start window; the env hook only exists for automated smoke tests.
- Stale debug/release bundles were removed before the final build. Only the current
  release bundle remains at:
  apps/desktop/src-tauri/target/release/bundle/macos/EditFiles.app
- Screenshots: nightly/release-document.png, nightly/release-start.png,
  nightly/command-palette.png.

## Morning test
1. The app is open with sample-3-page.pdf. Page 1 should render; the left rail has
   three real thumbnails. Navigate pages and use View → zoom.
2. Press Cmd+K and try “export”, “page”, “theme”.
3. Open a real PDF with Cmd+O or drag one onto the window. It should get its own window.
4. Export a PDF copy and a PNG from the Export rail. Check the actual sizes in the toast.
5. Compress a copy from the Compress rail. It reports the actual before/after size.
6. Quit and reopen: the recent list should persist.

## Known gaps
- Real signing is not implemented; Sign is sample-only.
- PDF.js is the renderer tonight; PDFium forms/annotations and Windows remain later.
- No text layer/selection; text export is real via PDF.js extraction.
- Combine, Split, Rotate are still stubs.
- Canvas, Table, Text, Timeline, Archive and Generator are not implemented.
- Windows build/CI, signing/notarization, and the release .dmg are not done.
- Open/save dialogs and drag/drop are wired but not exercised by an automated UI driver;
  the Rust copy/write/compress paths and production rendering were exercised.

## Workspace foundation (branch `workspaces`)
Goal: stop being PDF-only. Every listed extension now routes to a workspace window.

Real today:
- PDF: existing real render/export/compress.
- Image: real local preview, dimensions, save-a-copy.
- Table: real CSV/TSV parsing and table view.
- Text: real text reading and editing, save-an-edited-copy.
- Media: real local audio/video playback through the asset protocol.
- Archive: real ZIP entry listing; other archive listings are an engine milestone.
- Font: real local font specimen.
- Documents/other (DOCX, XLSX, PPTX, ODF, EPUB, etc.): Inspector with real metadata and
  an honest engine-pending note. Not full edit/convert yet.

Verified with generated fixtures:
- sample-image.png: 1200 x 800, 39 KB, rendered.
- sample.csv: 100 rows, 4 columns, real table.
- sample.md: real text editor.
- sample.zip: 3 entries listed.
- sample.wav: real audio playback.
- sample-3-page.pdf: still the real PDF path.

This is the cross-format foundation, not all 57 engines. Full edit/convert remains the
multi-run engine program.

## Workspace foundation release
- Merged `workspaces` into `main`.
- Release built at 7.21 MiB after `pnpm check` and 9 Rust tests.
- Production image workspace verified from the bundle (asset protocol works).
- The Start recents now include the generated fixtures: PDF, PNG, CSV, Markdown, ZIP, WAV.
- Release is running with sample-image.png and the Start window.
- All listed extensions now route to a window and workspace: PDF, image, table, text, media,
  archive, font, or Inspector for formats whose engine is not written yet.

Not done:
- Full edit/convert for DOCX/XLSX/PPTX/ODF/EPUB (Inspector only).
- Image crop/resize/convert/compress.
- Media trim/transcode.
- TAR/GZ/7Z/RAR extraction (ZIP listing only).
- PDF forms/signing/OCR.
- Generator and Utility.
- The remaining 547-tool parity.
