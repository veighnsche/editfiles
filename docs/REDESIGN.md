# EditFiles UX redesign

Status: **approved 2026-12-07**, including the four decisions in section 8. Implementation follows the phases in section 7. Section 9 (Transform) is **approved 2026-12-07**, including its four decisions (9.8).

Inputs: [EXPECTATION_AUDIT.md](EXPECTATION_AUDIT.md) (154 expectation gaps, 8 themes), [USER_JOURNEYS_AUDIT.md](USER_JOURNEYS_AUDIT.md) (its data-loss items are fixed in `d985f83`), [SHELL.md](../SHELL.md), [DESIGN_RULES.md](../DESIGN_RULES.md), [PARITY.md](PARITY.md), [ACCESSIBILITY.md](ACCESSIBILITY.md).

## The rule

**The user gets what they expect.** Every label, entry point, default and save action does what an ordinary person expects if they come from Finder, Preview, TextEdit, Word, Excel, Photos, QuickTime or Archive Utility. When EditFiles cannot do the expected thing, the control says what it does do, or it is not shown.

Five principles follow from the rule:

1. **Same words, same result, everywhere.** One vocabulary module feeds the native menus, the shell bar, the desk menus, the palettes, the toasts and Help. A word never means two things, and a thing never has two words.
2. **Save means "keep my edits".** Getting a different file out is Export (native) or Download (web). Tool buttons change the open document and never say "save" or "copy".
3. **Start from the source.** Defaults come from the file in hand: its folder, its format, its kind. Where an entry point can lead to several outcomes, a chooser opens first and remembers the last choice.
4. **Every write ends with a next step.** Native: Open and Show in Finder. Web: Open (or Show in Files) and Download.
5. **Standard actions are where people look for them.** New, Open, Save, Undo, Find, Zoom, Print and Close sit in the usual menus with the usual shortcuts, and are greyed out when they don't apply instead of failing with a toast.

---

## 1. Information architecture

### 1.1 Native macOS app

The Office model from SHELL.md stays: a **Home** window plus one window per document. What changes is what each part offers.

**Home window** (called "Home" everywhere; "Start" is retired)

```
●●●  Home   Help                                                     Search  ⌘K

     [ Open… ]   [ New… ]                     Drop files anywhere in this window

     Recent files                                            Clear recent files
     Budget.csv          ~/Documents/Finance        Spreadsheet   12 KB   Today 09:12
     Contract.pdf        ~/Downloads                PDF           46 KB   Yesterday
     ...

     Tools
     Combine PDFs…    Batch…    Compress files…    Supported file types
```

- **Open…** is the system picker with multi-select. **New…** opens the New chooser (section 3).
- **Recent files** lists real files only, newest first, with the folder shown. Right-click: Open, Show in Finder, Copy path, Remove from Recent files. The two fake sample PDFs and the legacy sample view are removed (NATIVE-SHELL-E30).
- **Tools** is one row of entry points that work on files you pick: Combine PDFs (multi-select picker, then an order list), Batch (chooser: Images or Video & audio), Compress files (Finder-style: pick files or a folder, get `Archive.zip`).
- **Dropping files** decides by what was dropped, the same way on Home, on the Dock and on a document window:
  - one file: open it;
  - several PDFs: ask "Combine into one PDF" or "Open each";
  - several images, or several audio/video files: ask "Batch" or "Open each";
  - anything else: open each (asking first above 10 files).
  Dropping on a document window never replaces that document (NATIVE-SHELL-F2).

**Document windows**

- Title is the file name alone, with `representedFilename` set so ⌘-click on the title shows the path and the title proxy icon can be dragged (NATIVE-SHELL-E7).
- The shell bar keeps its geometry. Changes: the document name becomes a **title menu** (Rename…, Show in Finder, Copy path, Revert to Original), **"Edited"** appears after the name while there are unsaved edits, and the close button gets the standard dot (NATIVE-SHELL-E9). The theme toggle leaves the bar (it moves to Settings). The search button reads **Search** with ⌘K.
- Section tabs: **File · \<kind\> · View · Help**, where \<kind\> is the workspace's user-facing name (PDF, Image, Video & audio, Spreadsheet, Text, Document, Font, Archive, Batch, Templates). Every window has the same File tab; the Generator's no-op tab is gone (NATIVE-SHELL-E11).
- The in-window **File panel** mirrors the File menu (same items, same labels, same enabled states). Workspace rails no longer carry their own save buttons (NATIVE-SHELL-E4).

**Native menu bar.** Built from the focused window's capability record (section 2.6), so items are enabled only when they work.

| Menu | Items |
|---|---|
| EditFiles | About · Settings… ⌘, · Services · Hide/Hide Others/Show All · Quit ⌘Q |
| File | New… ⌘N · Open… ⌘O · Open Recent ▸ (with Clear Menu) · — · Close Window ⌘W · Save ⌘S · Save a Copy… ⇧⌘S · Export… ⇧⌘E · Revert to Original · — · Rename… · Show in Finder · — · Combine PDFs… · Batch… · Compress Files… · — · Print… ⌘P |
| Edit | Undo \<action\> ⌘Z · Redo \<action\> ⇧⌘Z · — · Cut · Copy · Paste · Delete · Select All · — · Find ▸ (Find… ⌘F, Find and Replace… ⌥⌘F, Find Next ⌘G, Find Previous ⇧⌘G) |
| View | Actual Size ⌘0 · Zoom In ⌘+ · Zoom Out ⌘− · Zoom to Fit ⌘9 · — · Go to Page… ⌥⌘G (PDF) · — · Search… ⌘K · Enter Full Screen |
| Tools | The focused workspace's own commands (e.g. PDF: Rotate Left ⌘L, Rotate Right ⌘R, Delete Pages, Insert Pages from File…, Extract Pages…, Split…, Compress…; Image: Adjust Size…, Crop, Rotate, Flip, Compress…). Hidden on Home. |
| Window | Minimize · Zoom · — · Home ⇧⌘H · Bring All to Front · open windows |
| Help | EditFiles Help · Keyboard Shortcuts · Supported File Types |

Settings (⌘,) is a small window with **Appearance: Match system / Light / Dark** (default Match system; NATIVE-SHELL-E22) and the default folder for new files.

### 1.2 Browser desk

The desk metaphor stays. The entry points are cut down to the ones people look for, and each appears in the same places.

**Desktop shortcuts:** Files · New · Batch. Welcome becomes first-run only (and stays reachable from Help). "Download" is renamed **Get the Mac app** and moves to Help and the dock overflow; it is no longer a shortcut (WEB-SHELL-E4).

**Dock:** Show desktop · Files · Search ⌘K (a visible button, WEB-SHELL-E25) · open windows · a status button **Stored in this browser** that opens Help at "Where files live" (WEB-SHELL-E28) · Settings (appearance, wallpaper, backup) · Help.

**Desktop right-click:** New ▸ (Text document, Spreadsheet, PDF document, From a template…) · Open… · Add files to desktop… · — · Clean up · Sort icons by ▸ · — · Tile windows · Cascade windows · Show desktop · — · Wallpaper… · Appearance ▸ · Help (WEB-SHELL-E16).

**Desktop icons:** click selects, double-click or Enter opens, Shift/⌘ extends the selection, Delete removes from the desktop (with Undo), F2 renames. Touch keeps tap-to-open (WEB-SHELL-E18).

**Files window** (title "Files"; WEB-SHELL-E3, E9, E10)

```
Files                                          [ Open… ]  [ New ▾ ]  Add files to desktop…
Search files        Sort: Last opened ▾     All · PDF · Images · Spreadsheets · Text · Media · Other

Budget.csv           Spreadsheet   Edited    12 KB    Today 09:12
Invoice-0007.pdf     PDF           Created   84 KB    Yesterday
...
▸ Examples (2)
```

- Sorted by last opened, with dates. Tags say where a file came from: Imported, Created, Batch output, Example. Edited files say **Edited**.
- Multi-select enables a toolbar: Open · Download · Batch… · Combine PDFs… · Compress… · Delete….
- Every file surface (desktop icon, Files row, window title) uses one shared menu, in one order:
  Open · Download · Download original (only when edited) · Share… (where the browser can share files) · — · Rename… · Duplicate · Add to desktop / Remove from desktop · — · Revert to original (only when edited) · Get info · — · Delete from EditFiles… (confirmed; the only danger-styled item).
- "Remove from desktop" is not styled as danger; its toast says "Removed from the desktop. It's still in Files." with Undo (WEB-SHELL-E8).

**Document windows:** title "Budget.csv — Edited" while the working copy differs from the import. Window menus are built from the same capability record as native:

| Menu | Items |
|---|---|
| File | Save ⌘S · Download · Download original · Export… · Print… ⌘P · — · Rename… · Revert to original · Get info · — · Close window |
| Edit | Undo · Redo · Cut · Copy · Paste · Select all · Find… ⌘F |
| View | Zoom in · Zoom out · Actual size · Fit (only where the workspace supports zoom; otherwise greyed) |
| \<Tools\> | The workspace's own commands, as on native |

One Help control per window, opening Help at that window's kind (WEB-SHELL-E27).

**Keyboard (web):** ⌘/Ctrl+O Open…, ⌘/Ctrl+S Save, ⌘/Ctrl+P Print (PDF), Alt+N New (⌘N where the installed app can claim it), ⌘/Ctrl+K Search, ⌘/Ctrl+F Find, ? Help (outside text fields). Help shows Ctrl or ⌘ according to the platform (WEB-SHELL-E17). Shortcuts go to the focused window only (fixes CROSS-F1).

**Other desk fixes:** the second-tab lock screen gets **Use EditFiles here** (WEB-SHELL-E20); "Reset desk" becomes **Clear desktop…** with a confirmation saying files are kept (E21); backup is **Back up workspace…** and **Restore from backup…** everywhere (E22); the sponsors panel gets one honest caption (E29).

### 1.3 How workspaces are reached

| Route | Native | Web |
|---|---|---|
| Open a file | Open… ⌘O, Open Recent, Recent files on Home, Finder Open With, drop | Open… ⌘O, Files, desktop icon, drop |
| Make a new file | New… ⌘N, Home | New shortcut, Alt+N, desktop right-click, Files "New ▾" |
| Combine PDFs | File / Home Tools, drop several PDFs, PDF "Insert Pages from File…" | Files multi-select, Search, drop several PDFs |
| Batch | File / Home Tools, drop several images or media | Batch shortcut, Files multi-select, Search |
| Compress files | File / Home Tools | Files multi-select |
| Search | ⌘K | ⌘K, dock button |

Search (⌘K) finds commands **and** files (recent files on native, all files on web), so its name is honest (NATIVE-SHELL-E20, WEB-SHELL-E10).

---

## 2. One save and export model

### 2.1 Vocabulary

These are the only words used for getting work out. They are defined once in the vocabulary module.

| Label | Shortcut | Meaning | Native | Web |
|---|---|---|---|---|
| **Save** | ⌘S | Keep my edits in this file. | Writes the edits into the open file, same name, same format. | Edits are already kept in this browser; ⌘S confirms it ("Saved in this browser.") with a Download action. |
| **Save a Copy…** | ⇧⌘S | A new file with my edits, same format; I keep working on this one. | Save panel in the source folder, name `<name> copy.<ext>`. | Not offered: Download does this job. |
| **Export…** | ⇧⌘E | A new file in another format or with different settings (quality, size). Always includes the edits. | Export sheet (format + options + size estimate), then save panel in the source folder. | Same sheet; the result goes to Files and opens, with Download in the toast. |
| **Download** | | Send this file, as I see it now, to the browser's Downloads folder. | — | Downloads the edited version. |
| **Download original** | | The file as it was imported. | — | Shown only when there are edits. |
| **Revert to Original** | | Drop all edits since the file was opened (native) or imported (web). | Restores the last-opened version (kept by the app). Undoable until the window closes. | Discards the working copy. Undoable from the toast. |

Retired labels: "Save an edited copy", "Save a copy" (the duplicate-original kind), "Save an exact copy", "Export a copy…", "Export a trimmed copy…", "Save sheet as CSV", "Export CSV", "Save a resized / cropped / converted copy", "Save the document". "Duplicate original" is not added: Finder's Duplicate and the web's Download original cover it.

**Tool buttons** (Resize, Crop, Rotate, Compress, Trim, Remove audio…) change the open document. They are named with the verb alone, they add an Undo step, and they turn on the Edited state (MEDIA-IMAGE-E1).

### 2.2 Save on native: in place, with a safety net

Save writes the edits back into the file. Before the first in-place save of a session, the app keeps the last-opened version in its own cache, so **Revert to Original** always works and nothing is lost by saving. The kept version is removed 7 days after the window closes. This is how Preview and TextEdit behave (Save, then File > Revert To > Last Opened), and it replaces the current rule that every save must be a new file.

| Workspace | Save in place | When Save is not possible |
|---|---|---|
| Text | Yes. Keeps encoding and line endings. | — |
| Spreadsheet: CSV, TSV | Yes. Keeps delimiter and encoding. | — |
| Spreadsheet: XLSX, XLS, ODS | No writer for these formats. | ⌘S opens **Export…** preset to CSV, with the warning "Only the active sheet is saved; formatting and formulas are not kept." before writing (DOC-EDIT-E3). |
| PDF | Yes, for page edits (rotate, delete, reorder, insert pages). | — |
| Image | Yes, in the same format and at a quality matched to the source. | Formats EditFiles can read but not write (HEIC, PSD, SVG): ⌘S opens Export… with JPEG or PNG preselected. |
| Video & audio | Yes. Trim-only edits are stream-copied (fast, no quality loss); other edits re-encode with the source codec and a bitrate matched to the source. | Containers ffmpeg cannot write back: ⌘S opens Export…. |
| Document, Font, Archive | Read-only. | Save is greyed out. |
| New untitled file | | ⌘S opens the save panel in the default folder (Documents), named "Untitled.txt", "Untitled.csv" or after the template. |

Save is greyed out when there are no edits. The existing guard from `d985f83` stays for **copies**: Save a Copy and Export never write over the open file or another file opened this session.

### 2.3 Edited state

- Native: "Edited" after the name in the shell bar, the dot in the close button, `set_window_unsaved` for the quit guard (already wired). Cleared by Save or Revert.
- Web: "— Edited" in the window title, an **Edited** tag in Files and a small mark on the desktop icon. The constant "Saved" badge is removed (WEB-SHELL-E6).
- Closing an edited window (native) asks **Save** / **Don't Save** / **Cancel**, the standard three-way sheet (NATIVE-SHELL-E8). On web, closing keeps the working copy (it is already stored), so no prompt is needed; unsaved Template drafts are the exception (section 3).

### 2.4 Where outputs go

| Output | Native default | Web default |
|---|---|---|
| Save a Copy, Export | Save panel opened in the source file's folder (NATIVE-SHELL-E5) | Added to Files and opened; toast offers Download |
| PDF split, extract pages, compress | Next to the source, `<name> pages 2-4.pdf`, `<name> compressed.pdf`; split writes a folder `<name> pages/` | Added to Files (split: one entry per page, opened only if 5 or fewer) |
| Combine PDFs | Save panel in the first file's folder, `Combined.pdf` | Added to Files and opened |
| Extract archive | Folder named after the archive, next to it (Archive Utility behaviour) | Each file added to Files; toast offers Show in Files |
| Compress files | `Archive.zip` (or `<item>.zip` for one item) next to the items | Added to Files; toast offers Download |
| Batch | Next to the originals with a visible suffix (`photo small.jpg`); "Choose a folder…" as an option | Added to Files; "Choose a folder…" where the browser allows folder access; "Download all (.zip)" |
| Templates (PDF, PNG) | Save panel in the default folder | "Create PDF" adds it to Files and opens it; toast offers Download |
| Files EditFiles cannot open (.vcf, .json) | Save panel | Downloaded directly; the button says "Download contact card (.vcf)" |

The web rule is simple to state and keep: **if EditFiles can open the output, it goes to Files and the toast offers Download; if it can't, it is downloaded** (WEB-SHELL-E12, DOC-EDIT-E24, BATCH-ARCHIVE-E4).

Collision-safe names everywhere: an existing name gets " 2", " 3" (fixes BATCH-F1, ARCHIVE-GEN-F4 on the naming side).

### 2.5 What comes next

`showToast` takes up to two actions and names what was written and where.

- Native: "Saved Budget copy.csv in Documents." [Open] [Show in Finder]
- Web: "Created Invoice-0007.pdf in Files." [Open] [Download]
- Web download: "Downloaded Budget.csv." (for the original: "Downloaded the original Budget.csv, without your edits.")
- Batch and multi-file outputs: [Show in Finder] / [Show in Files] [Download all].

New native commands: `reveal_in_finder(path)` and `open_with_default_app(path)`.

### 2.6 Capability record

Each workspace publishes one record, and the native menu bar, the File panel, the desk window menus, the context menus, the shortcuts and the enabled states are all built from it (theme T6).

```ts
interface WorkspaceCapabilities {
  save: "in-place" | "export-only" | "none";
  saveCopy: boolean;
  export: { formats: ExportFormat[] } | null;
  print: boolean;
  revert: boolean;
  undo: { label: string } | null;  // "Undo Rotate"
  redo: { label: string } | null;
  find: boolean;
  zoom: boolean;
  edited: boolean;
  tools: ToolCommand[];            // fills the Tools menu and the palette
}
```

---

## 3. Creating new things

### 3.1 The New chooser

⌘N (native), Alt+N (web), the **New…** button on Home, the **New** desktop shortcut, Files "New ▾" and the desktop right-click all open the same chooser.

```
New
  Blank
    Text document         .txt
    Spreadsheet           .csv
    PDF document          a page you type into, saved as PDF
  From a template
    Invoice   Quote   Receipt   Résumé   QR code   Contact card
                                                   [ Cancel ]  [ Create ]
```

- The last choice is focused, so ⌘N then Enter repeats it. The desk's "New ▸" submenus skip the chooser and create directly.
- **Native:** a blank file opens an untitled window ("Untitled.txt — Edited"), not yet on disk, like TextEdit. The first ⌘S asks where to save. Closing asks Save / Don't Save / Cancel.
- **Web:** a blank file is created in Files as "Untitled.txt" (then "Untitled 2.txt") and opens; it is stored like any other file.
- **PDF document** is a new template mode: a title and body text set by Typst on A4 or Letter (from the locale), saved as PDF. It reuses the existing Templates pipeline.
- More than one Templates window can be open, and an entry point can open a specific mode (`open_generator(mode)` on native, `openPage("generator", {mode})` on web) (NATIVE-SHELL-E1, WEB-SHELL-E1).

### 3.2 Templates (the generator, renamed)

- The feature is called **Templates**; its window is titled after what you are making ("New invoice"). "Generator", "Create" and "Create a document" are retired (CREATE-E20).
- Forms open **empty, with placeholders** ("Your business name"). A **Fill with example** button loads the sample data, clearly labelled (CREATE-E3).
- **Drafts are kept**: autosaved per mode (web: workspace storage; native: app data) and restored on the next open. Closing a window with an unsaved draft asks first (CREATE-E5).
- Numbering: one counter per mode with its own prefix (INV-, QUO-, REC-), advanced after each save. Receipt shows "Paid on", "Payment method", "Received from"; Quote shows "Prepared for" and "Valid until" (CREATE-E7–E9).
- Locale defaults: paper size and date format from the system locale; a currency picker with locale formatting (CREATE-E11, E12).
- Actions: native **Save PDF…** (save panel) and **Print…** (the real PDF, all pages; CREATE-E17); web **Create PDF** (adds to Files, opens, Download in the toast). "Save data (JSON)…" becomes **Save form data…** and gains **Open form data…** so it can be read back (CREATE-E6).
- Removing an item or role shows "Removed. Undo" (CREATE-E16). Saving with an empty client or no items shows a gentle hint, not a block (CREATE-E28).

---

## 4. Shared vocabulary

One module, `apps/desktop/src/lib/vocabulary.ts`, imported by the native shell, the desk, the workspaces and Help. A test fails if a retired term appears in UI strings.

**Features and places**

| Term | Means | Replaces |
|---|---|---|
| Home | The native start window | Start, Welcome (native) |
| Desktop | The web desk background and its icons | Desk |
| Files | The web list of stored files | Open files, Open Files, Open a file (as a page title), Recent files (web) |
| New | The chooser for blank files and templates | Create, Create a document |
| Templates | Invoice, quote, receipt, résumé, QR code, contact card, PDF document | Generator, Create, Create a document |
| Batch | Many images or many audio/video files, one setting | Batch process files, Batch images/media (as entry labels) |
| Search | ⌘K, commands and files | Search tools, Commands, palette |
| PDF, Image, Spreadsheet, Text, Document, Font, Archive, Video & audio | Workspace names, shown as tabs and in Help | Page, Canvas, Table, Inspector, Timeline, Media |
| Contact card (.vcf) | | vCard, contact |
| Recent files | Native only; real files, newest first | |

**Actions**

| Term | Rule |
|---|---|
| Open… | System picker. "Open" without an ellipsis opens a specific file. |
| New… | Opens the chooser. |
| Save, Save a Copy…, Export…, Download, Download original, Revert to Original | Section 2.1. |
| Show in Finder / Show in Files | Reveal an output. |
| Add to desktop / Remove from desktop | Web icons only; never styled as danger. |
| Delete from EditFiles… | Web; the only danger-styled file action; confirmed. |
| Combine PDFs…, Compress files…, Extract, Extract to… | |
| Close window | One label (replaces Close file, Close this window, Close current window). |
| Appearance: Match system / Light / Dark | Replaces Switch appearance and its variants. |
| Back up workspace…, Restore from backup… | Replaces Export/Import workspace backup. |

**Copy rules** (theme T7): commands are verbs and places are nouns; an ellipsis means a dialog follows; the danger style means data is really deleted; a control whose only result is a refusal is removed; plain language instead of engine names (no lopdf, Typst, libarchive, H.264/AAC in UI copy; "1080p (Full HD)" instead of "1080p box").

---

## 5. Per-workspace changes

Each block lists defaults, standard actions to add, and controls to remove or relabel. Items marked *later* are deferred (section 6).

### PDF
- **Page edits become live edits of the open document**: Rotate Left / Rotate Right (accumulate, shown at once), Delete Pages, drag to reorder, Insert Pages from File…. All undoable, all saved with ⌘S (DOC-EDIT-E16).
- **Thumbnails**: click, Shift-click and ⌘-click select; Delete removes; drag reorders; right-click: Rotate Left, Rotate Right, Delete, Extract Pages…, Insert Pages from File… (DOC-EDIT-E17).
- **Combine**: from an open PDF, "Insert Pages from File…" adds after the selection. From Home or Files, Combine PDFs… shows an order list you can drag before writing (DOC-EDIT-E18, NATIVE-SHELL-E12).
- **Export…**: PDF, PNG or JPEG (current page, selected pages or all), plain text. Copy all text and page image move from the canvas menu into Export and the Tools menu (DOC-EDIT-E22, E23).
- Compress… and Split… and Extract Pages… are output tools (section 2.4).
- The page indicator is editable; Go to Page… ⌥⌘G (DOC-EDIT-E21, partly).
- The status line shows "12 pages" instead of "Opened · Local file · original untouched" (E27). The busy label names the operation (E26).
- **Removed**: the Sign button and its refusal panel (DOC-EDIT-E19).
- *Later*: continuous scroll, form filling, links, highlights and notes, visual signature.

### Image
- Tools: **Resize, Crop, Rotate, Flip, Compress, Strip metadata**. Each changes the open image and adds an Undo step. "Convert" moves to Export (MEDIA-IMAGE-E1, E9).
- **Compress** is a visible tool with a target (Smaller / Balanced / Best quality, or a size in KB) and a live size estimate; PNG gets palette quantisation (E8, E12).
- **Compare**: hold the Compare button (or `\`) to see the original (E13).
- **Revert to Original** is undoable; the separate "Reset" button is removed (E7).
- **Export…** preselects the last format used; the first time, JPEG for photos and PNG for images with transparency. Sources that other apps rarely read (HEIC, AVIF, TIFF, BMP, PSD) never default to their own format.
- Copy image ⌘C on both surfaces; drag the image out on native (E19). Web: "Set as desktop background".
- Strip metadata keeps orientation and lists what will be removed; shown for every format that can be written (E25).

### Video & audio
- Tools: **Trim** (In/Out), **Crop, Rotate, Resize, Speed, Remove audio, Compress**. Remove audio is a tool next to Crop and Rotate, not a trim option (MEDIA-IMAGE-E11). Rotate applies at once, like Image (E20).
- **Export…** defaults to the source format: song.mp3 stays MP3, a MOV stays MOV. Formats: same as source, MP4, MOV, M4A, MP3, WAV, FLAC, GIF. Quality: Same as source (stream copy when possible) / High / Smaller file, with an estimate. No "-trim" suffix (E2, E3, E4, E10).
- Extract audio, frame and GIF use the In/Out range when one is set. Frame offers PNG or JPEG and names the file with the timestamp (E5, E23).
- Undo/Redo say what they undo ("Undo Crop") (E6). Resolution labels in plain words (E22). Shortcuts (Space, I, O, M, arrows) shown in tooltips and Help, and scoped to the focused window (E27, CROSS-F1).
- Web footer shows the working copy's size (E26).
- Retired: "Save an exact copy", "Export a copy…", "Export a trimmed copy…", the "Format" button (now Export).

### Spreadsheet (Table)
- Keyboard: Enter moves down, Tab moves right, arrows move between cells, Esc cancels, typing replaces the cell (DOC-EDIT-E7).
- Undo/Redo history for cell edits, row and column changes (NATIVE-SHELL-E18).
- **Add row** and **Add column** buttons at the grid edges; insert above/below/left/right in the row and column menus; **First row is a header** toggle (E5).
- Sort A→Z / Z→A from the column header; Find ⌘F (E6).
- Save keeps CSV or TSV as it was; XLSX/XLS/ODS follow section 2.2. Export…: CSV (active sheet), CSV for every sheet (a folder or a .zip). One label instead of "Save a copy" / "Export CSV" / "Save sheet as CSV" (E4).
- The 200 × 30 note reads "Showing the first 200 rows and 30 columns. Saving keeps every row and column." (true since `d985f83`). *Later*: a virtualised grid for scrolling everything (E8), XLSX write-back (E3).

### Text
- Find and Replace ⌘F / ⌥⌘F (DOC-EDIT-E10).
- The right-click menu is the shared edit menu: Undo, Redo, Cut, Copy, Paste, Select All, Find… (E12).
- Code and data files (by extension) open in the monospace face with wrapping off and line numbers on; View has Wrap lines and Line numbers toggles (E11). *Later*: Markdown preview.
- The status bar shows the real encoding and line endings ("UTF-8 · LF"); Save keeps them; Save a Copy… lets you choose (E13).
- Retired: "Save an edited copy", the rail "Save a copy", "Detected locally".

### Document (Word, PowerPoint, OpenDocument, RTF, EPUB)
- Labelled **Read-only preview** in the bar.
- Actions: **Open in \<default app\>** (native, e.g. Pages or Word), Open With ▸, Show in Finder, Copy all text, Export… as plain text; web: Download (NATIVE-SHELL-E17, DOC-EDIT-E28, E31).
- Unsupported formats get the same actions instead of only "Save a copy".
- Removed: "Save a copy".

### Font
- Native: **Install Font** (copies to `~/Library/Fonts` after a confirmation, or opens Font Book), name, family, style, version and glyph count, a glyph grid, sample text and size (DOC-EDIT-E29).
- Web: Download. *Later*: Export as WOFF2 or @font-face CSS (E30).
- Removed: the duplicate "Save a copy" buttons.

### Archive
- Rows select; double-click opens an entry in EditFiles (extracted to a temporary place) or, on native, with its default app (BATCH-ARCHIVE-E17).
- **Extract** extracts the selection, or everything when nothing is selected; **Extract to…** asks. Native default is a folder named after the archive, next to it, then Show in Finder. Web adds the files to Files (E18, E20, NATIVE-SHELL-E16).
- A single-file .gz, or an archive with one entry, opens that file directly (E24).
- **Compress files** moves out of the archive window to Home, the File menu and Files multi-select; names are `Archive.zip` or `<item>.zip` (E22, NATIVE-SHELL-E15).
- Extract and Extract to… also appear in the window menus; Print is greyed out (E25). Status messages name the file and place (E27).
- *Later*: password prompt for encrypted archives (E23), folder tree and sorting (E26).

### Batch
- Entry label **Batch…**; the chooser says what it takes: **Images** or **Video & audio**. The drop card no longer mentions PDF, Word or ZIP. Several PDFs dropped go to Combine (BATCH-ARCHIVE-E1).
- **Output defaults** so Start works at once: native "Next to the originals", web "Add to Files"; "Choose a folder…" as the alternative; the last choice is remembered. The suffix is visible with an example ("photo.jpg → photo small.jpg") and the same on both surfaces (E2, E15).
- An all-audio queue defaults to an audio format (E9). Image batches gain Rotate, Flip and Strip metadata (E10). The quality control for Compress is visible, and lossless formats are not offered as "compress" targets that can grow (E8).
- The start button names the job: "Resize 24 images" (E16).
- Results: each row has Open and Show in Finder (web: Show in Files, Download); a summary shows before → after and total saved, and flags files that grew; Show all in Finder / Download all (.zip) (E3, E7).
- After a run: **Done** (closes; web keeps the outputs in Files), **New batch** (clears the queue), **Change settings and run again** (warns that it writes new copies) (E5, E6).
- Web: **Add from Files…** queues stored files (WEB-SHELL-E11).
- *Later*: combine into one PDF or output as one .zip (E11), thumbnails in the queue (E14).

### Templates
Section 3.2.

---

## 6. Coverage against the audit themes

| Theme | How the design answers it | Sections |
|---|---|---|
| T1 Entry points land on a fixed default | The New chooser; mode-aware entry points; defaults from the source format and folder; Batch and Extract defaults; Combine takes several files | 1.1, 2.4, 3.1, 5 |
| T2 No way to start from nothing | Blank text, spreadsheet and PDF document via ⌘N / Alt+N everywhere | 3.1 |
| T3 "Save" rarely means save | One model: Save in place (native) or kept in the browser (web), Save a Copy, Export, Download; real edited state; three-way close prompt | 2.1–2.3 |
| T4 Outputs land somewhere unexpected | Save panels in the source folder; the web "Files or Download" rule; named destinations in toasts | 2.4 |
| T5 Finishing leads nowhere | Toast actions, reveal and open commands, actionable Batch results, archive and document next steps | 2.5, 5 |
| T6 Standard actions missing | Capability record → menus, enabled states, shortcuts; Undo for tables and templates; Find for text and tables; selection in icons, thumbnails and archive rows | 1.1, 1.2, 2.6, 5 |
| T7 Labels promise something else | Vocabulary rules, retired terms, removal of refusal-only controls | 4 |
| T8 Features hidden, several names | One vocabulary module; Files, New, Batch, Combine, Compress in every place Files appears | 1.3, 4 |

### High-impact gaps

| Gap | Covered by | Status |
|---|---|---|
| WEB-SHELL-E1, NATIVE-SHELL-E1, CREATE-E1 Create opens an invoice | New chooser | Covered |
| WEB-SHELL-E2, NATIVE-SHELL-E2, CREATE-E2, DOC-EDIT-E32 No New | ⌘N, File menu, desk menus | Covered |
| WEB-SHELL-E3 "Open files" opens a window | Files / Open… split | Covered |
| WEB-SHELL-E5 Window File menu is thin | Capability-driven File menu | Covered |
| WEB-SHELL-E6, DOC-EDIT-E14, MEDIA-IMAGE-E14 Constant "Saved" badge | Edited state, Download, Revert | Covered |
| NATIVE-SHELL-E3, DOC-EDIT-E1, MEDIA-IMAGE-E16 Save always opens a panel | In-place Save | Covered (decision 1) |
| NATIVE-SHELL-E4, DOC-EDIT-E2 Two "Save a copy" buttons | Rails lose save buttons; one File panel | Covered |
| CREATE-E3 Sample data pre-filled | Empty form, Fill with example | Covered |
| CREATE-E5 Draft lost on close | Draft autosave and close guard | Covered |
| CREATE-E4, WEB-SHELL-E12 Web Save PDF goes nowhere visible | Create PDF + Download | Covered |
| DOC-EDIT-E3 XLSX saved as one-sheet CSV | Honest Export with warning, all-sheets CSV | Partly; XLSX write-back deferred |
| DOC-EDIT-E10 No Find in text | Find and Replace | Covered |
| DOC-EDIT-E16 PDF rotate writes new files | Live page edits | Covered |
| DOC-EDIT-E17 Thumbnails are navigation only | Selection, delete, reorder, menu | Covered |
| DOC-EDIT-E18 Combine leaves out the open PDF | Insert Pages from File…, ordered Combine | Covered |
| DOC-EDIT-E19 Sign only refuses | Button removed | Covered (removal); visual signature deferred |
| DOC-EDIT-E20 No forms, links, markup | | Deferred (L) |
| DOC-EDIT-E24 Web PDF results don't download | Files + Download rule; split opens at most 5 windows | Covered |
| DOC-EDIT-E29 Font workspace is thin | Install, metadata, glyphs | Covered |
| MEDIA-IMAGE-E1 Image "Save a … copy" writes nothing | Verb-only tools, Save | Covered |
| MEDIA-IMAGE-E2 "Save an exact copy" means two things | Save / Save a Copy / Export / Revert | Covered |
| MEDIA-IMAGE-E3 Every export is a re-encode | Same-as-source and stream copy | Covered |
| MEDIA-IMAGE-E4 MP3 becomes M4A | Export defaults to source format | Covered |
| MEDIA-IMAGE-E5 Extract ignores In/Out | Range-aware extract | Covered |
| BATCH-ARCHIVE-E1 Batch promises PDF/Word/ZIP | Honest labels, PDFs to Combine | Covered |
| BATCH-ARCHIVE-E2 No default output | Next to originals / Add to Files | Covered |
| BATCH-ARCHIVE-E3 Results are plain text | Actionable rows and summary | Covered |
| BATCH-ARCHIVE-E17 Archive rows can't be opened | Select and open entries | Covered |
| BATCH-ARCHIVE-E18 Extract is all or nothing | Extract selection | Covered |

### Explicitly deferred

| Item | Why |
|---|---|
| PDF form filling, links, highlights and notes (DOC-EDIT-E20) | Needs an annotation layer and a writer; L. |
| Visual PDF signature (DOC-EDIT-E19) | Same; the refusal control is removed now. |
| Continuous PDF scrolling (DOC-EDIT-E21) | Renderer rework; L. Editable page number ships now. |
| XLSX/ODS write-back (DOC-EDIT-E3) | No writer in `core-table`; L. Honest CSV export ships now. |
| Virtualised table grid beyond 200 × 30 (DOC-EDIT-E8) | L. Saving already keeps every row. |
| Encrypted archive passwords (BATCH-ARCHIVE-E23) | Engine work on both surfaces; L. |
| Native Share menu (NATIVE-SHELL-E28) | NSSharingService bridge; L. Web Share ships where supported. |
| Batch to one PDF or one .zip (BATCH-ARCHIVE-E11) | New pipeline; L. |
| Archive folder tree, résumé Education/Skills, QR presets, logo and bank details in templates, photo wallpapers, web drag-out | Medium or low impact, M effort; after the redesign lands. |

---

## 7. Implementation plan

Each phase ends with `pnpm check` and `pnpm test` in `apps/desktop`, `cargo test` in `apps/desktop/src-tauri`, a check of the web desk in the browser preview (`desk-vite`), and one commit on `main`.

| Phase | Scope | Main files |
|---|---|---|
| **A. Foundations** | `vocabulary.ts` and a test that bans retired terms; `WorkspaceCapabilities` on every workspace; `showToast` actions on both surfaces; native `reveal_in_finder` and `open_with_default_app`; save panels open in the source folder; edited-state plumbing (native title, close dot; web title and tags). | `lib/vocabulary.ts`, `lib/workspaces/contracts.ts`, `lib/desk/ui.ts`, `FileWorkspace.svelte`, `src-tauri/src/lib.rs`, `files.rs` |
| **B. Save model** | Native in-place Save with the kept last-opened version and Revert to Original; Save a Copy; the Export sheet; web Save confirmation, Download, Download original, Revert; three-way close prompt; rails lose their save buttons; image and media tools renamed to verbs. | `FileWorkspace.svelte`, `closeGuard.ts`, platform hosts, `DeskWindow.svelte`, image/media/text/table workspaces, `files.rs` |
| **C. New and Templates** | New chooser on both surfaces; untitled text and spreadsheet documents (native) and Untitled files (web); PDF document template; empty forms with Fill with example; draft autosave and guard; several Templates windows and mode routing; numbering, wording and locale defaults; Open form data. | `GeneratorWorkspace.svelte`, generator hosts, `generator.typ`, `+page.svelte`, `Desk.svelte`, `state.ts`, `lib.rs` |
| **D. Navigation** | Native menu bar rebuilt from the table in 1.1 with enabled states, Open Recent and Settings; Home redesign (Open, New, real recents with menus, Tools row, drop rules); web shortcuts, dock, desktop menu, Files window (search, sort, filter, multi-select, shared file menu, rename, delete), icon selection, keyboard shortcuts, Search across files, lock-screen takeover, Help and Supported file types rewritten. | `lib.rs`, `+page.svelte`, `ShellBar.svelte`, `Desk.svelte`, `PageView.svelte`, `CommandPalette.svelte`, `menus.ts`, `HelpDialog.svelte`, `FormatsDialog.svelte` |
| **E. Workspace actions** | PDF live page edits, thumbnails, ordered Combine, Export formats, Sign removed; table keyboard, undo, add row/column, header toggle, sort, find; text find/replace, menus, monospace, encoding; image compress, compare, undoable revert; media export defaults, range-aware extracts, Remove audio tool; archive entry open, extract selection and default folder, Compress files; batch defaults, results actions, labels, Add from Files; document and font actions. | `lib/workspaces/*`, `src-tauri/src/*`, the WASM core wrappers where an operation is new |
| **F. Copy pass and docs** | Sweep remaining low items; update README, SHELL.md, PARITY.md, ACCESSIBILITY.md and Help to the new vocabulary; axe run on the changed surfaces in light and dark, 390 px check. | docs, `HelpDialog.svelte`, desk Help |

Phase E is the largest. If it runs long, it is split per workspace (PDF, then spreadsheet and text, then image and media, then archive and batch), each its own commit.

---

## 8. Decisions to confirm

1. **Native Save writes into the open file** (with the last-opened version kept for 7 days so Revert to Original always works). This replaces the current "every save is a new file" rule. The alternative is to keep copies only and label ⌘S "Save a Copy…"; that is safer for originals but is not what Preview, TextEdit or Excel users expect.
2. **Web ⌘S confirms that edits are kept in the browser** and offers Download, rather than downloading a file on every press.
3. **"PDF document" in New is a page you type into, saved as PDF**, rather than an empty one-page PDF that nothing can edit.
4. **Names**: "New" for the chooser, "Templates" for the generator, "Spreadsheet" and "Video & audio" as workspace names, "Home" for the native start window.

---

## 9. Transform: text and spreadsheet files

Status: **approved 2026-12-07**, including the four decisions in 9.8. Implementation follows the parts in 9.7.

Text and spreadsheet files get a **Transform** menu: the everyday clean-ups and conversions people now do in a spreadsheet app, a code editor or a website that asks them to upload the file. It follows the rule at the top: each item says what it does, it works the same on both surfaces, and nothing leaves the computer.

### 9.1 Where it lives

| | Native | Web |
|---|---|---|
| Menu | A **Transform** section tab in the shell bar (File / Spreadsheet / **Transform** / View / Help), and a **Transform** menu in the macOS menu bar between Edit and View | **Transform** in the window's menu bar (between Edit and View) |
| Search ⌘K | Every transform, by name ("Remove duplicate rows") | Same |
| Right-click | Column header: Sort, Filter, Split, Rename, Change case, Column stats. Selected text: Change case, Sort lines, Encode/Decode | Same |

- The menu comes from the capability record (2.6), which gains a `transforms: TransformCommand[]` list next to `tools`. The native menu bar, the shell tab, the desk window menu and Search are built from it, with one id and one label per item in `vocabulary.ts` (mirrored in `menu.rs`).
- It is shown only for the Spreadsheet and Text workspaces. A JSON, YAML, XML, Markdown or NDJSON file opens in Text and gets the matching Structured and Markdown items. A CSV or TSV opens in Spreadsheet; "Open as Text" in the title menu switches to the Text workspace for the raw view.
- Items that need settings open a **Transform panel** on the right (like the media inspector). It shows the settings, a before → after preview of the first 20 rows or lines, and one button named after the job ("Remove 14 duplicate rows"). Items without settings run at once.

### 9.2 What a transform does to the file

There are two kinds of item, and the menu groups them so the difference is visible:

1. **Edits** change the open document, the way the image and media tools do. Each one is one Undo step ("Undo Remove Duplicate Rows"), sets "Edited", and is kept with **Save** (2.2, 2.3). Save keeps the file's format, encoding and line endings unless a transform changed them on purpose (Convert to UTF-8, LF ↔ CRLF).
2. **Convert to…** produces a different kind of file (CSV → JSON, Markdown → PDF). Per principle 2 this is not Save. On native it opens the Export sheet with that format chosen. On the web it adds the new file to Files. Both end with the usual next step (2.5): Open / Show in Finder, or Open / Download. The open document is not changed.

Transforms always run on **the whole file**, never just the 200 × 30 grid preview. The crates gain a full read (`read_table_full`, no row or column cap) used only by transforms and Save. The grid then shows the first 200 rows of the result, with the existing note. On native the result is a working copy in the app cache (like the image work cache). On the web it stays in memory with the document. Undo goes back one version, and Revert to Original drops them all.

Large files: transforms on more than 50 MB (web) or 500 MB (native) show progress and Cancel. The web runs them in a worker.

### 9.3 Spreadsheets (CSV, TSV, XLSX, XLS, ODS)

**Convert to…** (an export, 9.2): XLSX, CSV, TSV, CSV with semicolons (for Excel in locales that use a comma for decimals), JSON (array of objects keyed by the header row, or array of arrays when "First row is a header" is off), Markdown table, HTML table, SQL `INSERT` statements (table name and a `CREATE TABLE` line optional, values quoted and escaped), and **PDF** (the table typeset with Typst: header row repeated on each page, landscape when wide).

**Clean up** (edits):
- Trim spaces: leading/trailing, and optionally collapse inner runs.
- Remove duplicate rows: compare all columns or chosen ones; keep the first.
- Remove empty rows. Remove empty columns.
- Even out rows: pad short rows and report long ones, so every row has the header's width.
- Change case in a column: UPPER, lower, Title.

**Reshape** (edits):
- Sort by several columns, each A→Z or Z→A, numbers and dates sorted as numbers and dates.
- Filter rows: keep or remove the rows where a column contains, equals, starts with, or is empty. This is a real edit, not a hidden view, so the panel says how many rows go.
- Split a column on a delimiter into new columns. Join columns with a separator.
- Transpose.
- Reorder columns by dragging the header; rename by double-clicking it.

**Combine** (each writes a new file, 9.2):
- **Append files…**: pick CSV/TSV/XLSX files with the same columns. Columns are matched by header name; mismatches are listed before anything runs.
- **Merge with file…** on a key column: inner, left or full; when names clash, the other file's columns get its name as a prefix.
- **Split file…** by the values in a column (one file per value) or every N rows. The output is a folder next to the original on native, or several files in Files on the web, with Show all / Download all (.zip).

**Inspect** (read-only, a panel): for each column the count, empty, unique, min, max, sum, average and the detected type (number, date, text, mixed). Detection follows the file's own conventions: decimal comma when the delimiter is a semicolon, ISO and the common day/month orders. Clicking a column's "empty" count filters to those rows.

**Workbooks**:
- **Export All Sheets** (CSV per sheet) is already there.
- **Save as XLSX** writes with `rust_xlsxwriter`. It keeps values, sheet names, the header row and column widths, but drops formulas, formatting, charts and macros. So for a file opened as XLSX/XLS/ODS, Save writes XLSX only after a one-time warning that says exactly that ("Saving keeps the values and sheets. Formulas, formatting and charts are not kept."). The original stays recoverable through Revert to Original (2.2). CSV and TSV are untouched by this rule.

### 9.4 Text

**Lines** (edits; they apply to the selection when there is one, otherwise the whole file):
- Sort A→Z / Z→A, with numbers in number order and an optional case-insensitive sort.
- Remove duplicate lines. Reverse. Shuffle. Number the lines (format chosen in the panel).
- Remove trailing spaces. Remove empty lines.

**Case and characters** (edits):
- UPPER, lower, Title Case, slug (`my-file-name`).
- Tabs to spaces and spaces to tabs (width 2, 4 or 8).
- Remove invisible characters: zero-width, non-breaking space → space, the soft hyphen, the BOM. The panel shows how many of each it found.

**Encoding and line endings** (edits that change how Save writes the file): Convert to UTF-8 (from the detected encoding, shown in the status bar), LF ↔ CRLF. The status bar updates at once.

**Structured** (JSON, YAML, XML, NDJSON):
- Pretty-print and Minify (edits). JSON keeps key order.
- **Validate**: the result shows in the panel with the line and column of the first error, and the editor jumps there.
- **Convert to…** (an export): JSON → CSV (flattening nested keys as `a.b`, arrays joined, with a preview of the columns), CSV → JSON, YAML → JSON, JSON → YAML, NDJSON → CSV.

**Markdown**:
- A **Preview** toggle in View (side by side or preview only).
- **Convert to…** HTML (a standalone page) or PDF (typeset with Typst).

**Other**:
- Base64 encode/decode and URL encode/decode (edits, on the selection or the file).
- Regex find and replace: the Find bar gets a `.*` toggle with capture groups (`$1`), and the same regex engine runs on both surfaces.
- Word, character and line count: always in the status bar ("1,204 words · 7,310 characters"), with the selection's count when there is one.

### 9.5 Batch

Batch gets a third kind, **Text & spreadsheets**, next to Images and Video & audio. It applies one transform to many files: Convert to UTF-8, LF ↔ CRLF, Trim spaces, Remove empty lines, Pretty-print JSON, CSV ↔ TSV, CSV → JSON, CSV → XLSX. Output follows the existing Batch rules (next to the originals or into Files, named with a suffix such as `notes-utf8.txt`, with results showing before → after). Encoding and line-ending conversions in Batch never overwrite originals.

### 9.6 Engine: shared crates, same result on both surfaces

All logic lives in `crates/core-table` and `crates/core-text`. The native commands and the WASM wrappers are thin and take the same JSON spec, so one test suite covers both surfaces. Grid and editor code only call `transform(spec)` and render the result.

```rust
// core-table (T1 built these; a transform runs on one whole sheet)
pub fn read_table_full(bytes: &[u8], ext: &str) -> Result<TableData, String>;
pub fn transform_rows(rows: Rows, op: &TableOp) -> Result<(Rows, Summary), String>;
pub fn transform_sheet(bytes: &[u8], ext: &str, sheet: usize, base: Option<Rows>, edited: &[Vec<String>], op: &TableOp)
    -> Result<(SheetTransform, Option<Rows>), String>; // preview + full rows when the preview leaves some out
pub fn current_rows(bytes: &[u8], ext: &str, sheet: usize, base: Option<Rows>, edited: &[Vec<String>]) -> Result<Rows, String>;
pub fn write_table(table: &TableData, format: TableFormat, opts: &WriteOptions) -> Result<Vec<u8>, String>;
pub fn column_stats(sheet: &SheetData, header: bool) -> Vec<ColumnStats>;
// core-text (the editor passes the selected whole lines, or the whole text)
pub fn transform_text(text: &str, op: &TextOp) -> Result<(String, Summary), String>;
pub fn convert_structured(text: &str, from: DataFormat, to: DataFormat) -> Result<String, String>;
pub fn encode_text(text: &str, encoding: &str, line_ending: LineEnding) -> Result<Vec<u8>, String>;
```

`Summary` carries what the panel and toast report ("Removed 14 duplicate rows").

| Need | Crate | Why |
|---|---|---|
| XLSX write | `rust_xlsxwriter` | Pure Rust, builds for WASM |
| JSON | `serde_json` with `preserve_order` | Already in core-table; key order kept |
| YAML | `serde_yaml_ng` | Maintained fork of the deprecated `serde_yaml` |
| XML pretty-print and validate | `quick-xml` | Streaming, pure Rust |
| Regex | `regex` | One engine for both surfaces, so Find behaves the same |
| Base64, URL encoding | `base64`, `percent-encoding` | Small and standard |
| Slugs | `deunicode` | "Café Ünïcode" → `cafe-unicode` |
| Markdown → HTML | `pulldown-cmark` | CommonMark, also feeds the Typst PDF path |
| PDF | Typst (sidecar on native, `typst.ts` on web) | Already bundled; a `table.typ` and `markdown.typ` template |

Shuffle takes a seed from the caller, so the crates stay deterministic and tests can pin it. Each new dependency is checked by `cargo-deny` and listed in `THIRD_PARTY_NOTICES.md`. The WASM sizes of core-table and core-text are measured before and after; the target is under +1.5 MB each.

### 9.7 Implementation plan

Each part ends like section 7 (checks, tests, desk check) with one commit on `main`.

| Part | Scope |
|---|---|
| **T1. Foundations** | `transforms` in the capability record; Transform tab, macOS menu, desk window menu, Search; the Transform panel with preview; full-data working copies with Undo/Revert on both surfaces; `read_table_full`; spec types and the WASM/native wrappers. |
| **T2. Spreadsheet edits** | Clean up and Reshape, including header drag and rename and the column right-click menu. |
| **T3. Spreadsheet convert and inspect** | Convert to… (all formats including XLSX and PDF), Save as XLSX with its warning, Inspect panel. |
| **T4. Combine** | Append, Merge, Split, with their pickers and multi-file outputs. |
| **T5. Text edits** | Lines, Case and characters, Encoding and line endings, Base64/URL, regex Find, the count in the status bar. |
| **T6. Structured and Markdown** | Pretty-print, minify, validate, the conversions, Markdown preview and HTML/PDF. |
| **T7. Batch** | Text & spreadsheets kind with the batch transforms. |
| **T8. Docs and pass** | Help, README, PARITY.md, the vocabulary test, axe in light and dark. |

### 9.8 Decisions to confirm

1. **Conversions are exports, not edits.** "Convert to JSON" writes a new file and leaves the CSV open as it was, instead of turning the open window into a JSON document. Edits (clean up, reshape, lines, case) change the open file and are kept with Save.
2. **Saving an opened XLSX/XLS/ODS writes values-only XLSX** after a one-time warning, rather than offering only Export for workbooks. The alternative is to keep workbooks export-only and leave Save for CSV/TSV.
3. **Filter is an edit that removes rows**, not a temporary view. A view-only filter can come later as part of the virtualised grid.
4. **Transform is its own menu**, separate from Tools (which stays for page, image and archive actions) and from Edit.
