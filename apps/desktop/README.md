# EditFiles desktop

Tauri v2 + Svelte 5 + TypeScript. macOS first for human testing; Windows builds are next.

## Run

```bash
pnpm install
pnpm tauri dev
```

## Build a macOS app

Release:

```bash
pnpm tauri build --bundles app
```

The app is written to:

```
src-tauri/target/release/bundle/macos/EditFiles.app
```

Debug:

```bash
pnpm tauri build --debug --bundles app
```

## Current shell

- One 44px window shell: identity/file, sections and global actions in one bar.
- macOS keeps the real traffic lights and the real system menu bar; the native title is hidden.
- Windows and Linux are frameless with working caption buttons on the right.
- Start: File / Home / Help; no in-window app wordmark.
- File open: File / PDF / View / Help, the document name as a muted title, undo/redo, saved, theme, help, search.
- Each file opens in its own window, like Office. The Start window stays as the home window; opening the same file focuses its existing window.
- PDF actions live in the left rail under Pages: Combine, Split, Compress, Rotate, Sign, Export.
- File is a panel below the shell, so window controls stay reachable.
- Footer: page, file size, offline, zoom.
- See `../../SHELL.md` for the platform matrix and shell rules.

## Current scope

- Start screen with real SQLite recent files.
- Native open dialog and drag/drop for PDFs; each PDF gets its own window.
- Real PDF.js page rendering, thumbnails, page navigation and zoom (offline worker).
- Real export of PDF copies, PNG/JPG pages and text, with real output sizes.
- Real compress-a-copy with honest before/after sizes.
- Other workspaces have real local previews: images, CSV/TSV tables, text editing, audio/video playback, ZIP listing and font specimens. Office documents open in an Inspector with an engine-pending note.
- Sample PDF workspace with simulated sign/compress/export for design review.
- Command palette with context actions, plus PDF drag/drop into any window.
- Theme toggle, light and dark.
- Signing real PDFs and the other workspaces (Canvas, Table, Text, Timeline, Archive, Generator) are placeholders.

## Notes

- The app is unsigned. Local builds run; distribution needs signing/notarization.
- The UI uses WebKit on macOS. Test the same flows in the browser preview if something looks different from the design.
- The PDF is a sample; real PDF rendering comes with the PDFium engine.
- In dev only, `/?shell=windows` or `/?shell=linux` forces the Windows/Linux chrome in the browser preview. `/?doc=invoice-march` or `/?doc=signed-contract` opens a document state. Release builds ignore both.
