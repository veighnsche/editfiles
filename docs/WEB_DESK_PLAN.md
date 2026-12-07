# Web desk — implementation plan

Status: in implementation  
Date: 2026-12-06  
Scope: EditFiles web/PWA, plus the small native shell change  

This file is the single source of truth for the web desk. It supersedes the design discussion in chat.

Reference prototype: the local plan workspace at `~/.opencode/plan/ef-desk-demo` (outside the repo).

### 1.1 Implementation snapshot (2026-12-06)

Working now:

- `/desk` web host: wallpaper, shortcuts, sponsor grid, dock, desktop drops,
  draggable icons, page windows, document windows, persistence and app-owned
  context menus.
- `/download` public page and the in-app Download window share one content
  component. Manifest, icons, service worker, offline shell and install prompt.
- Text working copies and CSV working copies; PDF page/zoom restore.
- XLSX, XLS and ODS spreadsheets through the shared `crates/core-table` crate
  compiled to WASM and run in a worker, with sheet switching and CSV export.
  Native and web share the same `SheetGrid` and `SheetTabs` components.
- DOCX, PPTX, ODT/ODP, EPUB and RTF text through the shared `crates/core-office`
  crate compiled to WASM. Text decoding uses the shared `crates/core-text`
  crate, so non-UTF-8 files open in the browser as they do natively.
- ZIP, 7Z, TAR, TAR.GZ/TGZ and GZ listing, extraction and creation through the
  shared `crates/core-archive` crate compiled to WASM. RAR listing/extraction
  uses libarchive in the browser and `bsdtar` natively.
- HEIC, TIFF and ICO image input, plus AVIF/BMP/TIFF/GIF/ICO conversion through
  the shared `crates/core-image` crate compiled to WASM. HEIC decode uses
  heic2any in the browser and `sips` natively; SVG and common codecs use browser
  decoding.
- Video and audio playback, trim, crop, resize, rotate/flip, speed, compress,
  audio extraction, frame capture, proxy preview, waveform, filmstrip and
  MP4/WebM/MP3/WAV/GIF conversion through ffmpeg WASM, with progress, cancel
  and local file handling.
- Invoice, receipt, quote and résumé PDFs through the same Typst template,
  compiled with typst.ts WASM and locally bundled Libertinus fonts. QR codes
  (PNG/SVG) and contact QR codes through the shared `core-qr` crate.
- TTF/OTF/WOFF/WOFF2 font preview through the browser FontFace API. PSD files
  are recognized and show the same honest unsupported error on both platforms.
- Batch queue for images and media, including folder intake, image resize and
  conversion, media compress/resize/rotate/speed/convert, progress and cancel.
  Outputs go to a chosen folder where available; otherwise they are added to
  the workspace.
- Image crop, resize, convert, rotate and flip through a small Canvas browser adapter.
- PDF text layer, selection, find, print, copy/save text, rotate, combine, extract,
  split and compress in the browser through the shared `crates/core-pdf` crate
  compiled to WebAssembly and run in a dedicated worker.
  Native PDF merge, split, extract, rotate and compress call the same byte-oriented
  crate, and both PDF viewers share PDF.js load/render/thumbnail/text-layer/search
  helpers in `src/lib/pdf/pdfjs.ts`.
- Native `ShellBar` theme control is limited to the Start window.
- Browser file selection, file-type mapping, byte formatting, edit menus and
  window menus are shared modules rather than per-component copies.
- A Web Locks writer guard blocks a second desk tab from opening concurrently.
- Workspace backup export/restore covers imported files, edits, layout and prefs.

Still open:

- **Feature parity is complete.** Every file type and operation offered by the
  native app has a browser equivalent. What remains is the final cross-platform
  audit and consolidation of duplicate workspace views.
- Table, text, font, document, archive, image, PDF, batch, generator and media
  workspaces now render from `src/lib/workspaces/` through native and browser
  host adapters. The shared workspaces import no Tauri, web-state or shell
  modules; a source test enforces that boundary.
- The shared media workspace drives `MediaTimeline`, `MediaInspector`,
  `MediaCropOverlay` and `Waveform` through an opaque `MediaHost` contract.
  Native paths and browser in-memory refs never leak into the view; previews,
  proxy, waveform, filmstrip, edits and exports all go through the host.
- Media adapter differences are documented and intentional: browser metadata is
  inferred from media-element probes, web edits keep both a working copy and a
  generated desk document, and native extract/convert commands are not
  cancelable because they expose no job handle.
- The native media host is type-checked and built but still needs a live Tauri
  smoke test.
- PWA install-prompt verification on real hostnames, hosting choice and
  COOP/COEP decision.

## 1. Outcome

Ship a browser/PWA version of EditFiles that behaves like a small desktop, without turning the product message into a description of that desktop.

The user-facing promise is the job: **edit and convert files, and keep them on this computer**. The desktop, windows, wallpaper and dock are the interaction model, not the pitch. The native app keeps its existing file-selection Start window; the desktop treatment is web-only.

## 2. Decisions locked

- The PWA is local-first and browser-managed: OPFS for file bytes, IndexedDB for workspace state and metadata.
- The native app works with real files and folders on disk. The download page explains that difference as user value.
- The desktop is the web app's intake surface. Dropping files on it adds them to the local library and places their icons where they were dropped.
- Files opened through the Files window do not get desktop icons. An explicit “Add files to desktop…” action pins them without opening them.
- Workspace state persists across sessions on the same machine. Undo history and scroll positions are not persisted.
- PDF manipulation has one implementation: the existing Rust PDF code is extracted into a shared core crate compiled for Tauri and wasm32. The web calls that core; there is no `pdf-lib` duplicate of the same operations.
- **Parity is the product requirement.** Every capability the native app offers
  ships in the browser too, including media, archives, HEIC/TIFF images, office
  document text, batch operations and Typst generation. There is no
  “desktop only” capability tier. Engines are shared where the source can be
  compiled for both targets; storage and OS integration are the only platform
  differences.
- All in-app context menus are app-owned. No browser-inherited context menus.
- The native Start window does not get the wallpaper, sponsors, landing window or download page. The theme toggle remains there, and only there.
- Web-only: wallpaper, sponsors, Welcome, Download, dock theme.
- Sponsors sit top-right in **4 rows × 2 columns**, web only.
- The eight sponsor slots are the real sites supplied by the founder; typographic wordmarks until logo assets exist.
- No designer/developer language in shipped UI. No “browser tab”, “desktop”, “windows”, “local-first”, “design canvas” or “2 × 4 sponsor layout” in end-user copy.

## 3. User-facing copy

### 3.1 Rules

- Lead with the job, not the interface: edit, convert, save, keep private.
- Name the benefit, not the mechanism. “Your files stay on this computer” rather than “local-first”.
- Never explain the desktop metaphor to the user. Let the interface show it.
- “Upload” implies a server. Use “add” or “open” because nothing leaves the device.
- “Design canvas” is an internal artifact only. It never ships in product copy.
- Sponsor copy is “Sponsored by”, never “Partner slots”.

### 3.2 First-visit landing window

```text
Edit and convert files, without uploading them.

Open a PDF, image, spreadsheet or text file. Make your changes,
convert it, and save a copy. Everything stays on this computer.

[Open a file]  [See supported files]  [Get the desktop app]
```

Task-shaped support list, only for wired capabilities:

```text
PDF       Read, rotate, sign and export.
Images    Resize, crop, convert and compress.
Tables    Open, edit and export CSV.
Text      Edit and save a copy.
```

No mention of browser tabs, windows, desktops or the design of the app.

### 3.3 Files window

```text
Open a file
Choose a file to edit or convert. The original stays untouched.

[Open a file…]  [Add files to desktop…]

Drop files here to open them. They won't be added to the desktop.
Add files to desktop imports without opening a window.

Recent files
```

### 3.4 Download page

The public page is `/download`; the in-app Download window reuses the same content component.

```text
Get EditFiles for your Mac, or use it in your browser.

In your browser
No install. Open a file and go.
Your workspace is stored by this browser on this device. Clearing browser
data or a storage cleanup can remove it.
Best for PDFs, images, tables and text.
Has browser storage limits.

On your computer
Install once.
Your workspace lives in a real folder on your disk, and your originals
stay where they are.
Adds video, audio, archives, HEIC and native file handling.
No browser storage limits.
macOS 14.4+ on Apple Silicon today. Windows is configured but not verified.

Both versions: no account, no upload. Your files stay on your computer.
```

Platform rows:

- macOS: 1.0.0-unsigned, Apple Silicon, DMG and ZIP, unsigned and not notarized. Right-click → Open on first launch.
- Windows: configured in CI, not interactively verified. No public installer yet.
- Linux: not supported yet.
- Web: this browser app; no install.
- Links: release notes, SHA-256 checksums, source, GPL-3.0 license.

The technical mapping stays in this plan and code:

- PWA: OPFS/IndexedDB, browser-managed.
- Native: real folder, real files.

## 4. Web desk behaviour

### 4.1 Desktop

- Full-bleed wallpaper; no application wordmark.
- Desktop shortcuts top-left: Files, Download, Welcome.
- Sponsor panel top-right; 4 rows × 2 columns.
- Dock along the bottom: Desk, open windows, Files, Download, theme, Help.
- Windows are the existing document workspaces, with the same 44px shell and compact window controls.
- The first-visit landing window is positioned to avoid covering the sponsor panel; at widths below 1320 it sits left of the panel rather than centred under it.

### 4.2 Wallpapers

Use the six wallpapers in `wallpapers/office-2010-nostalgia`. Each has a light and a dark file; the desk shows the one that matches the theme:

- 01 Still lake (default)
- 02 Fresh leaves
- 03 Warm haze
- 04 Frosted glass
- 05 Lavender dawn
- 06 Sunlit shallows

A wallpaper picker is available from the desktop context menu and Help. The choice persists. Desktop icon ink is dark on light wallpapers and light on dark wallpapers, so it follows the theme. No gradient overlays or decoration on top of the wallpapers.

### 4.3 Drop surface

- The entire wallpaper area accepts files. Dragging shows a full-desktop drop hint: “Drop files to add them.”
- Dropping on the wallpaper imports each file into the local library and creates its icon at the drop point, snapped to the desktop grid.
- No document window opens from a desktop drop.
- Dropping on a window opens the file in a window and does not pin it.
- Dropping on the Files window counts as opening through file selection; no desktop icon.
- Multiple files drop into nearby free grid cells.
- Dropping a file that already has an icon repositions that icon instead of duplicating it.
- Desktop icons are draggable. Right-clicking one offers Open, Show in Files, File info and Remove from desktop; removing an icon does not remove the file from the library.
- Icons are kept above the sponsor strip and clamped to the current viewport.

### 4.4 Files window

- Opened from the Files shortcut or the dock.
- Local picker and drop; imports open in windows and do not create desktop icons.
- “Add files to desktop…” imports without opening and pins to the next free desktop slot.
- Recent files list; clicking opens the file.
- No browser context menu anywhere in the window.

### 4.5 First visit

- On a first visit with no saved workspace, open the landing window over the desktop.
- Closing the landing or taking an action marks it seen.
- Returning users restore the saved workspace; the landing does not reopen.
- Help → Reset desk clears the workspace layout and welcome flag, then reopens the landing.
- “Welcome” desktop shortcut reopens the landing at any time.

### 4.6 Sponsors

Top-right, 4 rows × 2 columns, web only. “Sponsored by” is the user-facing label. Typographic wordmarks for now; links point to the real sites. Logos can replace wordmarks later without changing the layout.

| Row | Left | Right |
|---|---|---|
| 1 | Manolea — manolea.nl | LevitateOS — levitateos.org |
| 2 | AcornOS — levitateos.org/acorn | statsfor.app — statsfor.app |
| 3 | shippibility — shippibility.com | rbee stream — rbee.stream |
| 4 | Restobesto — restobesto.biz | Factory — sodaos.dev/factory |

- Sponsor panel is a solid surface with a 1px border; no fake badges, ratings or claims.
- Links open in a new tab with `rel="noopener noreferrer"`.
- No sponsor panel in the native app.
- No placeholders when the real list is available; the eight entries above are the current list.

### 4.7 Windows and dock

- One document per window; opening the same file focuses the existing window.
- Drag, resize, focus, z-order, minimize, maximize, restore, close.
- Snap left, right and top; tile and cascade from the command palette.
- Dock keeps open windows and offers Files, Download, theme and Help.
- Theme toggle is dock-only in the web app. No theme control in any window shell.

### 4.8 Download surfaces

- Public `/download` page on the website.
- In-app Download window shows the same content.
- The desktop Download shortcut opens the window.
- The page is the canonical explanation of PWA versus native user value.

## 5. Context menus

### 5.1 System

- One app-owned `ContextMenu` component and one store.
- Capture `contextmenu` at the app root; prevent the browser menu; resolve the surface from `data-context-surface`/`closest`.
- Position clamped to the viewport. Close on click-away, Escape, scroll and window blur.
- Keyboard: Menu key / Shift+F10, ArrowUp/Down, Enter, Escape; focus returns to the invoking element.
- ARIA: `role="menu"` / `role="menuitem"`, accessible labels, disabled states.
- Touch: long-press opens the same menu; suppress browser callouts on app surfaces.
- The browser's own chrome cannot be controlled. Every **in-app** surface is covered.
- In editable fields, Cut/Copy/Paste/Select all are real actions via the Clipboard API. If paste is denied, show a clear message; do not fall back to the browser menu.

### 5.2 Surface map

| Surface | Menu items |
|---|---|
| Desktop background | Open files; Add files to desktop…; Welcome; Download EditFiles; Change wallpaper; Help |
| Desktop file icon | Open; Show in Files; File info; Remove from desktop |
| Files / Download / Welcome shortcut | Open; relevant page action |
| Sponsor wordmark | Open sponsor; Copy link; About sponsorship |
| Window title bar | Minimize; Maximize/Restore; Snap left; Snap right; Close |
| Dock window chip | Focus; Minimize; Maximize; Close; Show in Files |
| Dock background | Files; Add files to desktop…; Show desktop; Switch appearance; Help |
| PDF page | Copy selected text; Select all; Find; Export current page; Print |
| Table cell | Undo; Cut; Copy; Paste; Select all; Insert row; Insert column; Delete row; Export CSV |
| Text editor | Undo; Cut; Copy; Paste; Select all; Save a copy |
| Image | Copy image; Save a copy; Fit; Actual size |
| Files recent row | Open; Add to desktop; File info |
| Download row/link | Open link; Copy link |
| Dialog | Close; dialog-specific actions |
| Text input | Undo; Cut; Copy; Paste; Select all |

## 6. Persistence

### 6.1 Scope

Persist the workspace only:

- library documents and original file blobs
- working copies (text and CSV edits)
- desktop icons and exact positions
- open windows, bounds, minimized/maximized state, active window
- per-window view state (PDF page and zoom)
- wallpaper, theme, welcome-seen flag

Do not persist undo history, text selection, scroll positions or transient side-panel state.

### 6.2 PWA storage

- OPFS: file bytes and working copies, keyed by document id.
- IndexedDB: document metadata, desktop layout, window layout, preferences.
- Service worker: shell and lazy engine chunks, offline support.
- Request persistent storage after a user action; show storage status in Help.
- Save debounced after changes; flush on `visibilitychange`/`pagehide`.
- Use versioned state and migrations.
- Export/import a workspace backup (zip) for safety; clearing browser data or browser eviction removes the workspace.
- Use Web Locks or a single-writer guard if multiple tabs edit the same origin.

### 6.3 Native storage

- Real files and folders on disk; the native app already works with real paths.
- Workspace state and working copies live in a real folder, not browser storage.
- The native Start window remains the file-selection window. No wallpaper, sponsors or landing.
- The download page explains the difference in user terms.

## 7. Native shell change

Keep the native app as it is except for the theme control.

- Add `showTheme` to `ShellBar.svelte`; wrap the theme button in `{#if showTheme}`.
- In `+page.svelte`, pass `showTheme={!batchMode && !generatorMode && mode === "start"}`.
- Document windows lose the theme toggle; the Start/file-selection window keeps it.
- Native menus and OS window chrome remain native.
- Web-only desk code must be dead-code eliminated from the Tauri build.

## 8. Architecture

### 8.1 One app, two targets

Keep one SvelteKit app and add a web build target. The Tauri build remains the native document-window host. The web build renders the desk host.

- `$platform` build alias: `platform/tauri` or `platform/web`.
- Compile-time `WEB_DESK` flag selects the root host.
- Vite/web-only dependencies are loaded behind dynamic imports so the Tauri bundle does not preload them.
- Service worker, manifest and PWA install code are web-build only.
- If the web target diverges in release cadence, split into `apps/web` plus shared packages later; do not fork now.

### 8.2 Extraction

- Lift the per-document state and PDF UI out of `routes/+page.svelte` into `DocumentWindow.svelte` and `PdfWorkspace.svelte`.
- Extract the PDF manipulation code out of the Tauri commands into a shared `core-pdf` Rust crate. The core takes bytes in and returns bytes out; no filesystem paths, no Tauri types. Tauri wraps it for native calls; `wasm-bindgen` wraps the same crate for the web worker.
- Keep the PDF.js viewer for rendering, search and text layer. It is not the manipulation engine.
- Keep `FileWorkspace` for image/table/text sessions.
- `DesktopHost` renders wallpaper, shortcuts, sponsors, dock, window manager and page windows.
- Page windows: Welcome, Files, Download; use one page-window component with per-page content.
- Shared shell: remove the theme control from document shells; keep it in the web dock and native Start window.

### 8.3 Platform adapter

The UI must not call Tauri `invoke` directly.

- `files`: pick, read, write, list, remove, export.
- `pdf`: render/read (PDF.js); manipulate via the shared `core-pdf` Rust crate — native for Tauri, `wasm32` for web. Merge/split/rotate/extract/compress/sign as implemented.
- `image`, `table`, `text`, `archive`: per-platform capabilities.
- `capabilities`: available / partial / unavailable, surfaced in the Formats dialog and disabled actions.
- Tauri: shared Rust crates plus existing commands.
- Web: OPFS/IndexedDB; PDF.js; shared PDF WASM; SheetJS; Canvas; zip.js/fflate. Media, archives and Typst are marked unavailable.
- Unsupported actions say why; never pretend.
- The PDF WASM module runs in a Worker, is versioned with the app, and has an explicit memory limit.

### 8.4 Context menu

- App-root component; no route owns its own browser-menu workaround.
- Surface definitions live in one module so menu copy and actions stay consistent.
- Test text editing with real clipboard permissions.

### 8.5 PWA

- Static SvelteKit build.
- Manifest, icons, install prompt and offline shell.
- Cache shell first; cache PDF.js and the shared PDF WASM on first use.
- The PDF WASM build is shipped as a versioned asset with its own smoke test.
- If threaded WASM is added, hosting must support COOP/COEP; choose the host before promising it.
- No analytics, accounts, uploads or telemetry.

### 8.6 Single-source guardrails

The web target is a **host**, not a second implementation. These rules are part of the build, not just review advice.

- One SvelteKit app, two build targets. Do not create `apps/web` as a copy of the desktop app.
- `$host` resolves to `host/tauri/Page.svelte` or `host/web/Page.svelte`. A host file may compose shared components; it may not own a document workspace.
- `$platform` resolves to `platform/tauri.ts` or `platform/web.ts`. No other file may import `@tauri-apps/*` or use browser-only file/storage APIs.
- Shared code is the only home for: `ShellBar`, `DocumentWindow`, `PdfWorkspace`, `FileWorkspace`, `ContextMenu`, design tokens, copy, capability matrix, session state and window state.
- Host-only code is limited to orchestration: native OS window creation vs the web window manager; native menu routing vs the web dock; native storage vs OPFS/IndexedDB.
- The web-only desktop (wallpaper, sponsors, Welcome, Download, desk/dock window manager) has no native counterpart and is therefore not duplication. The native Start window stays the file-selection window.
- The native theme toggle is a `showTheme` prop on the shared `ShellBar`, not a second shell.
- The shared context menu component is one implementation. Surface definitions may differ by host, but the menu behavior, positioning, keyboard handling and text-editing actions are shared.
- Copy lives in one module. Web-only and native-only strings are sections in that module, not separate copies.

CI and review gates:

- `pnpm check`, `pnpm test`, `pnpm build` (Tauri) and `pnpm build:web` (PWA) all run in CI.
- ESLint `no-restricted-imports` enforces the platform boundary:
  - `@tauri-apps/*` only under `src/lib/platform/tauri/` and `src/lib/host/tauri/`.
  - browser file/storage/window APIs only under `src/lib/platform/web/` and `src/lib/host/web/`.
- A source check fails if a file under `src/lib/ui/` or `src/lib/core/` imports a host or platform module.
- A document workspace must have exactly one implementation. If a web workspace starts as a copy of an existing one, stop and extract the shared component instead.
- PDF manipulation exists once in `core-pdf`. The web build must not add `pdf-lib` (or another PDF manipulation library) for the same operations; CI fails if it does.
- The web E2E suite exercises the shared document flow through the web host. The Tauri suite exercises the same flow through native windows. Both use the same adapter contract tests.
- Rust unit tests cover `core-pdf`; a WASM smoke test verifies the same merge/split/rotate/extract/compress fixtures through the browser wrapper.

### 8.7 Engine duplication

One user-visible flow, with platform-specific engines only where the platform requires them:

| Area | Native | Web | Shared? |
|---|---|---|---|
| PDF render/search | PDF.js in WebView | PDF.js | yes |
| PDF merge/split/rotate/extract/compress | `core-pdf` (Rust) | `core-pdf` compiled to WASM | yes |
| PDF sign (when real) | `core-pdf` or one image-overlay engine | same | yes |
| Tables | `calamine` / `csv` | `core-table` compiled to WASM | yes |
| Images | `image` / AVIF / WebP / `sips` | `core-image` WASM + heic2any for HEIC + Canvas | yes |
| Office document text | `quick-xml` | `core-office` compiled to WASM | yes |
| Text decoding | `encoding_rs` / `chardetng` | `core-text` compiled to WASM | yes |
| Archives | `zip` / `tar` / `flate2` / `sevenz-rust2` / `bsdtar` | `core-archive` WASM; libarchive WASM for RAR | yes |
| Media | `ffmpeg` sidecar | `ffmpeg` compiled to WASM | yes |
| Typst generation | `typst` sidecar | typst.ts WASM + local Libertinus fonts | yes |
| QR generation | `qrcode` | `core-qr` WASM | yes |

Decisions:

- **No capability is native-only.** A format or operation is either shipped on
  both platforms or removed from both. The capability matrix must never say
  “desktop only”.
- Byte-oriented operations live in shared crates (`core-pdf`, `core-table`,
  `core-image`, `core-office`, `core-text`, `core-archive`) compiled for native
  and `wasm32`. The browser does not grow a second parser or converter for the
  same job.
- Media and Typst use their upstream engines compiled to WASM (`ffmpeg.wasm`,
  `typst.ts`). Native uses the same upstream engines as sidecars.
- RAR extraction uses libarchive on both platforms: `bsdtar` natively and the
  libarchive WASM build in the browser.
- HEIC decode uses libheif on both platforms. Native currently shells out to
  `sips` on macOS; replace that with libheif so the browser can share the codec.
- Browser storage (OPFS/IndexedDB) and missing OS integration (file
  associations, menu bar, double-click opening) are the only parity
  exceptions. They are mechanics, not missing capability.
- The adapter contract and capability matrix make every gap explicit. A gap is
  a release blocker, not a “desktop only” label.
- The prototype is not a maintained second implementation. Port from it, then archive or delete it. It must not remain as an alternate code path.

WASM constraints for shared cores:

- Bytes-in, bytes-out; no filesystem paths, no Tauri types, no OS-specific calls.
- Runs in a Web Worker; the UI never blocks on PDF manipulation.
- Explicit input/output memory limits and a clear error for oversized files.
- Built by `wasm-pack`/`wasm-bindgen` in CI, with the same fixture tests as native.
- If a shared core proves impossible for a specific operation, the fallback is to remove that operation from both platforms, not to add a second engine.


## 9. Prototype port

The prototype is at `~/.opencode/plan/ef-desk-demo`. It is not the product, but it is not wasted.

Reuse:

- CSS tokens, wallpaper layer, desktop shortcuts, sponsor layout, window chrome, dock, wallpaper picker.
- Window manager geometry/snap/resize behavior.
- Desktop drop, icon placement, Add-to-desktop and remove behavior.
- OPFS/IndexedDB state model and restore sequence.
- Context menu surface map.
- End-user copy drafts and the download comparison.
- PDF.js/table/text/image browser implementations.

Rewrite:

- Vanilla DOM state into Svelte 5 state/stores.
- Local-only state into the platform adapter.
- The prototype's design-canvas labels and test hooks are removed.
- The native Tauri engine adapter is not in the prototype.

Port order:

1. Copy wallpapers into app static assets.
2. Extract/port the shell and window manager into Svelte.
3. Port Files/Welcome/Download page windows.
4. Port desktop icons, drop and persistence.
5. Port context menu component and surface actions.
6. Port browser workspaces and capability matrix.

## 10. Delivery phases

### Phase 0 — plan and guardrails

- Approve this plan.
- Amend `STACK.md` (web target, browser storage), `DESIGN_RULES.md` (web desk exception and copy rules), `SHELL.md` (web desk shell).
- Keep the prototype as the reference.

### Phase 1 — shared shell and PDF core extraction

- Extract `DocumentWindow`/`PdfWorkspace`.
- Extract `core-pdf` from the Tauri PDF commands: bytes-in/bytes-out, no filesystem or Tauri types.
- Add the native wrapper and the `wasm32`/Worker wrapper; run the same fixture tests through both.
- Add `$platform` adapter skeleton and `web`/`tauri` targets.
- Build the web shell, manifest and service worker plumbing.
- Desktop app behavior unchanged; `pnpm check`/tests stay green.

### Phase 2 — desk and page windows

- Wallpaper, shortcuts, sponsor panel, dock.
- Welcome, Files, Download page windows.
- Window manager, snap, tile, cascade.
- App-owned context menu system on every surface.
- Desktop copy/layout review at 1440, 1024 and 390.

### Phase 3 — workspace persistence and drop surface

- OPFS/IndexedDB document store.
- Desktop drop, icon placement, drag, pin, remove.
- Workspace save/restore: icons, windows, working copies, PDF page/zoom, prefs.
- Backup/export and storage status.
- Drop-versus-window behavior tests.
- PDF fixtures pass through native `core-pdf` and WASM `core-pdf` with equivalent page/content results.

### Phase 4 — browser workspaces and download page

- PDF tools call the shared `core-pdf` WASM; PDF.js renders. No `pdf-lib` PDF manipulation.
- Image/table/text workspaces use their browser adapters; PDF/image/table/text capability matrix stays honest.
- Media, archives and Typst are marked unavailable on web.
- Public `/download` page and in-app Download window.
- Sponsor links and typographic marks.
- PWA install/offline.

### Phase 5 — quality and release

- Accessibility pass: menus, focus, keyboard, contrast on all wallpapers.
- Performance: lazy engines, window lifecycle, cache eviction.
- Security: sanitize previews, CSP, external links, archive path safety.
- PWA release pipeline and GPL notices.
- Native theme change verification.
- Update docs and release notes.

## 11. Test and acceptance

### Functional acceptance

- Drop on wallpaper creates an icon at the drop position and does not open a window.
- Drop on Files/window opens a document and does not create a desktop icon.
- Add files to desktop pins without opening.
- Desktop icons drag; remove does not delete the file.
- Reload restores icons/positions, open windows/bounds/state, working copies and PDF page/zoom.
- First visit opens the landing; returning visit restores the workspace; Reset desk returns to the landing.
- Theme control exists in the web dock only, and in the native Start window only.
- Sponsor strip is top-right, 4 × 2, with the eight links.
- Download page explains PWA versus native and shows honest platform status.
- No browser context menu appears on any in-app surface; text editing actions work.
- PDF merge/split/rotate/extract/compress use `core-pdf` on both targets; no `pdf-lib` or second PDF manipulation engine exists.
- Media, archives and Typst are unavailable on web, with an honest reason.

### Automated

- Unit: state schema, icon placement, menu resolution, capability mapping, sponsor data.
- Browser E2E: drop, pin, persistence reload, window restore, context menu suppression, download page copy.
- Tauri: `pnpm check`, `pnpm test`, `cargo test`; manual Start/document theme assertions.
- PWA: service worker/offline and storage persistence tests.

### Manual and visual

- 1440, 1024 and 390 widths; light and dark; all six wallpapers in both themes.
- Keyboard-only menus and windows.
- Screen reader labels for menu/dock/window controls.
- Right-click every surface and text field; no browser menu.
- PWA install, reload, clear-site-data warning, backup/export.

## 12. Risks and open questions

- Browser-managed storage can be evicted or cleared. The download page states this; backup/export is required.
- Custom context menus can break native text editing and clipboard. Test paste permissions and provide a clear fallback message.
- Sponsor panel top-right conflicts with the landing window at narrower widths. The landing shifts left below 1320; verify at 1024.
- `core-pdf` is now bytes-in/bytes-out and shared by native and WebAssembly. Keep both paths running the same fixture tests when it changes.
- PDF WASM has size and memory costs. Measure the module, cache it, and enforce a file-size limit with an honest error.
- Images, office text, archives, media and Typst are not yet shared cores. Each
  is a release blocker for parity; do not substitute a second native-only
  engine or quietly leave a “desktop only” label.
- WASM size and first-use download cost: ffmpeg and Typst are the largest
  modules. Load them on demand, cache them, show progress and enforce memory
  limits. Native keeps using sidecars, so performance differs even when the
  result does not.
- The web build and native build must not diverge in shell behavior. The compile-time target and shared components are the guard.
- Native workspace folder location is still open. The download copy says “a real folder”; implementation must name/choose it.
- Sponsor logos/links: names and URLs are known; logo assets are not supplied. Wordmarks ship now; logos later.
- Download hosting target is undecided. COOP/COEP only matters if threaded WASM is added.
- GPL distribution: the web build is distribution. Source and third-party notices must be reachable.

## 13. Non-goals

- No undo history or scroll-position persistence.
- No wallpaper/sponsors/landing/download in the native Start window.
- No browser context menus inside the app.
- No accounts, uploads, telemetry or cloud sync.
- No second PDF manipulation engine, including `pdf-lib` for the same operations.
- No capability that exists only on one platform. Parity is the release gate.
- No attempt to reproduce OS integration inside the browser: file
  associations, menu-bar commands, double-click opening and background
  filesystem access remain native-shell mechanics.
- No shipping of the prototype's design-canvas copy.
