# EditFiles manual checklist

## Setup

- [ ] App launches from `Launch EditFiles.command`
- [ ] App says Local only / no account / no network prompt
- [ ] Drag one file from Finder onto the app opens it
- [ ] Drag three images onto the app opens one Batch workspace with three files, not three windows
- [ ] Drop a folder onto the app queues its images/media and reports skipped files
- [ ] Right-click → Open With → EditFiles works

## Documents — `documents/`

- [ ] `sample-3-page.pdf` renders, thumbnails, selectable text layer, page navigation (including arrow keys)
- [ ] Find “Payment” with ⌘F: two matches on page 3, highlighted, next/previous works
- [ ] Export PDF / PNG / JPG / TXT produces real files
- [ ] Compress a copy reports real before/after sizes (lopdf stream compression; no image downsampling)
- [ ] Sign panel shows honest read-only boundary (no fake signature)
- [ ] Print opens the system print dialog
- [ ] Combine two PDFs (use `sample-3-page.pdf` twice) produces 6 pages
- [ ] Split every page produces 3 files
- [ ] Extract pages `2,1` produces a 2-page PDF in that order
- [ ] Rotate page 1 or all pages produces a copy
- [ ] `sample.docx` shows real paragraph text
- [ ] `sample.pptx`, `sample.odt`, `sample.odp`, `sample.epub` show real text
- [ ] `sample.rtf` shows paragraphs, `café`, `€`
- [ ] `sample.txt`, `sample.md` open in the text workspace
- [ ] DOC / PPT are not in the kit: these are still engine-blocked

Notes:

## Tables — `tables/`

- [ ] `people.csv` opens as an editable grid
- [ ] Edit a cell, save as CSV, reopen the saved copy
- [ ] `people.tsv` opens with the right columns
- [ ] `projects.xlsx` shows sheet tabs and real cells
- [ ] Save the active sheet as CSV
- [ ] `projects.xls` opens via `calamine` and displays the `People` sheet
- [ ] `projects.ods` opens (or record the failure)

Notes:

## Images — `images/`

- [ ] PNG, JPG, WebP, AVIF, TIFF, BMP, ICO preview
- [ ] SVG previews and rasterizes for tools
- [ ] HEIC previews and transforms on macOS
- [ ] Animated GIF shows a frame
- [ ] Transparent PNG keeps alpha when converted to PNG
- [ ] Resize by pixels and percent
- [ ] Crop, rotate, flip
- [ ] Convert to PNG/JPG/WebP/AVIF
- [ ] Compress with quality and see real bytes
- [ ] Strip metadata (JPEG/PNG/WebP) writes a clean copy and reports removed blocks + real bytes
- [ ] From Home → Batch images, add multiple images (including AVIF) without opening one first
- [ ] Batch resize to a folder; verify actual dimensions, bytes and collision-safe names
- [ ] Batch convert/compress with “Keep original” and an explicit format
- [ ] Cancel a long image batch; cooperative cancel writes no output or `.part`/temp file for the canceled item
- [ ] Save a copy; original unchanged

Notes:

## Audio — `audio/`

Try each format. Record whether it plays, inspects, trims, and converts.

- [ ] `tone-8s.wav`
- [ ] `tone-8s.mp3`
- [ ] `tone-8s.m4a`
- [ ] `tone-8s.aac`
- [ ] `tone-8s.ogg`
- [ ] `tone-8s.opus`
- [ ] `tone-8s.flac`
- [ ] `tone-8s.aiff`
- [ ] `tone-8s.wma`
- [ ] Waveform appears and matches the audible level
- [ ] Trim 2–6 seconds in Accurate mode
- [ ] Trim in Fast copy mode; record any keyframe drift
- [ ] Ogg/Opus/WMA use the proxy preview
- [ ] Progress and Cancel work on a long file
- [ ] Undo/redo the in/out range from the shell
- [ ] Speed 2× and confirm pitch stays natural
- [ ] Compress and compare real before/after bytes
- [ ] Convert to MP3/WAV
- [ ] Inspect duration, codec, channels
- [ ] Save a copy

Expected gaps: fade, volume, normalize, pitch shift, reverse, mono, join,
silence removal, metadata, spectrogram. Record what you miss most.

Notes:

## Video — `video/`

Try each format. Record whether it plays and whether inspect reports the right size.

- [ ] `sample-10s.mp4`
- [ ] `sample.mov`
- [ ] `sample.webm`
- [ ] `sample.m4v`
- [ ] `sample.mkv`
- [ ] `sample.avi`
- [ ] `sample.wmv`
- [ ] `sample.flv`
- [ ] `sample.mpeg`
- [ ] `sample-h265.mp4`
- [ ] `vertical-9x16.mp4`
- [ ] `rotated-90.mp4` (rotation metadata)
- [ ] `noaudio.mp4`
- [ ] Preview, timeline and inspector appear
- [ ] Waveform and filmstrip appear; no fake bars or frames
- [ ] In/out handles, fields and I/O keys update the selection
- [ ] Play, frame step, loop the selection, mute, fullscreen
- [ ] Zoom, scroll, snap and drag the playhead
- [ ] MKV/AVI/WMV/FLV/MPEG/H.265 show the proxy preview badge
- [ ] Trim 2–6 seconds in Accurate mode; actual bytes and duration are shown
- [ ] Fast copy reports when the cut lands on the nearest keyframe
- [ ] Cancel a long proxy, edit or trim; no partial file is left behind
- [ ] Undo/redo the in/out range and applied edits from the shell
- [ ] Crop with the overlay and numeric fields; verify the output dimensions
- [ ] Resize by percent/pixels; verify the output dimensions
- [ ] Rotate 90°/180°/flip; verify the output orientation
- [ ] `rotated-90.mp4` displays upright and does not double-rotate
- [ ] Speed 2× and 0.5×; verify duration, audio sync, waveform and selection
- [ ] Compress with Smaller/Balanced/Best; verify actual bytes
- [ ] Reset to original, then undo the reset
- [ ] Export from a working copy (not the original)
- [ ] From Home → Batch media, add multiple files without opening one first
- [ ] Batch compress/resize/rotate/speed/convert to a folder
- [ ] Batch reports per-file errors for audio in video-only operations
- [ ] Batch collision-safe names; cancel leaves no partial
- [ ] Batch results show actual bytes/duration; failed items can be retried
- [ ] No Batch modal appears inside a single-file media window
- [ ] Extract audio to M4A/MP3/WAV
- [ ] Extract a frame at 2 seconds
- [ ] Convert to MP4 and WebM
- [ ] Make a GIF (fixed 12fps / 640px today)
- [ ] Save an exact copy

Expected gaps: none of the core single-file edits are missing from this block.
Windows behavior is still unverified. Record which codecs fail to play and whether
the proxy fallback is honest.

Notes:

## Archives — `archives/`

- [ ] `sample.zip` lists and extracts
- [ ] `nested.zip` preserves folders and extracts safely
- [ ] `sample.7z` lists and extracts
- [ ] `sample-v4.rar` and `sample-v5.rar` list and extract read-only via bundled `libarchive`
- [ ] `sample.tar`, `sample.tgz`, `sample.gz` list/extract
- [ ] Create ZIP, 7Z, TAR, TAR.GZ from selected files
- [ ] Compress a single file to GZ
- [ ] Original archives unchanged

Expected gaps: RAR creation is unsupported; RAR/RAR5 listing and safe read-only extraction are supported via bundled `libarchive` (`bsdtar`).

Notes:

## Text — `text/`

- [ ] Edit and save an edited copy
- [ ] TXT, JSON, YAML, XML, HTML, CSS, JS, TS, PY, RS, SQL open
- [ ] Large-ish text does not freeze the window
- [ ] Original unchanged

Notes:

## Fonts — `fonts/`

- [ ] Source Sans 3 WOFF2 previews
- [ ] Source Serif 4 WOFF2 previews
- [ ] TTF/OTF are not in the kit; they still need a test font

Notes:

## Generator and PDF tools

- [ ] Start → Create a document opens the Generator
- [ ] Invoice preview renders; edit From and watch the PDF update
- [ ] Receipt, quote, résumé render
- [ ] Save PDF and JSON
- [ ] QR code preview and PNG/SVG save
- [ ] vCard preview and .vcf save

Notes:

## Known limits to expect

- Windows is configured in CI but not yet verified on a Windows host or completed CI run.
- DOC/PPT need LibreOffice; RAR is read-only extraction via bundled `libarchive` (`bsdtar`, no RAR creation).
- HEIC editing is macOS-only (ImageIO) until a Windows codec is bundled.
- PDF forms, annotations, cryptographic signatures and OCR are not implemented.
- PDF compression re-saves streams via lopdf and does not downsample embedded images.
- Office layout editing and Office → PDF are not implemented.
- Media working copies are cached H.264/AAC intermediates; repeated edits can compound
  generation loss and long files use cache space until the window is closed.
- macOS minimum is 14.4 (Apple Silicon). The build is unsigned; Gatekeeper will warn.

## Results log

| File | Workspace | Played / opened? | Tool tested | Result | Notes |
|---|---|---|---|---|---|
|  |  |  |  |  |  |
|  |  |  |  |  |  |
|  |  |  |  |  |  |
|  |  |  |  |  |  |
