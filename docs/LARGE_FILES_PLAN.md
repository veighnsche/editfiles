# Large files plan

Status: Phase 1–4 implemented (2026-12-08). The Phase 3 and Phase 4 status sections list what was measured and what remains unverified; the final limits are in the release-notes list below.
The Phase 2 status below lists the few acceptance checks that could not be exercised in this environment.
Checked against `main` after the Phase 1 commits; section 1's audit rows describe the code before
Phase 1.

Goal: EditFiles opens, views and edits large files on both hosts without freezing a window,
losing work or failing in silence. When a file really is too big, it says so before any
work starts, in the same words everywhere.

Hosts:

- **Native**: the Mac app (Tauri v2, WKWebView, Rust).
- **Web**: the desk at editfiles.app (Chromium, Safari, Firefox; WASM cores, ffmpeg.wasm,
  OPFS and IndexedDB).

---

## 1. Current state

### 1.1 Audit items, re-checked

| ID | Status now | Notes |
|---|---|---|
| SHELL-38 | Confirmed | Sync commands still run on the main thread (Tauri v2 runs non-`async` commands there). The list is in 1.3. |
| NATIVE-SHELL-F5 | Confirmed | `let _ = open_file(...)` at [lib.rs:40](../apps/desktop/src-tauri/src/lib.rs). |
| DESK-9 | Confirmed | `importFiles` copies files one by one with no progress ([state.ts:634](../apps/desktop/src/lib/desk/state.ts)). |
| DESK-24, WEB-DESK-F7 | Confirmed | Backup is base64 inside one JSON string ([backup.ts:21](../apps/desktop/src/lib/desk/backup.ts), [backup.ts:44](../apps/desktop/src/lib/desk/backup.ts)). Import refuses more than 512 MB ([backupCodec.ts:124](../apps/desktop/src/lib/desk/backupCodec.ts)). |
| WEB-DESK-F5 | Fixed | `writeStores` waits for `oncomplete` and throws `StorageWriteError` ([storage.ts:90](../apps/desktop/src/lib/desk/storage.ts)). |
| WEB-SHELL-F30 | Fixed | Failures are counted per file, and `importSummary` reports them ([state.ts:655](../apps/desktop/src/lib/desk/state.ts)). |
| MEDIA-J5 | Confirmed | The whole blob goes into `arrayBuffer()` ([mediaHost.ts:363](../apps/desktop/src/lib/platform/web/mediaHost.ts)). The probe still has an 8 s timeout ([mediaHost.ts:130](../apps/desktop/src/lib/platform/web/mediaHost.ts)). |
| MEDIA-J17 | Confirmed (memory) | Input is copied into the ffmpeg MEMFS ([mediaCore.ts:55](../apps/desktop/src/lib/desk/mediaCore.ts)). |
| MEDIA-F6 | Partly fixed | The in/out range now applies on both hosts. There is still a single-pass `palettegen` with no duration cap ([media.rs:986](../apps/desktop/src-tauri/src/media.rs), [mediaCore.ts:181](../apps/desktop/src/lib/desk/mediaCore.ts)). Native convert uses `run_engine`, so it has no progress or cancel. |
| PDF-34 | Partly fixed | Go to Page exists. Thumbnails stop at 80 ([PdfWorkspace.svelte:427](../apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte)). Copy All Text walks every page with no progress or cancel ([PdfWorkspace.svelte:528](../apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte)). |
| PDF-44 | Mostly fixed | DPR is capped to 16 MP ([PdfWorkspace.svelte:390](../apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte)). A page with an extreme aspect ratio can still pass 32,767 px on one side. |
| PDF-F14 | Confirmed | The native host defines no `limits`, so `printLimit` is undefined ([PdfWorkspace.svelte:84](../apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte), [PdfWorkspace.svelte:655](../apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte)). |
| PDF-F31 | Confirmed | `saveFiles` calls `addAndOpen` once per page ([pdfHost.ts:105](../apps/desktop/src/lib/platform/web/pdfHost.ts)). |
| PDF-M2 | Confirmed | The work runs before the save panel opens. |
| BATCH-J39 | Confirmed | Native refuses files over 2 GB (`canonical_file`). Web reads each file whole ([batchHost.ts:265](../apps/desktop/src/lib/platform/web/batchHost.ts)). |
| DOCS-J4 | Confirmed | Native reads only 4 MB of a CSV. Web reads the whole file first, then cuts it ([tableHost.ts:104](../apps/desktop/src/lib/platform/web/tableHost.ts)). |
| ARC-04, ARC-05 | Confirmed | Everything is extracted in memory before the picker opens ([archiveHost.ts:55](../apps/desktop/src/lib/platform/web/archiveHost.ts)). |
| ARC-08 | Confirmed | Fixed totals and no ratio guard. Native extraction is sync, with no progress or cancel ([lib.rs:673](../apps/desktop/src-tauri/src/lib.rs)). |
| DESK-38, WEB-DESK-F33 | Confirmed | Two hard-coded engine paths ([worker/index.js:1](../apps/desktop/worker/index.js)). Paths are unversioned. |

### 1.2 New findings (not in the audit)

| # | Host | Finding | Ref |
|---|---|---|---|
| N1 | native | **The 2 GB cap applies to every kind, including video.** `canonical_file` refuses any file over 2 GB. The media pipeline already streams from disk, so this cap is the only thing stopping multi-GB video. | [files.rs:143](../apps/desktop/src-tauri/src/files.rs) |
| N2 | native | **PDF edits fail above 128 MB.** Edits run in WASM inside the webview, then go back to Rust as base64. `write_base64_file` refuses more than 128 MB of raw data. Save in place refuses more than 400 MB of base64 (about 300 MB of PDF). The open cap is 512 MB. | [lib.rs:617](../apps/desktop/src-tauri/src/lib.rs), [save_in_place.rs:156](../apps/desktop/src-tauri/src/save_in_place.rs), [pdfHost.ts:53](../apps/desktop/src/lib/platform/tauri/pdfHost.ts) |
| N3 | native | **Opening a PDF loads the whole document** with `lopdf::Document::load`, just to count its pages. This runs on the main thread. | [documents.rs:43](../apps/desktop/src-tauri/src/documents.rs) |
| N4 | native | **`inspect_image` decodes every pixel** to read the width, height and alpha. It is sync. | [images.rs:509](../apps/desktop/src-tauri/src/images.rs), [images.rs:533](../apps/desktop/src-tauri/src/images.rs) |
| N5 | native | **`read_table` parses a whole workbook** of up to 64 MB with calamine on the main thread. | [lib.rs:712](../apps/desktop/src-tauri/src/lib.rs) |
| N6 | web | **The text host reads the whole file before it checks the 8 MB cap.** | [textHost.ts:46](../apps/desktop/src/lib/platform/web/textHost.ts) |
| N7 | web | **A PDF working copy is stored as base64** in IndexedDB on every edit. | [pdfHost.ts:64](../apps/desktop/src/lib/platform/web/pdfHost.ts), [storage.ts:268](../apps/desktop/src/lib/desk/storage.ts) |
| N8 | web | **Import has no size or quota check before copying,** no cancel, and no persistence request before a big import. | [state.ts:656](../apps/desktop/src/lib/desk/state.ts) |
| N9 | web | **Image rasterize has no size check before it draws to the canvas.** Above the WebKit canvas limit it produces a blank image. | [imageHost.ts:98](../apps/desktop/src/lib/platform/web/imageHost.ts) |
| N10 | both | **Whole-sheet transforms refuse CSVs over 512 MB.** They build a `Vec<Vec<String>>`, which takes several times the file size. | [tables.rs:179](../apps/desktop/src-tauri/src/tables.rs), [core-table lib.rs:161](../crates/core-table/src/lib.rs) |
| N11 | both | **Size messages use three phrasings,** "import limit", "preview limit" and "browser limit". Help has no section on sizes. | [HelpDialog.svelte:80](../apps/desktop/src/lib/HelpDialog.svelte) |

### 1.3 Caps by kind and host

"Mem" is peak memory for the file's bytes. ×N means N copies in memory.

| Kind | Host | Real cap | Enforced at | At or past the cap | Mem |
|---|---|---|---|---|---|
| Any file | native | 2 GB | [files.rs:143](../apps/desktop/src-tauri/src/files.rs) | From the Open dialog: an error. From Finder, the Dock or the CLI: nothing (F5). | n/a |
| Any file | web | none (storage quota) | none | Copied into OPFS. On a quota error: "Browser storage is full…" after the copy has started. | Streamed into OPFS. 1 extra copy on disk. |
| Video/audio | native | 2 GB (N1) | files.rs:143 | Refused | Streamed by ffmpeg. Played through the asset protocol. Good. |
| Video/audio | web | none to open; WASM heap to process | none | Tab OOM or ffmpeg error | ×3: `arrayBuffer`, blob URL, MEMFS ([mediaHost.ts:363](../apps/desktop/src/lib/platform/web/mediaHost.ts), [mediaCore.ts:55](../apps/desktop/src/lib/desk/mediaCore.ts)) |
| GIF export | both | none | none | Memory grows until the OOM | Every frame is queued for `palettegen` |
| PDF view | native | 512 MB | [documents.rs:31](../apps/desktop/src-tauri/src/documents.rs) | "This PDF is larger than the 512 MB limit." | lopdf load (main thread) + IPC bytes + pdf.js copy + `current` (×3–4) |
| PDF edit | native | 128 MB written, 300 MB saved (N2) | [lib.rs:617](../apps/desktop/src-tauri/src/lib.rs), [save_in_place.rs:156](../apps/desktop/src-tauri/src/save_in_place.rs) | "The export payload is too large to write safely." after the work is done | WASM + base64 string (+33%) |
| PDF view | web | none | none | Tab OOM | Whole blob + pdf.js copy |
| PDF edit | web | 256 MB, split 50 pages, print 50 pages | [pdfHost.ts:145](../apps/desktop/src/lib/platform/web/pdfHost.ts), core [MAX_PDF_BYTES](../crates/core-pdf/src/lib.rs) 512 MB, split 500 | "larger than the 256 MB browser limit" | ×3 + base64 working copy (N7) |
| PDF print | native | none | [PdfWorkspace.svelte:647](../apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte) | A hang, then the webview is killed | Every page as a PNG data URL |
| Text | native | 8 MB | [files.rs:243](../apps/desktop/src-tauri/src/files.rs) | "larger than the 8 MB preview limit" | Whole string; `split("\n")` on each change ([TextWorkspace.svelte:80](../apps/desktop/src/lib/workspaces/text/TextWorkspace.svelte)) |
| Text | web | 8 MB, checked after the whole file is read (N6) | [textHost.ts:47](../apps/desktop/src/lib/platform/web/textHost.ts) | Same message | Whole file read first |
| CSV/TSV preview | native | 4 MB read, 200×30 shown | [core-table lib.rs:26-28](../crates/core-table/src/lib.rs), [tables.rs:28](../apps/desktop/src-tauri/src/tables.rs) | A truncated grid with a note | Bounded. Good. |
| CSV/TSV preview | web | same 200×30, but the whole file is read | [tableHost.ts:104](../apps/desktop/src/lib/platform/web/tableHost.ts) | Same | Whole file read, then cut |
| CSV transform/convert | both | 512 MB | [core-table lib.rs:161](../crates/core-table/src/lib.rs) | Error | `Vec<Vec<String>>` at about 5–10× the file size |
| XLSX/XLS/ODS | both | 64 MB | [core-table lib.rs:29](../crates/core-table/src/lib.rs) | Error. Native parses it on the main thread (N5). | Whole workbook |
| Documents | both | 64 MB; RTF 4 MB native, 4 MB in core | [office.rs:5-6](../apps/desktop/src-tauri/src/office.rs), [core-office lib.rs:7-8](../crates/core-office/src/lib.rs) | "larger than the 64 MB preview limit" | Whole file |
| Images | native | 40 MP / 12,000 px per side for edits; open is not capped, but it decodes in full (N4) | [core-image lib.rs:11-12](../crates/core-image/src/lib.rs), [images.rs:509](../apps/desktop/src-tauri/src/images.rs) | Error on edit. Freeze on open. | Full RGBA decode on the main thread |
| Images | web | 40 MP for edits; no rasterize check (N9) | [imageHost.ts:205](../apps/desktop/src/lib/platform/web/imageHost.ts) | Error, or a blank canvas | Canvas + PNG blob + bytes |
| Archives | native | Open 2 GB; extract 4 GB / 50k files; list 1,000 entries | [archives.rs:12-14](../apps/desktop/src-tauri/src/archives.rs) | Error. Partial files are left behind. Sync. | Streamed from disk. Good. |
| Archives | web | Open 512 MB; extract 1 GB / 10k files | [archiveHost.ts:17-19](../apps/desktop/src/lib/platform/web/archiveHost.ts) | "larger than the 512 MB browser limit" | Whole archive + every extracted file in memory |
| Backup | web | Export: V8 string limit (about 400 MB of files). Import: 512 MB. | [backup.ts:44](../apps/desktop/src/lib/desk/backup.ts), [backupCodec.ts:124](../apps/desktop/src/lib/desk/backupCodec.ts) | "Invalid string length", or the tab crashes | All files as base64 + 1 JSON string |
| Batch | native | 2 GB per file, 2,000 files | files.rs:143, [batch_files.rs:8](../apps/desktop/src-tauri/src/batch_files.rs) | Error per file | Path-based. Good. |
| Batch | web | 2,000 files; memory per file | [batchHost.ts:30](../apps/desktop/src/lib/platform/web/batchHost.ts) | OOM | Whole file per item |

Native commands that touch file contents and still run on the main thread: `compress_pdf`,
`merge_pdfs`, `extract_pdf_pages`, `rotate_pdf`, `split_pdf`, `copy_pdf`, `copy_file`,
`write_base64_file`, `read_pdf_bytes`, `list_archive`, `extract_archive`, `create_zip`,
`create_7z`, `create_tar`, `compress_gz`, `read_table`, `write_table_csv`,
`read_document_text`, `read_text_file`, `inspect_image`, `resize_image`, `crop_image`,
`rotate_image`, `encode_image`, `compress_image`, `strip_image_metadata`,
`batch_resize_images`, `inspect_media`, `save_*_in_place`, `replace_with_working`,
`open_document`, `batch_files_info`, `scan_batch_folder` ([lib.rs](../apps/desktop/src-tauri/src/lib.rs),
[images.rs](../apps/desktop/src-tauri/src/images.rs), [save_in_place.rs](../apps/desktop/src-tauri/src/save_in_place.rs)).

---

## 2. Targets

### 2.1 Platform facts the targets rest on

| Constraint | Value | Consequence |
|---|---|---|
| WASM32 linear memory | 4 GB maximum. Memory64 has shipped in Chromium and Firefox but not Safari. | Plan for 4 GB on desktop and much less on iOS. Never put a whole large input in the WASM heap. Read it in chunks. |
| ffmpeg.wasm 0.12 heap | About 2 GB in practice (emscripten default maximum). MEMFS lives inside the heap. | Mount inputs with WORKERFS (reads from the `File` lazily). Only the output uses heap. |
| V8 string | About 2^29 UTF-16 units (≈ 1 GB of text, ≈ 512 MB of Latin-1). JSC allows about 2^31. | No whole-file strings past about 256 MB. No JSON+base64 backups. |
| `ArrayBuffer` | Over about 2 GB is unreliable across browsers (the cores already special-case Safari at 2,146,435,072 bytes). | Never allocate one buffer per file. Use `Blob.slice`. |
| Browser storage | Chromium: up to about 60% of disk per origin. Firefox: best-effort about 10 GB per group, persisted up to 50% of disk. Safari 17+: a share of disk per origin, evicted after 7 days of no use unless persisted or installed. | Check `storage.estimate()` before copying. Call `persist()` before big imports. Prefer linked files where the browser allows it (4.2). |
| WebKit and Chromium canvas | iOS WebKit: 16.7 MP per canvas. Desktop: about 268 MP area and 32,767 px per side, plus a total canvas memory budget. | Display through a downscaled bitmap. Process pixels in WASM, not on a canvas. |
| Tauri v2 IPC | Raw binary works (`ipc::Response`, raw request body). Base64 adds 33% and a string copy. The asset protocol serves `Range` requests. | Pass paths, not bytes. Let pdf.js, `<video>` and `<img>` read through the asset protocol. |
| Tauri v2 threads | Sync commands run on the main thread, and that freezes every window. | Every command that does I/O becomes `async` + `spawn_blocking`. |

### 2.2 Targets per kind

"View" is open, scroll and search. "Edit" covers edits, exports and conversions. A target is
what must work smoothly on a 16 GB Apple Silicon Mac and a desktop browser on that Mac.

| Kind | Native view | Native edit | Web view | Web edit | Why |
|---|---|---|---|---|---|
| Video/audio | no app cap (test at 20 GB) | no app cap | any size the browser plays | input 2 GB, output 1 GB | Native ffmpeg streams from disk. On the web, WORKERFS keeps the input out of the heap, and MEMFS holds only the output. |
| GIF | n/a | 60 s range | n/a | 30 s range | Two-pass palette: memory stays flat, but frames × time still decides the output size. |
| PDF | 2 GB / 10,000 pages | 1 GB (in Rust, by path) | 2 GB (ranged reads) | 512 MB; split 500 pages | lopdf takes about 2–3× the file size in memory. On the web that has to fit in 4 GB of WASM. pdf.js range loading needs no full copy. |
| PDF print | no cap (system print of the real file) | n/a | 200 pages | n/a | Rasterized web print costs about 1–2 MB per page. |
| Text/log | no app cap (test at 10 GB), read-only | 64 MB | 2 GB, read-only | 64 MB | A sparse line index plus positioned reads keeps view memory flat. An editor holds the whole string: 64 MB is about 128 MB as UTF-16, fine for CodeMirror. |
| CSV/TSV | 4 GB (test 2 GB / 20M rows) | row-by-row ops at any size; whole-table ops 1 GB | 1 GB | row-by-row ops 1 GB; whole-table ops 256 MB | A record index with byte offsets makes paging cheap. Sort, dedupe and combine need the data in memory unless an out-of-core engine is added (Q2). |
| XLSX | 256 MB | 256 MB | 128 MB | 128 MB | calamine `worksheet_cells_reader` streams cells. XLS and ODS stay at 64 MB (no streaming reader). |
| Image | 1 GP view, 250 MP edit | 250 MP | 250 MP view (desktop), 16 MP canvas on iOS | 100 MP (WASM), 40 MP on iOS | 250 MP of RGBA8 is 1 GB. 100 MP is 400 MB, and that times 3 working buffers fits in 4 GB of WASM. |
| ZIP | no app cap; list 1M entries | extract bounded by free disk and a ratio guard | 4 GB (Zip64, ranged); list 100k | extract streamed to a folder | The central directory is read with ranged reads, then entries stream out one at a time. |
| TAR/GZ | no app cap | same | 2 GB streamed | streamed | `DecompressionStream('gzip')` + a streaming tar parser. |
| 7z/RAR | no app cap | same | 512 MB | 512 MB | No streaming reader in the browser. Keep the in-memory cap. |
| Documents | 256 MB | n/a | 256 MB | n/a | Only `document.xml` and similar parts are read. Images inside the zip are skipped. |
| Backup | n/a | n/a | storage-bound | storage-bound | A stored ZIP built from blob parts takes no extra memory. |
| Import (web) | n/a | n/a | storage quota; linked files cost nothing | n/a | See 4.2. |

Memory budget for any view-only open: about 300 MB of JS heap plus memory for the visible
window, whatever the file size. Native Rust stays under 200 MB, except for an explicit
whole-table operation.

---

## 3. Approach per area

### 3.1 Off the main thread (native)

- Make every command in 1.3 `async` and run its body in `tauri::async_runtime::spawn_blocking`.
  The JS signatures do not change.
- Add `src-tauri/src/jobs.rs`, a generic version of `media_jobs.rs`:
  - A job id, an `AtomicBool` cancel flag and a `tauri::ipc::Channel<JobEvent>` for
    progress. Channels are the Tauri v2 tool for streaming; they replace global `emit`.
  - `JobEvent = Started{total} | Progress{done,total,label} | Finished | Failed{message}`.
  - One `cancel_job(id)` command for every kind. Cancel removes temp files.
- Run inspect and open off the main thread too:
  - `open_file` builds the window first, then sends the info.
  - `inspect_pdf` uses `lopdf::Document::load_metadata` (it exists in 0.48) for the page count.
  - `inspect_image` reads the header only: `ImageReader::into_dimensions`, and the decoder's
    `color_type` for alpha.
- Add a debug-only main-thread watchdog. It pings through `run_on_main_thread` every 50 ms
  and logs any stall over 100 ms. The acceptance checks use it.

### 3.2 No bytes over IPC (native)

- **PDF edits run in Rust, by path.** The Rust functions exist already in `documents.rs`.
  - Each edit writes a version file under `app_cache_dir/pdf-versions/<doc>/<n>.pdf`.
  - The viewer reloads it through `convertFileSrc`.
  - Undo and Redo move between version files.
  - Save calls `replace_with_working`.
  - Export copies the version file.
  - Delete `write_base64_file` and the base64 `save_pdf_in_place`.
- **pdf.js reads over the asset protocol.** Use
  `getDocument({ url: convertFileSrc(path), disableAutoFetch: true, rangeChunkSize: 1 MiB })`.
  The asset protocol answers `Range` requests, so a 2 GB PDF never sits whole in the webview.
- **Where bytes must go back to Rust** (canvas output, generated files), send a raw body
  (`invoke(cmd, bytes, { headers })`) to a `write_file` command. Never base64.
- **Print on macOS:** load the file into a `PDFDocument` (PDFKit, through `objc2-pdf-kit`)
  and call its `printOperation`. You get vector output, no cap and no rasterizing (Q3).

### 3.3 Handles instead of copies (web)

- **Chromium: link files.** Open with `showOpenFilePicker`. For drops, use
  `DataTransferItem.getAsFileSystemHandle()`. Store the `FileSystemFileHandle` in IndexedDB as
  `doc.link`. After a reload, `queryPermission`/`requestPermission` runs when the file is
  opened. Nothing is copied, so a 4 GB video costs no storage (Q1).
- **Safari and Firefox: copy, carefully.**
  - Check `storage.estimate()` first, with a 10% margin.
  - Call `navigator.storage.persist()` before the first import over 100 MB.
  - Copy with `file.stream().pipeThrough(counter).pipeTo(writable)` to get progress.
  - Safari has no `createWritable` on the main thread. There, write from a worker with
    `createSyncAccessHandle`, not an IndexedDB blob.
- **Read stored files as `File` objects.** `readDocBlob` already returns the OPFS `File`.
  Remove `readDocBytes` from every view path: hosts pass the `Blob`/`File` itself to workers,
  which read `blob.slice(a, b)`.
- **Media preview:** `URL.createObjectURL(storedFile)` wraps the stored file without copying it.

### 3.4 Streaming and ranged reads

| Area | Technique | Library or crate |
|---|---|---|
| Text/log | A sparse line index (one offset every 1,024 lines, plus a line count) built in 4 MB chunks. Pages are read with positioned reads: `FileExt::read_at` natively (not mmap, which crashes with SIGBUS if the file shrinks) and `Blob.slice` on the web. Encoding is detected from the first 64 KB. | `memchr` (in core-text, compiled to WASM as well) |
| CSV/TSV | A record index (byte offset every 1,024 records) built with an incremental parser, so quoted newlines are counted correctly. Rows come from offsets. Row-by-row transforms (trim, replace, change case, drop columns, filter) stream from input to output. | `csv-core` |
| XLSX | Stream cells for viewing. Write with a streaming writer. | `calamine` `worksheet_cells_reader` (0.39 has it), `rust_xlsxwriter` (constant-memory mode) |
| PDF (web) | `PDFDataRangeTransport` fed by `blob.slice()` from the stored `File`. | `pdfjs-dist` (already used) |
| ZIP (web) | Read the central directory with ranged reads. Stream each entry out. Zip64 support. | `@zip.js/zip.js` |
| TAR/GZ (web) | `DecompressionStream('gzip')` and a 512-byte-header tar parser. | none (about 80 lines) |
| Media (web) | `ffmpeg.mount('WORKERFS', { files: [file] }, '/in')`. The output stays in MEMFS. | `@ffmpeg/ffmpeg` (already used) |
| Documents | Open the zip, read only the text parts, cap each part at 64 MB. | `zip` (already used) |

### 3.5 Virtualized views

- **Grid** (`SheetGrid.svelte`):
  - Fixed row height and windowing on both axes, hand-rolled (fixed sizes make it about 150
    lines).
  - The sticky header and row numbers stay.
  - Rows are fetched in pages of 500 through `host.rows(from, count)`, with an LRU of 20 pages.
  - The column count comes from the index's widest record.
  - Cell edits go into a patch map. Save streams input to output with the patch applied.
- **Editable text** (64 MB or less): replace the `<textarea>` with CodeMirror 6
  (`@codemirror/view`, `@codemirror/state`, `@codemirror/search`). It renders only the visible
  lines, handles long lines and has search built in. The line-number gutter and the
  `split("\n")` reactive code go away.
- **Large text** (over 64 MB): a new read-only `LargeTextView.svelte`.
  - Fixed line height, no wrap, lines fetched by number.
  - Lines over 10,000 chars are cut, with a marker.
  - Go to Line, and search through the index as a job with progress and Cancel.
- **PDF thumbnails:** render only the visible ones ±10 with an `IntersectionObserver`. Remove
  the cap of 80.
- **Archive list:** the same windowed list. Listings arrive in pages from the host.

### 3.6 Workers (web)

- Each core runs in a worker already (pdf, table, archive, image, office). Add text indexing
  to a `text-worker.ts`.
- A worker receives the `File` (structured clone is a handle, not a copy) and reads slices.
- Copy All Text and search in pdf.js yield every 10 pages and report progress.

### 3.7 Progress and cancel

- The shared contract is `JobOptions { signal?: AbortSignal; onProgress?(p: JobProgress) }`
  with `JobProgress { done: number; total?: number; label: string }`.
- Native: `signal` is wired to `cancel_job`. Web: `signal` terminates or aborts the worker.
- **Ask first, work second** (PDF-M2): take the destination before the work starts.
  Cancelling the panel is silent, because nothing has started.
- **Cancel is honest:** temp output is deleted. A multi-file job reports what was finished.

### 3.8 Size checks up front

- One source of truth, `src/lib/limits.json`, keyed by kind, host and operation. Rust reads
  it with `include_str!` and serde; TS imports it.
- Check before any read, copy or decode: at open, at import, before each operation and before
  each batch item.
- Use the cheapest facts available: file size, PDF page count from metadata, image size from
  the header (`image` natively; a 1 KB header parse on the web).

### 3.9 Backup format v2

- Replace JSON+base64 with a **stored ZIP** (no compression; most payloads are compressed
  already). The extension is `.editfiles-backup`.
  - `manifest.json` holds the format, version, prefs, workspace, doc metadata and text/table
    working copies.
  - `files/<id>` holds the original bytes.
  - `working/<id>.pdf` holds PDF working copies.
- **Write:** compute CRC-32 per file in a worker by streaming it. Then build
  `new Blob([localHeader, storedFile, …, centralDirectory])`. The blob parts point at the
  OPFS files, so memory stays flat in every browser with no streaming download. Use Zip64
  records past 4 GB.
- **Read:** `@zip.js/zip.js` `BlobReader` reads the manifest first.
  - Stream each entry into an OPFS staging folder.
  - Swap the records in one IndexedDB transaction.
  - Then rename or remove the staged files. A failure leaves the desk as it was.
- Keep importing v1 JSON backups up to 512 MB.

---

## 4. UX rules

### 4.1 Words

Add these to `vocabulary.ts`:

- `ACTIONS.cancel = "Cancel"`.
- `ACTIONS.goToLine = "Go to Line…"`.
- A `SIZE` block with `readOnly: "Read-only"` and `desktopApp: "the desktop app"` (already used
  in `quotaMessage`).
- Retire "preview limit", "browser limit" and "import limit". Each points to the
  `tooLargeMessage` wording.

All text comes from `limits.ts` helpers, never from inline strings:

| Situation | Pattern (sentence case, ends with a period) | Example |
|---|---|---|
| Refused at open | This {kind} is {size}. EditFiles opens {kinds} up to {cap} {here \| in the browser}. {Next step} | This video is 3.4 GB. EditFiles opens videos up to 2 GB in the browser. Open it in the desktop app. |
| Refused for one operation | {Operation} works on {kinds} up to {cap}{ in the browser}. {Next step} | Split Every Page works on PDFs up to 500 pages in the browser. |
| Opened read-only | This file is {size}, so it opens read-only. Editing works on files up to {cap}. | This file is 1.2 GB, so it opens read-only. Editing works on files up to 64 MB. |
| Not enough storage (web) | There isn't enough browser storage for {name} ({size}, {free} free). {Next step} | There isn't enough browser storage for clip.mov (3.1 GB, 1.4 GB free). Remove files from the desk, or use the desktop app. |
| Soft warning | {Operation} on a {size} file can take a few minutes. | Converting a 6.2 GB file can take a few minutes. |
| Cancelled | Cancelled. {What happened to output} | Cancelled. Nothing was written. / Cancelled. 1,204 of 5,000 files were extracted. |

- {kind} uses everyday words: video, audio file, PDF, text file, spreadsheet, image, archive,
  document.
- Sizes come from `format.ts` (`3.4 GB`). Counts use thousands separators.
- A disabled command keeps its Title Case label. Its tooltip uses the "Refused for one
  operation" sentence.

### 4.2 Behaviour

1. **Check before work.** Never read, copy or decode a file that will then be refused.
2. **Progress shows after 400 ms.** A shorter job shows nothing. Show a percentage only when
   the total is known; otherwise use a count ("Indexing… 2,140,000 lines").
3. **Placement:** a native window uses the existing footer status (`onStatus`). A desk window
   uses its status line. Both use the new `JobStatus.svelte` (label, bar, Cancel).
4. **Cancel only when it really cancels.** Esc triggers Cancel while a job runs. Never show a
   Cancel button that only hides the work.
5. **Soft warning** at 50% of a target, or before any whole-table operation over 256 MB.
   Show it inline in the panel with the action still enabled. Never use a modal.
6. **Other windows stay usable.** A job blocks only its own window's conflicting commands.
7. **Help** gets a "File sizes" topic, generated from `limits.json`, so the numbers can never
   drift.

---

## 5. Phases

Ranked by user impact against effort. Lanes in one phase own disjoint files, so agents work
in parallel on `main` without worktrees. A lane may read any file. It edits only the files
it owns. Shared contracts and registrations are set up in Phase 1, so later lanes never edit
each other's files.

### Phase 1: stop freezing, stop failing in silence, set the rails (high impact, low effort)

**1A Native responsiveness**
- Owns: `src-tauri/src/lib.rs`, `files.rs`, `documents.rs` (inspect only), `images.rs`
  (inspect only), `save_in_place.rs`, new `jobs.rs`, new `limits.rs`.
- Work:
  - Make every command in 1.3 async.
  - Add `jobs.rs` with Channels, plus `cancel_job`.
  - Move the PDF and archive command bodies out of `lib.rs` into their modules.
  - Register every command that later phases need, as stubs in their owning modules that
    return "Not available yet." The stubs are `pdf_apply_op`, `pdf_versions_clear`,
    `print_pdf_file`, `write_file`, `text_open`, `text_lines`, `text_search`, `table_open`,
    `table_rows`, `table_save_patch` and `archive_list_page`.
  - Read per-kind caps from `limits.json`. Remove the global 2 GB cap, so video, audio and
    archives have no app cap (N1).
  - `load_metadata` for PDFs (N3), header-only image inspect (N4).
  - F5: report open errors in a native dialog.
  - Add the debug watchdog.
- Accept:
  - A 4 GB video opens from Finder.
  - An encrypted PDF from Finder shows a message.
  - The watchdog logs no stall over 100 ms while extracting a 3 GB ZIP, compressing a 400 MB
    PDF or opening a 60 MB XLSX, and a second window can be dragged meanwhile.
  - `cargo test` passes.

**1B Shared limits and words**
- Owns: new `src/lib/limits.json`, `src/lib/limits.ts`, new `src/lib/workspaces/jobs.ts`,
  new `src/lib/workspaces/JobStatus.svelte`, `vocabulary.ts`, `format.ts`,
  `HelpDialog.svelte`, `tests/vocabulary.test.mjs`, new `tests/limits.test.mjs`.
- Order: lands `limits.json` and `jobs.ts` first (day one), because other lanes depend on
  them.
- Accept:
  - Every row of 4.1 has a unit test.
  - `retiredPhrasesIn` flags the three old phrasings.
  - Help shows the File sizes topic.

**1C Host split and contracts**
- Owns: `src/lib/FileWorkspace.svelte`, new
  `src/lib/platform/tauri/{text,table,image,archive,document,font}Host.ts`,
  `src/lib/workspaces/contracts.ts`, `src/lib/workspaces/media/contracts.ts`.
- Work:
  - Move the native per-kind host code out of `FileWorkspace.svelte`, with no change in
    behaviour.
  - Add optional contract members:
    - `PdfHost.openSource()` returning `{url}|{blob}`, plus `applyOp`, `printFile` and
      `chooseDestination`.
    - `TextHost.openLarge`, `lines` and `search`.
    - `TableHost.open`, `rows` and `savePatch`.
    - `ArchiveHost.listPage` and `extract(opts: JobOptions)`.
    - `JobOptions` on every long host method.
- Accept: `pnpm check` is clean, the parity and workspace-boundary tests pass, and the app
  behaves the same in a manual smoke test.

**1D Web intake**
- Owns: `src/lib/desk/state.ts`, `storage.ts`, `files.ts`, `Desk.svelte`, new
  `desk/opfs-worker.ts`, `platform/web/textHost.ts`, `platform/web/tableHost.ts` (the
  preview read only), `platform/web/pdfHost.ts` (`saveFiles` only).
- Work:
  - Quota check before copying. `persist()` before big imports.
  - Streamed copy with progress and Cancel. Partial files are removed.
  - Safari writes through a worker with a sync access handle.
  - Text checks the size before reading (N6). The table preview reads `blob.slice(0, 4 MB + 1)`.
  - PDF-F31: add the pages without opening them, open the first, send one toast.
- Accept:
  - A 3 GB drop with 1 GB free is refused before anything is copied.
  - 20 files show "Adding 3 of 20…" and Cancel leaves no records or OPFS files behind.
  - A 1 GB CSV preview opens with less than 100 MB of heap.
  - Splitting a 40-page PDF opens one window.

**1E Fixtures and measurement**
- Owns: new `scripts/large-fixtures.mjs`, new `scripts/perf/*`, new `src/lib/dev/hangMeter.ts`,
  `src/routes/+layout.svelte` (a dev-only import), `package.json` (scripts and devDeps only).
- Accept: see section 6. Every fixture builds into the scratch folder, and the perf script
  prints a report.

#### Phase 1 status (2026-12-07)

All five lanes landed on `main`. What is done and what was verified:

- **1A Native responsiveness — done.**
  - Every command listed in 1.3 is `async` and runs its body in `spawn_blocking`. The PDF and
    archive command bodies moved into `documents.rs` and `archives.rs`.
  - `jobs.rs` adds `JobEvent` over a Tauri `Channel`, a cancel flag, `Job::run` and
    `cancel_job`. `archive_extract` is the first real job: it reports files written, checks
    Cancel between 1 MiB chunks and deletes every file it created when cancelled.
  - `limits.rs` reads `src/lib/limits.json` with `include_str!`. The global 2 GB cap is gone;
    PDF, text, workbook, document and archive caps come from the shared file.
  - `inspect_pdf` uses `Document::load_metadata`; `inspect_image` reads the header only for
    formats the image crate can parse (SVG, HEIC and AVIF still decode because they need it).
  - Opening from Finder, the Dock or the CLI reports a failure in a native dialog (F5).
  - The debug watchdog logs main-thread stalls over 100 ms.
  - Verified: a 4 GB MP4 opens and plays (`4.0 GB` in the media window); an encrypted PDF
    shows "This PDF is password-protected. Unlock it first." in a native dialog; a 20 MB text
    file shows the agreed open message in a native dialog; a 3 GB ZIP extracts with an
    "Extracting…" line and Cancel, and Cancel leaves an empty destination folder; a 60 MB
    XLSX opens without a watchdog stall; a 40-page PDF opens and shows "Page 1 of 40".
  - The watchdog logged no stall during ZIP extraction or the XLSX open. It logged one or two
    101–146 ms stalls during app launch itself; those are before any file work.
  - Stubs registered: `pdf_apply_op`, `pdf_versions_clear`, `print_pdf_file`, `write_file`,
    `text_open`, `text_lines`, `text_search`, `table_open`, `table_rows`,
    `table_save_patch`, `archive_list_page`.
- **1B Shared limits and words — done.** `limits.json` is the single source of truth (TS and
  Rust read it). `limits.ts` builds the six 4.1 message patterns, `jobs.ts` holds
  `JobOptions`/`JobProgress`, `JobStatus.svelte` delays for 400 ms and offers a real Cancel,
  `vocabulary.ts` has `ACTIONS.cancel`, `ACTIONS.goToLine` and the `SIZE` block, the three old
  phrasings are retired, and Help has a "File sizes" topic generated from the JSON.
  `tests/limits.test.mjs` covers every 4.1 row and the retired phrases.
- **1C Host split and contracts — done.** The native per-kind hosts live in
  `platform/tauri/{text,table,image,archive,document,font}Host.ts` and share
  `hostSupport.ts`; `FileWorkspace.svelte` only wires them. Optional contract members for
  range-loaded PDFs, large-text sessions, paged tables, archive pages and `JobOptions` are in
  `contracts.ts`. Native archive extraction uses `runTauriJob`.
- **1D Web intake — done.** Quota is checked before any copy with a 10% margin and a clear
  refusal; `persist()` runs once before an import over 100 MB; copies stream through
  `desk/opfs-worker.ts` (sync access handle where available, otherwise `createWritable`) with
  progress and Cancel, partial files are removed; every Open, drop and Add Files path shares
  one import job. Text checks the stored blob size before reading; CSV/TSV previews read only
  4 MB + 1; workbook previews check the size first; `saveFiles` opens only the first split
  page.
  - Verified in Chromium against the dev server: 20 × 150 MB shows "Adding 3 of 20…";
    Cancel reports "Cancelled. 2 of 20 files were added." and leaves exactly 2 records and 2
    OPFS files. A simulated 3 GB drop with 1 GB free is refused before writing (0 records,
    0 OPFS files). A 1.0 GB CSV opens with a 16.1 MB peak JS heap and visible rows. A 40-page
    PDF split opens one new window and toasts "Saved 40 single-page PDFs, starting with…".
    A 20 MB text file shows "This text file is 20.0 MB. EditFiles opens text files up to
    8.0 MB in the browser. Open it in the desktop app." and reads no bytes first.
- **1E Fixtures and measurement — done.** `scripts/large-fixtures.mjs` builds all 23 fixtures
  plus `desk-3gb/list.json`, deterministically and only outside the repo; `scripts/perf/web.mjs`
  prints the Chromium/WebKit/Firefox table; `scripts/perf/native-footprint.sh` samples
  `footprint`; `src/lib/dev/hangMeter.ts` is dev-only and exposes `window.__efPerf()`.
  A 0.01-scale smoke run built every file and the Chromium perf run reported
  `ready`/`ok` for every Phase 1 journey. Full-size fixtures were not generated (disk).
- **COOP/COEP (decision 5) — headers added and checked.** `static/_headers` and the Worker
  response wrapper set `Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Embedder-Policy: require-corp` and `Cross-Origin-Resource-Policy`; OG images
  opt into `cross-origin`. A production build served with the same headers reported
  `crossOriginIsolated === true`, the service worker active and controlling, all fonts
  loaded, no console errors and no failed requests; the table WASM worker, pdf.js, and the
  media preview all worked. The R2 engine responses could not be reached without deploying;
  the Worker sets CORP on them.

Left over from Phase 1 (all in later phases unless noted):

- Text over 64 MB still shows the over-limit message; the read-only `LargeTextView` is Phase
  3D. The 64 MB edit target and read-only threshold are recorded in `limits.json`; the
  editable preview stays at 8 MB until CodeMirror lands.
- Linked files on Chromium (decision 1) and the Safari/Firefox copy rules are not implemented
  yet; imports still copy into OPFS. Phase 1 only made the copy safe and cancellable.
- The native PDF edit path still uses base64 and the 128 MB export cap (Phase 2D). The native
  PDF viewer still reads the whole file through the old host (Phase 2C).
- `core-pdf` compression cannot stop inside the library, so compress has stage progress but
  no Cancel button yet. Archive extraction, the operation used to prove Cancel, is honest.
- Cancelling a native extraction leaves the empty destination folder behind; every partial
  file is removed.
- `open_document` (the Home window's Open dialog) was not smoke-tested end to end; the
  Finder/Dock/CLI path it shares with `open_paths` was.
- Safari's sync-access-handle path and WebKit/Firefox were not run in Phase 1; Chromium was.
- The fixture generator's full-size outputs (2 GB/10 GB CSV/log, 5 GB Zip64, 4 GB film, etc.)
  were only built at a small scale here.
- `.log` files are still refused by the web app because `fileTypes.ts` does not list them;
  the perf script names that skip.

### Phase 2: big video, PDFs and safe backups (high impact, medium effort)

**2A Native media**
- Owns: `media.rs`, `media_jobs.rs`, `media_preview.rs`, `media_edit.rs`,
  `platform/tauri/mediaHost.ts`.
- Work:
  - Two-pass GIF: `palettegen` writes a PNG, then `paletteuse` runs on a second pass.
  - Duration cap per `limits.json`.
  - Convert runs as a progress job with Cancel.
- Accept:
  - A 2-hour 4 GB video opens in under 2 s and scrubs smoothly.
  - Trim shows progress, and Cancel deletes the temp file.
  - A 60 s GIF keeps ffmpeg RSS under 300 MB. A 10-minute range is refused up front.

**2B Web media**
- Owns: `desk/mediaCore.ts`, `platform/web/mediaHost.ts`, `desk/MediaView.svelte`.
- Work:
  - Mount the input with WORKERFS. Preview with an object URL of the stored file.
  - Probe with ffmpeg on the mounted file, not the 8 s element timeout.
  - Two-pass GIF.
  - Check the output size before export.
- Accept:
  - A 1.5 GB MP4 opens with less than 100 MB of heap.
  - A 10 s trim from it works in Chromium and Safari.
  - A 3 GB file plays (if its codec is supported) and refuses processing with the 4.1
    wording.

**2C PDF viewer**
- Owns: `workspaces/pdf/PdfWorkspace.svelte`, `pdf/pdfjs.ts`, new
  `workspaces/pdf/Thumbnails.svelte`.
- Work:
  - Open through `openSource()` with range loading.
  - Virtualized thumbnails.
  - Copy All Text and Find as jobs with progress and Cancel.
  - Tile rendering past 32,767 px.
  - Print calls `printFile` when the host has it; otherwise it keeps the cap with progress.
  - Destination before work (PDF-M2).
  - Route native edits through `applyOp`.
- Accept:
  - A 5,000-page PDF opens in under 2 s, with heap under 300 MB on both hosts.
  - Thumbnails scroll to page 4,000.
  - Copy All Text on 1,000 pages shows progress and can be cancelled.
  - A 200-inch page renders.

**2D Native PDF operations**
- Owns: `documents.rs`, new `print.rs`, `crates/core-pdf`, `platform/tauri/pdfHost.ts`.
- Work:
  - Implement `pdf_apply_op` with version files, `print_pdf_file` (PDFKit) and `write_file`
    (raw body).
  - Delete the base64 paths.
- Accept:
  - Rotate and Save on an 800 MB PDF work, with nothing over IPC larger than 1 KB (log the
    sizes).
  - Printing a 1,500-page PDF opens the system print panel in under 3 s.

**2E Web storage and backup v2**
- Owns: `desk/storage.ts`, `desk/backup.ts`, `desk/backupCodec.ts`, `desk/commands.ts`
  (backup entries), `platform/web/pdfHost.ts`.
- Work:
  - Store PDF working copies as OPFS blobs (N7).
  - `openSource()` returns `{blob}`.
  - Backup v2 as in 3.9, with progress and Cancel.
- Accept:
  - A 3 GB desk backs up and restores in Chromium, Safari and Firefox with heap under
    200 MB.
  - A v1 backup still restores.
  - Killing the tab during a restore leaves the old desk whole.

#### Phase 2 status (2026-12-07)

All five Phase 2 lanes and decisions 1, 2 and 5 landed on `main`.

- **2A Native media — implemented.** Two-pass GIF (`palettegen` then `paletteuse`), the
  shared `media.gif` duration cap, and a progress job with Cancel for Convert. Trim already
  had progress and Cancel. A padded 4 GB MP4 opened and played (`4.0 GB` in the window) with
  no watchdog stall during the open; the 4 GB fixture was a valid short film padded to 4 GB,
  not a two-hour encode. GIF two-pass arguments and cap refusal are unit-tested; a 60 s GIF
  RSS measurement was not run.
- **2B Web media — implemented.** WORKERFS mounts the stored Blob so the input stays out of
  the WASM heap; previews use the object URL; GIF is two-pass; processing and output caps are
  checked with the 4.1 wording; large audio waveform goes through ffmpeg. The media workspace
  now passes Cancel/progress to GIF export. No 1.5 GB or Safari processing run was possible
  here; the code path is type-checked only.
- **2C PDF viewer — implemented.** Range loading through `openSource` (asset URL or Blob
  `PDFDataRangeTransport`), virtualized thumbnails with no 80-page cap, Copy All Text/Find as
  cancellable jobs, tiled rendering past 32,767 px, destination before work, and native edits
  through `applyOp`. Chromium opened a 5,000-page PDF in about 5 s with a 17 MB peak main-
  thread heap; the Pages rail reached page 4,000. The 200-inch page rendered (a 648×15,248
  canvas at fit width; tiles appear at larger zooms). The 2 s open target was not met in this
  run; Copy All Text on 1,000 pages was not measured.
- **2D Native PDF — implemented.** Version files under `pdf-versions/<doc>/<n>.pdf`, Undo/
  Redo pointers, `pdf_apply_op` by path, `write_file` raw body, `saveCurrent`, and PDFKit
  printing. A 770 MB, 200-page PDF opened, rotated with a progress bar and Cancel, and
  Cancel left no version file. The PDFKit system panel opened on the 3-page fixture with the
  vector preview and All Pages selected. Saving the rotated 770 MB version back over the
  original was not completed in the automated run. The watchdog logged stalls over 150 ms
  while the 770 MB document was loading/rendering in pdf.js; the Rust edit itself runs in
  `spawn_blocking`.
- **2E Web storage and backup — implemented.**
  - Chromium files opened from disk stay linked through `FileSystemFileHandle` and are not
    copied; the handle survives a reload and the file opens again. Verified with a real OPFS
    handle (the same code path, no copy, 0 `editfiles` files). A real `showOpenFilePicker`
    handle was not exercised by the automation.
  - Safari/Firefox files over 1 GB are session-only: verified in WebKit and Firefox with a
    1.15 GB File (no OPFS copy, record removed after reload). The Chromium fallback with no
    handle also uses session-only.
  - PDF working copies are OPFS blobs, not base64 in IndexedDB.
  - Backup v2 is a stored Zip64-capable ZIP with a manifest, `files/<id>` and
    `working/<id>.pdf`. A 652 MB desk (two 326 MB CSVs) exported and restored in Chromium;
    the restored files survived a reload and opened. A v1 JSON backup still restores.
    Restores stage to `restore-…` OPFS keys and swap metadata in one transaction; a failure
    leaves the old desk. WebKit's Playwright build refused all IndexedDB blob writes and
    OPFS directory creation, so the WebKit restore/export check could not run; Firefox's
    Playwright file input did not fire `change`, so its backup check is also unverified
    (Firefox drop import and table rendering do work).
- **Decision 5 / COOP/COEP — done.** Headers are in `static/_headers` and the Worker wrapper.
  A production build served with the headers is cross-origin isolated; the service worker,
  fonts, table/PDF workers and media preview work with no console or network errors. R2 was
  not reached; the Worker sets CORP on those responses.
- **Decision 5 / `.log` — done.** `.log` is accepted as text on the web and gets the agreed
  size message until the read-only log view lands in Phase 3.

Left over after Phase 2:

- Native big-video Export progress/Cancel was not driven through the native save panel in the
  automated run; the Rust job and the media workspace Cancel path are in place.
- The 770 MB PDF save-back was not completed; rotate/version/Cancel and PDFKit print were.
- WebKit storage (OPFS and IndexedDB blobs) is broken in the Playwright WebKit build used
  here, so Safari backup/import journeys remain unverified. Firefox's automated file input
  did not fire `change`; drop import works. Run the perf script in a normal Safari/Firefox
  before relying on those numbers.
- `scripts/perf/web.mjs` reports Firefox CSV/text as "window opened, view not ready" because
  its file chooser path is not delivering files in Firefox; the drop path works.
- The 5,000-page PDF open was ~5 s, not the 2 s target, and Copy All Text timing was not
  measured. The 770 MB PDF load logged watchdog stalls; this is pdf.js render work, not the
  Rust edit job.
- The 4 GB film was padded, not a two-hour encode; GIF RSS and the 1.5 GB web media journey
  were not measured.

### Phase 3 status (2026-12-07)

Phase 3 is implemented. Lanes 3A–3E landed together; the numbers below come from the
fixtures in section 6.1 unless a size says otherwise.

**What landed**

- **3A — index cores.** `crates/core-text/src/index.rs` keeps one offset per 1,024 lines;
  `crates/core-table/src/index.rs` keeps one per 1,024 records and understands quoted
  newlines. Both handle BOM, UTF-8, UTF-16 LE/BE, CRLF and a final line without a newline.
  Indexing 2.5 GB took 0.93 s with 5.8 MB peak RSS; 1.16 GB of CSV took 1.26 s with 5.6 MB.
- **3B — native sessions.** `text_open`/`text_lines`/`text_search`/`text_close` and
  `table_open`/`table_rows`/`table_save_patch`/`table_close` use 4 MB chunks, positioned
  reads, progress and Cancel. `read_text_file` refuses above 64 MB with the agreed
  read-only message. A one-cell table edit rewrote only that cell (diff checked).
- **3C — web workers.** `text-worker.ts` and the table worker build the same sparse indexes
  over a stored `File`, page by `Blob.slice`, search or save in chunks, and stop on Cancel.
  The 1.08 GB CSV indexed in 3.1 s; the 1.86 GB log in 3.3 s. Heap stayed at 8–27 MB.
- **3D — data UI.** CodeMirror 6 replaces the textarea. `LargeTextView` is a fixed-height
  virtual view with Go to Line, streaming search, progress and Cancel. `VirtualSheetGrid`
  windows both axes, caps its scroll canvas at 8,000,000 px and pages 500 rows at a time.
  `TransformPanel` runs whole-table operations through DuckDB with progress and Cancel.
- **3E — DuckDB.** Native uses the bundled `duckdb` crate; web lazy-loads DuckDB-WASM
  (MVP and EH bundles, EH selected when the browser supports it) and writes large results
  to OPFS. Sort, filter and dedupe are the supported whole-table operations.

**Measured acceptance**

| Check | Result |
|---|---|
| 2 GB log, native | 1.9 GB opened read-only; Go to Line reached 19,000,000; search showed progress and Cancel; 209 MB RSS after search. No watchdog stalls logged. |
| 2 GB log, web | 1.86 GB ready in 3.3 s; 8.1 MB JS heap, 226 MB renderer RSS; scroll 72,000 px; Go to Line 18,000,000; search progress and Cancel. |
| 1 GB CSV, native | 1.16 GB indexed in 1.26 s; first rows immediate; DuckDB sort of 1.16 GB finished in 67.3 s and the result file was correctly descending; peak RSS 3.3 GB during the sort. |
| 1 GB CSV, web | 1.08 GB first rows in 128 ms, index in 3.1 s; Go to Row 2,000,000 in 30 ms. DuckDB sort of 326 MB finished in under 10 s. |
| 60 MB XLSX | Web first rows in 3.2 s. Native now streams sheet cells with calamine and shows first rows in about 7.9 s (was about 26 s). |
| 64 MB editable text | 60.4 MB: native keystrokes 1–5 ms; web keystrokes 0.1–4.6 ms with a 104 MB heap. |
| 65 MB read-only text | Both hosts show “This file is 65.0 MB, so it opens read-only. Editing works on files up to 64.0 MB.” and scroll, Go to Line and search work. |
| 5,000-page PDF | Page 1 painted in 867 ms after thumbnails were deferred until page 1 was ready. |

**Limits found**

- Web DuckDB cannot write a result of about 1.09 GB: Chromium's OPFS sync-access handle
  fails with “No space available” even though `navigator.storage.estimate()` reports a
  multi-gigabyte quota. The 978 MB and 1.08 GB CSV sorts fail at that point; 326 MB works.
  The UI shows the engine's error instead of failing silently. A 978 MB file that cannot
  be copied into OPFS now falls back to session-only storage and says so.
- Native DuckDB sorting a 1.16 GB CSV peaks around 3.3 GB RSS. The result is correct, but a
  smaller memory setting or an on-disk database would be safer before Phase 4.
- Native XLSX first rows take about 7.9 s for 60 MB, because calamine loads the shared-string
  table before the cell stream. It no longer parses every cell, but it is not yet “a few
  seconds”.
- Safari/Firefox large-data journeys were not run. WebKit's Playwright build still refuses
  OPFS/IndexedDB writes, and Firefox's automated file input still does not fire `change`
  (drop works). The manual checklist covers these.

**Decisions before Phase 4**

1. Keep the web whole-table cap at 512 MB, or raise it to about 900 MB now that DuckDB
   works below the OPFS write limit? The UI currently lets the engine try and reports its
   error; a cap would turn that into the 4.1 sentence before any work.
2. Stream DuckDB results in chunks (or write to OPFS without a database file) to reach a
   true 1 GB web sort, or accept the browser limit and point 1 GB CSVs at the desktop app?
3. Lower native DuckDB's peak RSS (memory limit, temp directory, or a persistent database)
   before Phase 4 runs larger tables.
4. Ship both DuckDB WASM bundles (73 MB) and keep them out of the service-worker precache,
   or ship EH only where supported?

### Phase 3: large text, logs and CSV (high impact, high effort)

**3A Index cores**
- Owns: `crates/core-text` (new `index.rs`), `crates/core-table` (new `index.rs`,
  `stream.rs`), `scripts/build-text-core.sh`, `scripts/build-table-core.sh`, and the generated
  `desk/text-core/*` and `desk/table-core/*`.
- Work:
  - A line index and a record index over a chunk feeder (`push(chunk)`, `finish()`).
  - Row-by-row transforms that stream.
  - Apply a patch while streaming a rewrite.
  - XLSX cells streamed with calamine.
- Accept:
  - Property tests: the index agrees with a full parse on quoted newlines, CRLF, BOM,
    UTF-16 and a final line with no newline.
  - Indexing 1 GB takes under 5 s natively.

**3B Native data commands**
- Owns: `tables.rs`, new `text_view.rs`, `save_in_place.rs` (table/text streamed saves).
- Work:
  - A session per open file: `text_open` and `table_open` (a job building the index),
    `text_lines`, `table_rows`, `text_search` and `table_save_patch`.
  - Positioned reads.
- Accept:
  - A 2 GB CSV is fully indexed in under 15 s with RSS under 200 MB.
  - A save after one cell edit differs from the source in that cell only (diff check).

**3C Web data workers**
- Owns: `desk/table-worker.ts`, `desk/tableCore.ts`, new `desk/text-worker.ts`,
  `desk/textCoreWasm.ts`, `platform/web/tableHost.ts`, `platform/web/textHost.ts`.
- Work: the same session API over a `File` in a worker.
- Accept:
  - A 1 GB CSV indexes in under 40 s with progress, and heap stays under 200 MB.
  - Cancel stops the worker.

**3D Data UI**
- Owns: `workspaces/table/*`, `workspaces/text/*`, new `workspaces/text/LargeTextView.svelte`,
  `workspaces/TransformPanel.svelte`, `workspaces/FindBar.svelte`.
- Work:
  - The virtual grid.
  - CodeMirror 6 for editable text.
  - `LargeTextView` for read-only text.
  - Go to Line.
  - The Transform panel turns off whole-table operations above the cap, with the 4.1 tooltip.
- Accept:
  - On a 300 MB CSV, the first rows show in under 1 s and row 2,000,000 can be reached
    instantly.
  - A 1 GB log opens in under 1 s, and a search for `ERROR` shows progress.
  - Typing in a 50 MB text file stays under 16 ms per keystroke.

### Phase 4: archives, images, documents, batch, engine delivery (medium impact)

**4A Native archives**
- Owns: `archives.rs`, `crates/core-archive`.
- Work:
  - Paged listing with no cap of 1,000.
  - Extraction as a job into a temp sibling folder, renamed when done.
  - Ratio guard (over 100:1 and over 1 GB), free-space check (`fs4::available_space`), and
    folders counted.
- Accept:
  - A ZIP with 100k files lists and extracts with progress.
  - Cancel and the zip-bomb fixture both leave nothing behind.

**4B Web archives**
- Owns: `platform/web/archiveHost.ts`, `desk/archiveCore.ts`, `desk/archive-worker.ts`,
  `desk/rarCore.ts`, `workspaces/archive/ArchiveWorkspace.svelte`.
- Work:
  - zip.js ranged ZIP reads; streaming TAR/GZ.
  - The folder picker opens first (ARC-04).
  - Streamed writes to the folder.
  - Without a picker, a stored-ZIP download made from blob parts (ARC-05).
  - The virtual list.
- Accept: a 3 GB Zip64 lists in under 2 s and extracts to a folder with heap under 200 MB.

**4C Images**
- Owns: `images.rs`, `crates/core-image`, `platform/web/imageHost.ts`, `desk/image-worker.ts`,
  `desk/imageCore.ts`, `workspaces/image/*`.
- Work:
  - Native: an async, cached preview of 4,096 px or less for display, and
    `fast_image_resize` for edits.
  - Web: check the header before decoding. Display with `createImageBitmap(file, { resizeWidth })`
    on an `OffscreenCanvas` in the worker. Run edits over 16 MP in WASM (N9).
- Accept: a 300 MP PNG opens in under 3 s on native, and a 100 MP resize works on web
  Safari.

**4D Documents and batch**
- Owns: `office.rs`, `crates/core-office`, `platform/web/documentHost.ts`,
  `platform/{web,tauri}/batchHost.ts`, `batch_files.rs`, `batch_data.rs`, `media_batch.rs`.
- Work:
  - Read only the document's text parts, up to 256 MB.
  - Batch checks sizes during the scan and summarises "N skipped: too large". Web batch
    reads one item at a time from the `File`.
- Accept: a batch of 200 files with three over the cap runs and reports exactly those three.

**4E Engine delivery** (DESK-38, WEB-DESK-F33)
- Owns: `worker/index.js`, `scripts/stage-cloudflare.mjs`, `scripts/copy-ffmpeg.mjs`,
  `scripts/copy-typst.mjs`, `static/sw.js`, `scripts/precache-sw.mjs`.
- Work:
  - Versioned engine paths (`/desk-assets/engines/<hash>/…`).
  - The Worker routes by prefix to R2.
  - The SW cache key includes the engine hash.
- Accept: a 30 MB test asset is served, and bumping `@ffmpeg/core` changes the URL.

---

### Phase 4 status (2026-12-08)

**What landed**

- **4A native archives.** Paged listing beyond 1,000 entries, extraction into a temp sibling folder renamed only on success, non-empty destination refusal, free-space check (`fs4`), a ratio guard that only refuses extreme expansion, and Cancel cleanup. Native extraction caps are now 16 GB / 100,000 files.
- **4B web archives.** zip.js ranged ZIP reads, streaming TAR/GZ, paged virtual listing, folder picker first, streamed writes with temp names, no-picker stored-ZIP fallback, and Cancel. ZIP extraction is capped at 4 GB; TAR/GZ uses the 16 GB general cap. 7Z/RAR stay in-memory and 512 MB-capped.
- **4C images.** Header-only inspection, native cached 4,096 px previews and `fast_image_resize` edits, web `createImageBitmap` previews on `OffscreenCanvas`, WASM edits over 16 MP, and read-only limits. Caps: native 300 MP, web 100 MP (100.1 MP engineering headroom).
- **4D documents and batch.** Document text is read from text ZIP parts only, up to 256 MB; media entries are never opened. Batch scans check each file’s cap before the queue cap, report `tooLarge`, read web files one at a time, and expose per-file results, progress and Cancel.
- **4E engines.** Content-hashed `/desk-assets/engines/<hash>/…` paths; the staging step writes `worker/engine-paths.json`; the Worker routes exactly those files to R2 with immutable caching; old URLs 308 to the hashed path; engines are out of the service-worker precache; DuckDB ships EH first with MVP fallback.

**Measured acceptance**

| Check | Result |
|---|---|
| 5 GB Zip64, native | Listed `payload.bin` (5,368,709,120 bytes); full extract produced the 5 GB file; Cancel reported “Cancelled. Nothing was written.” and left no folder. |
| 100k-file ZIP, native | Listed through the virtual list; extracted all 100,000 files (11.9 MB) with progress; no 1,000-entry cap. |
| 3 GB tar.gz, native | 772 entries; extracted 772 files / 12,952,051,633 bytes in 205.7 s (debug build) with 158 MB peak RSS. |
| 5 GB Zip64, web | Listed in 30.8 s including the 5 GB file picker; Extract refused before work with “Extract ZIP works on archives up to 4.0 GB in the browser. Open it in the desktop app.” |
| 3 GB tar.gz, web | Listed 772 entries in 30.4 s; streaming extract/Cancel verified at fixture scale with 36.4 MB peak heap. A full 12.95 GB web extraction was not run because the headless browser has no folder picker/space. |
| Compressible archives | The guard accepts high-ratio log-like archives when space and caps allow; a fake 600 MB high-ratio archive was refused only by the extreme-ratio threshold, while a 200 MB one passed. |
| 300 MP PNG, native | Header inspect 2.8 ms; 4,096 px preview 2.83 s; 60.8 MB peak RSS. |
| 100 MP JPEG, web | Header inspect 0.35 ms; resize to 27 MP in 1.41 s; 43 MB JS heap. |
| 256 MB document | DOCX with 252.8 MiB of text read in ~7 s; media-heavy DOCX with a 40 MB image read in ~0.35 ms, proving media parts are skipped. |
| Batch | 200 files with exactly 3 over the 64 MB spreadsheet cap; the scan/run matrix reports exactly those 3. |
| Engines | `pnpm build` + staging moved 4 files (131.4 MiB); `check-engines` matched the Worker manifest and served a 30.7 MiB asset with immutable caching; a hash bump rotated the URL. No deploy. |
| 770 MB PDF save-back | Rotate created a version; File > Save replaced the 807,500,382-byte original and kept the version for Revert. |
| Native XLSX | Optimized build shows first rows in 6.75 s for 60 MB (was 26 s debug), with a “Reading the workbook…” message from the start. The shared-string table is the remaining cost; 6.75 s is accepted for 1.3. |
| Native 250 MP edit | 300 MP PNG opened, resized to 20,000 × 12,500 (250 MP), and saved as an 18 MB PNG. Peak combined footprint 1,991.5 MB; only the 113 ms launch stall was logged. |
| Native document Cancel | The native document host now uses the job system, shows progress and Cancel, and the core stops a 256 MB read in 0.11 s. No file is written by a document read. |
| 2 GB log ZIP | A 1.9 GB log compressed to 516 MB and extracted to the same 2,000,704,658 bytes in 22.9 s; the bomb guard let it through. Source, ZIP and output were deleted after the check. |

**Phase 3 follow-ups closed**

- Native DuckDB release build on the 1.16 GB fixture: sort 11.3 s, filter 1.58 s (851,011 rows), dedupe 9.3 s (12 rows), peak RSS 3.03 GB. Memory limit is 25% RAM clamped to 512 MB–2 GB, with a per-job temp directory and `preserve_insertion_order=false` only for sort.
- Web whole-table cap measured: 766 MB sort passed (50 s, streaming chunks); 896 MB failed with `Out of Memory Error: Allocation failure`. The cap is 700 MB (734,003,200 bytes), accepted for 1.3, and over-cap files get the 4.1 sentence pointing to the desktop app. A true 1 GB web sort is a later improvement (chunked OPFS/Arrow streaming).

**Changed limits for release notes**

- Archives: web open cap 512 MB → 6 GB; extract bytes native 4 GB → 16 GB, web 1 GB → 16 GB (TAR/GZ/general); new ZIP extract caps native 8 GB / web 4 GB; extract files 50k/10k → 100k/100k.
- Images: edit cap 40 MP → native 300 MP / web 100 MP.
- Documents: open/text cap 64 MB → 256 MB.
- Tables: whole-table transform native 512 MB → 2 GB; web 512 MB → 700 MB.
- Text/PDF/media caps are unchanged.

**What is left**

- Safari, Firefox and the full 3 GB tar.gz web extraction are not release checks for 1.3.
  Exact manual steps and expected results are in `manual-test-kit/CHECKLIST.md`; the status
  here records them as unverified.
- A true 1 GB web DuckDB sort. The next attempt should use chunked OPFS part files or Arrow
  batches; the current 700 MB cap is the safe limit.
- Native XLSX under 4 s; the shared-string table load is the remaining bottleneck.
- R2 upload/deploy and a real `@ffmpeg/core` dependency bump; local staging and the Worker
  harness pass.

---

## 6. Test fixtures and measurement

### 6.1 Generator: `apps/desktop/scripts/large-fixtures.mjs`

- Run it with `node scripts/large-fixtures.mjs [--out DIR] [--only csv,log,…] [--scale 0.1]`.
- The default output is `${TMPDIR}/editfiles-large-fixtures`. The script refuses a path
  inside the repo.
- It writes `manifest.json` (name, size, SHA-256, the parameters used). It skips files whose
  manifest entry already matches.
- Output is deterministic (seeded PRNG), so bugs reproduce.
- Needs Node 20+ and `ffmpeg` on PATH (the script prints `brew install ffmpeg` if it's
  missing). JS dev dependencies: `@zip.js/zip.js` and `exceljs` (streaming writer).

| Fixture | Size | How | Covers |
|---|---|---|---|
| `orders-300mb.csv` / `orders-2gb.csv` | 3M / 20M rows × 12 | Node stream: quoted fields, embedded newlines, commas, UTF-8 multibyte, empty cells | Index, grid, transforms |
| `wide-2000cols.csv` | 50 MB | 2,000 columns | Horizontal windowing |
| `book-500k.xlsx` | about 120 MB | `exceljs` streaming writer, 500k × 20 | calamine streaming |
| `server-1gb.log` / `server-10gb.log` | 12M / 120M lines | Node stream: timestamps, levels, a 2 MB single line, CRLF section | Text index, search, long lines |
| `latin1-20mb.txt`, `utf16-20mb.txt` | 20 MB | Node | Encoding detection |
| `pages-1000.pdf`, `pages-5000.pdf` | about 5 / 25 MB | A small streaming PDF writer in the script (text pages, xref written last) | Page count, thumbnails, Copy All Text, print |
| `scans-800mb.pdf` | 200 pages | ffmpeg makes 200 JPEG frames, embedded as image XObjects | Native edits by path, ranged loading |
| `tall-page.pdf` | 1 page, 14,400 pt tall | The script's PDF writer | Tile rendering |
| `film-2h-1080p.mp4` | about 4 GB | `ffmpeg -f lavfi -i testsrc2=s=1920x1080:r=30 -f lavfi -i sine -t 7200 -c:v libx264 -b:v 4M` | Native over 2 GB, scrub, trim, GIF |
| `clip-1.5gb.mp4` | 1.5 GB | Same, with a shorter `-t` | Web WORKERFS |
| `hevc-4k-10bit.mov` | 20 min | `libx265 -pix_fmt yuv420p10le` | Proxy path |
| `audio-3h.wav` | about 2 GB | `sine` source, PCM | Waveform, extract |
| `many-100k.zip` | 100k small files | zip.js streaming writer | Listing, virtual list, extraction |
| `big-zip64.zip` | one 5 GB stored entry | zip.js, stored, Zip64 | Zip64, ranged reads |
| `logs-3gb.tar.gz` | 3 GB | Node tar stream + gzip | Streaming TAR/GZ |
| `bomb.zip` | 10 MB → 10 GB | zip.js, deflated zeros | Ratio guard |
| `panorama-300mp.png` | 20,000 × 15,000 | `ffmpeg -f lavfi -i testsrc2=s=20000x15000 -frames:v 1` (tiled if lavfi refuses the size) | Header check, preview, canvas limits |
| `photo-100mp.jpg`, `strip-30000x1000.png` | 100 MP / 30 MP | ffmpeg | Web WASM edits, side length |
| `desk-3gb/` | a set of the above | A list for the web perf script to import | Import, quota, backup v2 |

### 6.2 Measuring responsiveness and memory

**Native**
- Debug builds log main-thread stalls over 100 ms (watchdog, 1A).
- The dev-only `hangMeter.ts` records `requestAnimationFrame` gaps over 50 ms in each webview
  and prints them on `window.__efPerf()`.
- `scripts/perf/native-footprint.sh <seconds>` samples `footprint -p` for the EditFiles
  process and its `com.apple.WebKit.WebContent` processes every second. It writes the peak
  `phys_footprint` to CSV.
- Manual check: Instruments "Hangs" and "Allocations" templates on an open, scroll and job
  run for each fixture.
- Pass:
  - No main-thread stall over 100 ms.
  - A second window can still be dragged during every job.
  - Peak footprint stays within section 2.2.

**Web**
- `scripts/perf/web.mjs` uses Playwright with Chromium, WebKit and Firefox. It opens
  `/desk`, imports fixtures with `setInputFiles` (paths), and runs each journey.
- Chromium:
  - A `PerformanceObserver('longtask')` counts and sums long tasks.
  - CDP `Performance.getMetrics` gives `JSHeapUsedSize`, sampled every 250 ms.
  - Renderer RSS comes from `ps`.
- WebKit and Firefox: functional pass, timings and `storage.estimate()` deltas. Measure
  Safari memory by hand with Web Inspector Timelines (Memory, JavaScript & Events).
- Pass:
  - No long task over 200 ms during open or scroll.
  - Heap within section 2.2.
  - Storage grows by 0 for linked files and about 1× the size for copied ones.
- Each lane's acceptance check names the fixtures and the budget it must meet.
  `web.mjs --report` prints a table to paste into the lane's commit message.

---

## 7. Open questions for the founder

Answered on 2026-12-07; the answers are the plan of record.

1. **Linked files on the web.** **Answered and implemented in Phase 2.** On Chromium, files
   opened from disk stay linked (no copy; permission is asked again after a reload). On
   Safari and Firefox, files over about 1 GB open for the current session only instead of
   being copied.
2. **Out-of-core engine for whole-table operations.** **Answered: yes, DuckDB.** It lands in
   Phase 3, lazy-loaded on the web. It is not part of Phase 1 or 2.
3. **Native platforms.** **Answered.** macOS is the only native target for now, so printing
   goes through PDFKit (vector, no cap). Windows keeps the capped rasterized path.
4. **Editing very large text.** **Answered.** Text over 64 MB opens read-only. The read-only
   view is Phase 3D; `limits.json` already records the 64 MB edit cap and read-only threshold.
   Phase 2 added `.log` to the web text types, but the read-only log view is still Phase 3.
5. **Cross-origin isolation on editfiles.app.** **Answered: yes.** Phase 1 adds COOP/COEP and
   checks the site against them. Result: the production build is isolated, the service worker,
   fonts, PDF/table WASM workers and media preview all work with no console or network errors;
   the R2 engine path sets CORP in the Worker but could not be exercised without deploying.

