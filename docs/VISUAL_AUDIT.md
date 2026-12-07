# EditFiles — visual audit

Date: 2026-12-07

**Method.** We took 204 screenshots of the browser desk and the native home shell. Viewports were 1440x900 (light and dark), 820x1000 and 390x844. Covered: desktop icons, many open windows, every workspace with sample files, context and Transform menus, overlays (Help, Settings, Wallpaper, New, palette), the Files, Welcome, Download, Templates and Batch pages, and the `/download` route. Each finding was checked against the code. Fixes that needed no design decision were applied right away. The affected screens were then captured again, and each fix got a verdict from the new screenshots, or from the code where no screenshot showed that state.

We did not capture native document windows. They use the same workspace components as the desk, so the workspace findings apply to them too.

Code paths below are relative to the repo root. The UI lives in `apps/desktop/src`.

---

## 1. Summary

| Area | Issues | Fixed | Partly | Needs design | Open |
|---|---:|---:|---:|---:|---:|
| SHELL (desk chrome, dock, dialogs, pages) | 43 | 21 | 1 | 18 | 3 |
| NATIVE (native home shell, download route) | 30 | 22 | 1 | 7 | 0 |
| DATA (text, spreadsheet, Transform) | 42 | 27 | 2 | 12 | 1 |
| DOCS (PDF, document, font) | 38 | 21 | 2 | 14 | 1 |
| MEDIA (image, video, audio) | 41 | 22 | 0 | 18 | 1 |
| TOOLS (archive, Templates, Batch) | 35 | 20 | 2 | 13 | 0 |
| SYSTEM (cross-cutting tokens and patterns) | 35 | 17 | 7 | 10 | 1 |
| **Total** | **264** | **150** | **15** | **92** | **7** |

How to read the columns:
- **Fixed**: an immediate fix, applied and verified.
- **Partly**: applied, but verification found something left over.
- **Needs design**: needs a decision first. These are listed in section 2.
- **Open**: an immediate fix that was skipped or verified as not fixed.

Several issues appear in more than one area (for example the title-bar baseline: SHELL-V1, DATA-V27, DOCS-V37 and SYSTEM-V1). Each area counts them separately.

---

## 2. Needs design

The 92 needs-design issues are grouped by theme below, with duplicates merged. Each group gives the design question, the options, the screenshots and the code to change. "Settled by" means an applied fix already took the recommended option, so only a confirmation is needed.

### 2.1 Small-screen window model (high)
- **Issues:** SHELL-V43, DATA-V23, DOCS-V38, SHELL-V37, SHELL-V38
- **Problem:** On 820px and 390px screens, document windows open with a 24px left margin and run off the right edge. Cascaded windows become a pile of identical title bars. On a phone, the dock's window list hides the active window. The phone icon grid sits off-centre, and the Files/New/Batch shortcuts are gone.
- **Question:** Below about 720–900px, should documents open maximised (one at a time, switched from the dock) or float, clamped with equal 12–16px margins? On phone, should the dock show a single "Windows (n)" switcher? Should the icon grid be centred, with the shortcuts kept as the first row?
- **Options:**
  - (a) Maximise below the breakpoint, add a "Windows (n)" sheet on phone, and centre the grid.
  - (b) Clamp the windows, scroll the dock list with an edge fade and the active item kept in view, and hide the shortcuts.
  - Also: hide help and window controls on inactive wide windows.
- **Screenshots:** light-phone-desk-many-windows.png, light-narrow-desk-many-windows.png, light-phone-doc-sample.csv.png, light-narrow-doc-sample-3-page.pdf.png, light-phone-desk-icons.png
- **Code:** [state.ts](apps/desktop/src/lib/desk/state.ts), [desk.css](apps/desktop/src/lib/desk/desk.css), [DeskWindow.svelte](apps/desktop/src/lib/desk/DeskWindow.svelte), [Desk.svelte](apps/desktop/src/lib/desk/Desk.svelte)

### 2.2 Narrow title bars: what gives way (high)
- **Issues:** SHELL-V28, DATA-V22
- **Problem:** At 960px and below the file name is hidden. At 560px and below, Edit, Transform and View disappear with no overflow menu, so Transform cannot be reached on a phone.
- **Question:** What should give way first, and what replaces the hidden menus?
- **Options:**
  - (a) Keep the file name and collapse the optional menus into a "⋯" menu with submenus.
  - (b) Let the menu bar scroll horizontally.
  - (c) Move the menus into an overflow button in the workspace toolbar.
  - Also decide whether the per-window "?" should move into File.
- **Screenshots:** light-phone-doc-sample.csv.png, light-phone-doc-data.json.png, light-narrow-desk-many-windows.png
- **Code:** [desk.css](apps/desktop/src/lib/desk/desk.css), [DeskWindow.svelte](apps/desktop/src/lib/desk/DeskWindow.svelte)

### 2.3 Workspace layouts at narrow window widths (high)
- **Issues:** DOCS-V12, DOCS-V26, DOCS-V19, DATA-V37, MEDIA-V18, MEDIA-V19, MEDIA-V30, TOOLS-V1, TOOLS-V24
- **Problem:** Several layouts have fixed-width side panels and no narrow layout:
  - The PDF rail is 180px and the Font rail 170px.
  - The Transform and Inspect panels are 300px.
  - Templates has three fixed columns (340 + fluid + 220).
  - The image rail stacks to about 470px tall and pushes the image off screen.
  - Media switches layout by viewport width, not window width. A 960px window gets the full three columns, and on a phone the inspector covers the preview with no scrim.
  - Batch kind tabs wrap onto two lines.
  - The phone document toolbar wraps raggedly.
- **Question:** One rule for every workspace: switch on the window's width (container queries), not the viewport's. At what width do side panels become a drawer or bottom sheet, and do tools become a horizontal strip?
- **Options per workspace:**
  - PDF: a Pages drawer (View > Pages), or a thumbnail strip under the page.
  - Font: stack the rail above the specimen.
  - Transform/Inspect: a bottom sheet, or full-width with a Back control.
  - Media: below about 1000px the inspector overlays (with a scrim) or becomes a bottom sheet; below about 700px the rail becomes an icon strip.
  - Image: a tool strip, or the rail as a bottom sheet.
  - Templates: stack form, preview and save rail with a sticky Create PDF, or a Form/Preview switch.
  - Batch: hide the kind tabs on the landing screen and use short labels on phone.
  - Document toolbar: hide the read-only label below 480px, or collapse the actions into an Export menu.
- **Screenshots:** light-phone-doc-sample-3-page.pdf.png, light-phone-doc-source-sans-3-400.woff2.png, light-phone-doc-sample-video.mp4.png, light-narrow-doc-sample-video.mp4.png, light-phone-doc-sample-image.png.png, light-phone-page-generator.png, light-narrow-page-generator.png, light-phone-page-batch.png, light-phone-doc-sample.docx.png
- **Code:** [PdfWorkspace.svelte](apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte), [FontWorkspace.svelte](apps/desktop/src/lib/workspaces/font/FontWorkspace.svelte), [TransformPanel.svelte](apps/desktop/src/lib/workspaces/TransformPanel.svelte), [InspectPanel.svelte](apps/desktop/src/lib/workspaces/table/InspectPanel.svelte), [MediaWorkspace.svelte](apps/desktop/src/lib/workspaces/media/MediaWorkspace.svelte), [MediaInspector.svelte](apps/desktop/src/lib/workspaces/media/MediaInspector.svelte), [ImageWorkspace.svelte](apps/desktop/src/lib/workspaces/image/ImageWorkspace.svelte), [GeneratorWorkspace.svelte](apps/desktop/src/lib/workspaces/generator/GeneratorWorkspace.svelte), [BatchWorkspace.svelte](apps/desktop/src/lib/workspaces/batch/BatchWorkspace.svelte), [DocumentWorkspace.svelte](apps/desktop/src/lib/workspaces/document/DocumentWorkspace.svelte)

### 2.4 Control scale and toolbar button style (high)
- **Issues:** SYSTEM-V8, SYSTEM-V9, MEDIA-V35, TOOLS-V33, MEDIA-V32
- **Problem:** Buttons and inputs come in heights from 24 to 40px for the same role, with three different outline strengths. The image scale control says Fit/Actual and the media one says Fit/100%, at different sizes. This pass already unified the text and spreadsheet toolbars at 28px (DATA-V6), but there is still no shared token.
- **Question:** Define `--control-sm` (28px: toolbars, chips), `--control-md` (32px: default buttons, inputs and dialog actions) and `--control-lg` (40px: one page-level primary). Should toolbar buttons be bordered compact `.btn-outline` or borderless quiet buttons? Can a toolbar hold a filled primary (Archive "Extract all")? Which label is used for actual size?
- **Options:**
  - (a) Bordered 28px `.btn-tool` everywhere.
  - (b) Quiet buttons in toolbars, bordered only in dialogs and forms.
  - (c) Bordered, plus a segmented style for pairs (Undo/Redo, Fit/Actual).
- **Screenshots:** light-wide-doc-notes.txt.png, light-wide-doc-sample.csv.png, light-wide-doc-sample.zip.png, light-wide-native-home.png, light-wide-overlay-settings.png, light-wide-doc-sample-video.mp4.png, light-wide-page-generator.png, light-wide-page-batch.png
- **Code:** [tokens.css](apps/desktop/src/lib/tokens.css), [app.css](apps/desktop/src/lib/app.css), [desk.css](apps/desktop/src/lib/desk/desk.css), [ArchiveWorkspace.svelte](apps/desktop/src/lib/workspaces/archive/ArchiveWorkspace.svelte), [ImageWorkspace.svelte](apps/desktop/src/lib/workspaces/image/ImageWorkspace.svelte), [MediaWorkspace.svelte](apps/desktop/src/lib/workspaces/media/MediaWorkspace.svelte)

### 2.5 One side-rail spec (high)
- **Issues:** SYSTEM-V10, MEDIA-V26, MEDIA-V27, MEDIA-V37
- **Problem:** Rails differ by workspace:
  - Width: 180px (PDF), 194px (Image), about 220px (Media, Font).
  - Headings: sentence case in PDF and Image, uppercase in Media.
  - Row height: 24px vs 30px.
  - Selected state: wash vs wash plus border.
  - Image tools open a floating popover over the canvas, while media tools use a docked inspector.
  - Audio shows 6 of its 10 tools disabled, and SVG Compress is disabled with no visible reason.
- **Question:** Pick one width, padding, heading style, row height and selected state, and build one shared component. Should Image move to the docked inspector? Should tools that can never apply to a file type be hidden, or stay disabled with an inline reason?
- **Recommendation:**
  - About 200–220px wide, 12px padding, 12px/500 sentence-case headings, 28px rows, selected = wash plus a primary-coloured icon.
  - Dock the image tools.
  - Hide tools that can never apply.
- **Screenshots:** light-wide-doc-sample-3-page.pdf.png, light-wide-doc-sample-image.png.png, light-wide-doc-sample-video.mp4.png, light-wide-doc-sample.wav.png, light-wide-doc-sample.svg.png
- **Code:** [PdfWorkspace.svelte](apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte), [ImageWorkspace.svelte](apps/desktop/src/lib/workspaces/image/ImageWorkspace.svelte), [FontWorkspace.svelte](apps/desktop/src/lib/workspaces/font/FontWorkspace.svelte), [MediaWorkspace.svelte](apps/desktop/src/lib/workspaces/media/MediaWorkspace.svelte), [app.css](apps/desktop/src/lib/app.css)

### 2.6 Who owns file facts and status (medium)
- **Issues:** SYSTEM-V30, DATA-V26, DOCS-V11, DOCS-V29, MEDIA-V20, MEDIA-V21, MEDIA-V31, TOOLS-V18, TOOLS-V19, TOOLS-V34, NATIVE-V11
- **Problem:** The same facts show in several places:
  - Format, size and count appear in the rail, toolbar and footer.
  - Media repeats "Original untouched" four times and the selection three times.
  - Media has six stacked hairlines and two status bars.
  - The PDF Undo/Redo and busy label sit in a strip that scrolls away.
  - The archive hint sits in its own band.
  - The right side of the footer shows a different state in each workspace.
  - Footers join facts with " · " in some places and gaps in others.
  - Tool windows have three different bottom edges.
  - The native Home status bar shows only "Ready / Local only".
- **Question:** Recommended rule: the window footer owns file facts and live state, the toolbar holds actions only, the rail holds tools only, and the inspector owns In/Out. Use gap-separated cells with no " · ". Should media drop the timeline footer? Should PDF move status into the footer and Undo/Redo into the Edit menu? Should tool windows share the desk footer? Should the native Home hide its status bar?
- **Screenshots:** light-wide-doc-notes.txt.png, light-wide-doc-sample.zip.png, light-wide-doc-sample-video.mp4.png, light-wide-doc-sample-image.png.png, light-wide-doc-source-sans-3-400.woff2.png, light-wide-doc-sample-3-page.pdf.png, light-wide-native-home.png
- **Code:** [TextWorkspace.svelte](apps/desktop/src/lib/workspaces/text/TextWorkspace.svelte), [TableWorkspace.svelte](apps/desktop/src/lib/workspaces/table/TableWorkspace.svelte), [PdfWorkspace.svelte](apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte), [ImageWorkspace.svelte](apps/desktop/src/lib/workspaces/image/ImageWorkspace.svelte), [FontWorkspace.svelte](apps/desktop/src/lib/workspaces/font/FontWorkspace.svelte), [MediaTimeline.svelte](apps/desktop/src/lib/workspaces/media/MediaTimeline.svelte), [ArchiveWorkspace.svelte](apps/desktop/src/lib/workspaces/archive/ArchiveWorkspace.svelte), [+page.svelte](apps/desktop/src/routes/+page.svelte)

### 2.7 Where file-level actions live (medium)
- **Issues:** DOCS-V31, MEDIA-V36, DATA-V18, NATIVE-V30
- **Problem:** Download sits in a different place in each document workspace: Font rail, Document toolbar, and only the File menu for PDF. Media has two competing save actions (rail "Save a Copy…" and inspector "Export…"). The spreadsheet toolbar has Undo/Redo but the text toolbar doesn't. `/download` can show two filled primary buttons.
- **Question:** Should file-level actions live only in the File menu, or in a consistent toolbar row? Should Undo/Redo be menu plus ⌘Z only, or shown in every toolbar? Which button is primary on `/download`: the DMG always, or chosen by platform?
- **Screenshots:** light-wide-doc-source-sans-3-400.woff2.png, light-wide-doc-sample.docx.png, light-wide-doc-sample-video.mp4.png, light-wide-doc-sample.csv.png
- **Code:** [FontWorkspace.svelte](apps/desktop/src/lib/workspaces/font/FontWorkspace.svelte), [DocumentWorkspace.svelte](apps/desktop/src/lib/workspaces/document/DocumentWorkspace.svelte), [MediaWorkspace.svelte](apps/desktop/src/lib/workspaces/media/MediaWorkspace.svelte), [TableWorkspace.svelte](apps/desktop/src/lib/workspaces/table/TableWorkspace.svelte), [DownloadContent.svelte](apps/desktop/src/lib/desk/DownloadContent.svelte)

### 2.8 Dialog anatomy (medium)
- **Issues:** SHELL-V39, SYSTEM-V26, NATIVE-V21, SHELL-V40, NATIVE-V4
- **Problem:**
  - The New chooser is the only dialog without a header bar or close button.
  - Native Help and Formats have both an X and a footer Close, with uneven header padding. The `.dialog`/`.dlg-*` CSS is unused.
  - Settings puts four unrelated actions, one of them destructive, in one row.
  - The native shell has Help twice: a tab and a "?" button.
- **Question:** One pattern for all dialogs: either the DeskDialog frame (header + X + actions), or headerless (title in the body, Esc/Cancel). Should Settings be grouped into Appearance / Backups / Desktop? Which single Help entry should the native shell keep?
- **Screenshots:** light-wide-overlay-newchooser.png, light-wide-overlay-settings.png, light-wide-overlay-help.png, light-wide-native-home.png
- **Code:** [NewChooser.svelte](apps/desktop/src/lib/NewChooser.svelte), [DeskDialog.svelte](apps/desktop/src/lib/desk/DeskDialog.svelte), [HelpDialog.svelte](apps/desktop/src/lib/HelpDialog.svelte), [FormatsDialog.svelte](apps/desktop/src/lib/FormatsDialog.svelte), [Desk.svelte](apps/desktop/src/lib/desk/Desk.svelte), [ShellBar.svelte](apps/desktop/src/lib/ShellBar.svelte)

### 2.9 Window title bar identity (medium)
- **Issues:** SHELL-V27, SHELL-V29, SHELL-V36, SHELL-V42
- **Problem:**
  - The workspace name is drawn as a selected tab with an underline, but it isn't a tab.
  - The "Example" marker floats among the window controls.
  - Inactive dock items reserve space for a hidden close button. Settled by SYSTEM-V35, applied.
  - "Stored in this browser" is a button that looks like plain text.
- **Question:** Should the window title be plain medium-weight text, or should it lead with the document breadcrumb? Should the sample marker sit inside the breadcrumb ("Notes.md, Example")? Should the storage status get dock-button styling, or become passive text?
- **Screenshots:** light-wide-desk-many-windows.png, light-wide-page-files.png, light-wide-desk-icons.png
- **Code:** [DeskWindow.svelte](apps/desktop/src/lib/desk/DeskWindow.svelte), [desk.css](apps/desktop/src/lib/desk/desk.css), [Desk.svelte](apps/desktop/src/lib/desk/Desk.svelte)

### 2.10 Page windows: placement, size, surface, headings (medium)
- **Issues:** SHELL-V30, SHELL-V31, SHELL-V32, SHELL-V33, SYSTEM-V34, SHELL-V34, TOOLS-V28, SHELL-V26
- **Problem:**
  - Pages open centred over the icon grid and cut icons in half.
  - The Welcome window is about 130px taller than its content.
  - Welcome is white while the other pages are canvas grey.
  - Files and Batch repeat the window title as a 32px H1.
  - Batch has a second header band with a back arrow that actually closes the window.
  - The sponsor panel was a card inside a card. Settled by SYSTEM-V27 (option A, applied).
- **Question:** Should new windows open in the free area right of the icons? Should page height fit the content? Should all pages use one surface (white, or grey with white cards)? Should the in-page H1 go?
- **Screenshots:** light-wide-page-files.png, light-wide-page-welcome.png, light-wide-page-batch.png, light-wide-page-generator.png
- **Code:** [state.ts](apps/desktop/src/lib/desk/state.ts), [PageView.svelte](apps/desktop/src/lib/desk/PageView.svelte), [desk.css](apps/desktop/src/lib/desk/desk.css), [BatchView.svelte](apps/desktop/src/lib/desk/BatchView.svelte), [BatchWorkspace.svelte](apps/desktop/src/lib/workspaces/batch/BatchWorkspace.svelte)

### 2.11 Menu structure and menu icons (medium)
- **Issues:** SYSTEM-V7, DATA-V10, DATA-V11, DATA-V12, DATA-V14, SHELL-V41, DOCS-V33, MEDIA-V33, TOOLS-V35
- **Problem:**
  - Every Transform item shows the same wand icon.
  - Single-item groups sit between separators.
  - 32px rows make the text Transform menu taller than the viewport.
  - Sort uses a hamburger icon.
  - The window, sort, backup and open icons are each reused for unrelated commands.
  - The font and media canvases fall back to the generic file menu: 4 separators for 8 items, and "Remove from desktop" uses the same × icon as "Close window".
- **Question:**
  - Icons: should secondary commands drop their icons (spacer only) and keep icons only where they add meaning?
  - Long menus: submenus, folding single-item groups into neighbours, or a searchable transform palette?
  - Rows: 28px for a fine pointer, 32px for coarse?
  - Font and media canvases: should they get their own menus?
  - Generic menu: should it be cut to 2 groups?
- **Screenshots:** light-wide-doc-data.json-transform.png, light-wide-doc-sample.csv-transform.png, light-wide-doc-sample.csv-contextmenu.png, light-wide-menu-desktop.png, dark-wide-doc-source-sans-3-400.woff2-contextmenu.png, light-wide-doc-sample-video.mp4-contextmenu.png, light-wide-doc-sample.zip-contextmenu.png
- **Code:** [DeskWindow.svelte](apps/desktop/src/lib/desk/DeskWindow.svelte), [TextWorkspace.svelte](apps/desktop/src/lib/workspaces/text/TextWorkspace.svelte), [TableWorkspace.svelte](apps/desktop/src/lib/workspaces/table/TableWorkspace.svelte), [ContextMenu.svelte](apps/desktop/src/lib/ContextMenu.svelte), [menus.ts](apps/desktop/src/lib/desk/menus.ts), [fileActions.ts](apps/desktop/src/lib/desk/fileActions.ts), [sprite.ts](apps/desktop/src/lib/sprite.ts)

### 2.12 One "selected" language (medium)
- **Issue:** SYSTEM-V29
- **Problem:** "Selected" looks different everywhere:
  - Files chips: a black pill.
  - Help topics: a pill.
  - Sheet tabs: a blue border.
  - Files rows: a wash plus a 3px left stripe.
  - Desktop icons: a blue mix plus a border.
  - Rails: a wash.
- **Question:**
  - (a) Use a wash plus a 1px action border for every selectable item.
  - (b) Use a filled pill for filter toggles only, and a wash for list selection.
  - Either way, remove the stripe.
- **Screenshots:** light-wide-page-files.png, dark-wide-doc-sample.xlsx.png, dark-wide-overlay-help.png, light-wide-desk-many-windows.png
- **Code:** [desk.css](apps/desktop/src/lib/desk/desk.css), [Desk.svelte](apps/desktop/src/lib/desk/Desk.svelte), [SheetTabs.svelte](apps/desktop/src/lib/workspaces/table/SheetTabs.svelte)

### 2.13 Type scale and label casing (medium)
- **Issues:** SYSTEM-V20, SYSTEM-V32
- **Problem:** There are about 20 raw font sizes. 12px is used 79 times but isn't a token. Some UI text is 9–10px. Commands mix macOS Title Case with sentence case. This pass sentence-cased the PDF and Document labels, and Title-cased the spreadsheet cell menu to match its menu.
- **Question:** Should 12px become `--text-xs`, with 11px as the floor? Should commands use Title Case everywhere (the macOS menu convention) or sentence case everywhere (the house rule)? Apply the choice to labels.ts, transforms.ts, the rails, and the native menus (capabilities.ts, menu.rs).
- **Screenshots:** light-wide-doc-sample-video.mp4.png, dark-wide-page-generator.png, light-wide-doc-sample-3-page.pdf.png, light-wide-doc-data.json-transform.png
- **Code:** [tokens.css](apps/desktop/src/lib/tokens.css), [labels.ts](apps/desktop/src/lib/desk/labels.ts), [transforms.ts](apps/desktop/src/lib/workspaces/transforms.ts)

### 2.14 Icon family (medium)
- **Issues:** MEDIA-V24, MEDIA-V39
- **Problem:** The media sprite uses a 24-unit grid with 1.7px strokes, while the main sprite uses Phosphor 256-unit fills. You can see the mismatch where zoom-out sits next to zoom-in. The eye icon on track V1 looks like a toggle but does nothing.
- **Question:** Redraw the media icons as Phosphor equivalents, or restroke them to match? Make the track icons real toggles, or neutral glyphs or text?
- **Screenshots:** light-wide-doc-sample-video.mp4.png, dark-wide-doc-sample-video.mp4.png
- **Code:** [media/sprite.ts](apps/desktop/src/lib/media/sprite.ts), [sprite.ts](apps/desktop/src/lib/sprite.ts), [MediaTimeline.svelte](apps/desktop/src/lib/workspaces/media/MediaTimeline.svelte)

### 2.15 Preview and rendering surfaces (medium)
- **Issues:** DOCS-V17, DOCS-V18, DOCS-V20, DOCS-V13, DOCS-V28, TOOLS-V11, TOOLS-V10, MEDIA-V15, MEDIA-V38
- **Problem:**
  - DOCX/RTF text sits in a rounded UI card that looks editable, while PDF renders on white paper.
  - The text box fills the window, with no maximum line length.
  - DOCX and RTF space paragraphs differently.
  - "Fit page" is the same as 100% and is neither a page fit nor true size.
  - The glyph grid draws a line around every cell.
  - The Templates preview is a fixed thumbnail about 290px wide, and its bar shows "Typst (WASM)".
  - The audio play overlay sits on top of the waveform, next to a second Play button.
  - The image crop and video crop overlays look different.
- **Question:**
  - Documents: render on a paper sheet up to about 72ch wide, with real paragraphs.
  - PDF zoom: rename to "Fit width", add a true fit-page, or make 100% true size.
  - Glyph grid: remove the lines and use a hover wash.
  - Templates: fit the preview to width and show the paper size in place of the engine name.
  - Audio: remove the overlay.
  - Crop: should images use the media crop overlay?
- **Screenshots:** light-wide-doc-sample.docx.png, light-wide-doc-sample.rtf.png, light-wide-doc-sample-3-page.pdf.png, light-wide-doc-source-sans-3-400.woff2.png, light-wide-page-generator.png, light-wide-doc-sample.wav.png, light-wide-doc-sample-image.png.png
- **Code:** [DocumentWorkspace.svelte](apps/desktop/src/lib/workspaces/document/DocumentWorkspace.svelte), [PdfWorkspace.svelte](apps/desktop/src/lib/workspaces/pdf/PdfWorkspace.svelte), [FontWorkspace.svelte](apps/desktop/src/lib/workspaces/font/FontWorkspace.svelte), [GeneratorWorkspace.svelte](apps/desktop/src/lib/workspaces/generator/GeneratorWorkspace.svelte), [MediaWorkspace.svelte](apps/desktop/src/lib/workspaces/media/MediaWorkspace.svelte), [MediaCropOverlay.svelte](apps/desktop/src/lib/workspaces/media/MediaCropOverlay.svelte)

### 2.16 Spreadsheet and text specifics (low)
- **Issues:** DATA-V29, DATA-V32, DATA-V36
- **Problem:** Sheet tabs sit in the toolbar and look like command buttons. The "Line numbers" option is disabled whenever wrap is on and looks broken. The text and spreadsheet find bars are two different designs.
- **Question:** Should sheet tabs move to the bottom of the grid, become a segmented control, or become a picker when there are more than 3 sheets? Should line numbers support wrap, be hidden while wrap is on, or show an inline hint? Which find bar becomes the shared FindBar component?
- **Screenshots:** light-wide-doc-sample.xlsx.png, light-wide-doc-sample.md.png, light-wide-doc-sample.csv.png
- **Code:** [SheetTabs.svelte](apps/desktop/src/lib/workspaces/table/SheetTabs.svelte), [TextWorkspace.svelte](apps/desktop/src/lib/workspaces/text/TextWorkspace.svelte), [TableWorkspace.svelte](apps/desktop/src/lib/workspaces/table/TableWorkspace.svelte)

### 2.17 Native Home layout (low)
- **Issues:** NATIVE-V8, NATIVE-V9
- **Problem:** "Supported file types" sits in the Tools row with the action buttons. The drop hint floats about 630px away from the Open and New buttons it refers to.
- **Question:** Move the formats entry to a text link or into Help only? Put the drop hint as a caption under the buttons, or make it a dashed drop target when there are no recent files?
- **Screenshots:** light-wide-native-home.png, dark-wide-native-home.png
- **Code:** [+page.svelte](apps/desktop/src/routes/+page.svelte), [app.css](apps/desktop/src/lib/app.css)

### 2.18 Download page content order (low)
- **Issues:** SHELL-V35, NATIVE-V29
- **Problem:** The download buttons sit below the fold, after nine bullets. The "no account, no upload" message appears three times.
- **Question:** Should the platform rows move above the comparison? Should the promise appear only in the lede and footer?
- **Screenshots:** light-wide-page-download.png, light-phone-page-download.png, light-wide-download-route.png
- **Code:** [DownloadContent.svelte](apps/desktop/src/lib/desk/DownloadContent.svelte), [copy.ts](apps/desktop/src/lib/desk/copy.ts)

### 2.19 Templates and Batch entry points (low)
- **Issues:** TOOLS-V6, TOOLS-V27
- **Problem:** The template picker reads as loose captions, with "Contact card" alone on its own row. Batch's "Add files…" links float under the cards.
- **Question:** Should templates be picked with a select, a grouped vertical list, or a title dropdown? Should Batch offer an outline-button row under the heading, a dashed drop zone, or nothing on the landing screen?
- **Screenshots:** light-wide-page-generator.png, light-wide-page-batch.png
- **Code:** [GeneratorWorkspace.svelte](apps/desktop/src/lib/workspaces/generator/GeneratorWorkspace.svelte), [BatchWorkspace.svelte](apps/desktop/src/lib/workspaces/batch/BatchWorkspace.svelte)

### 2.20 Missing semantic tokens (low)
- **Issues:** TOOLS-V32, DOCS-V35
- **Problem:** There are no status colours: Batch borrows the PDF icon colour and uses an undefined `--warning`. The native range track renders bright white in dark mode.
- **Question:** Add `--status-success/-warning/-danger` for light and dark? Adopt one custom range style app-wide?
- **Screenshots:** dark-wide-page-batch.png, dark-wide-doc-source-sans-3-400.woff2.png
- **Code:** [tokens.css](apps/desktop/src/lib/tokens.css), [app.css](apps/desktop/src/lib/app.css), [BatchWorkspace.svelte](apps/desktop/src/lib/workspaces/batch/BatchWorkspace.svelte)

### 2.21 Initial focus in media windows (low)
- **Issue:** MEDIA-V41
- **Problem:** A focus frame was drawn around the whole desk.
- **Status:** Settled by SYSTEM-V4, which removed the `.desk-windows` outline.
- **Question:** Where should initial focus land: the preview, or Play?
- **Code:** [MediaWorkspace.svelte](apps/desktop/src/lib/workspaces/media/MediaWorkspace.svelte)

---

## 3. Fixed in this pass

Verdict codes:
- *verified*: confirmed in new screenshots.
- *code*: confirmed in code, because no screenshot shows that state.
- *post-capture*: fixed after the verification capture and not yet recaptured.

All paths are under `apps/desktop/src/lib` unless shown otherwise.

### SHELL
- SHELL-V1, title-bar file name above the menu labels: `align-self: center` on `.desk-docname` (desk.css). *verified*
- SHELL-V2, selected icon drawn over windows: deleted the z-index:20 focus rules. Icons now stay below `.desk-windows`. *verified*
- SHELL-V3, shortcut column vs icon grid: shortcut tile is 42px with a 13px gap (88px pitch), and the 960px `top:18px` was removed. *verified*
- SHELL-V4, dialog footer button heights: `.desk-dialog-actions` is centred, with 32px/13px buttons. *verified*
- SHELL-V6, Help pills in dark mode: token borders and text, and the current pill is inverted. *verified*
- SHELL-V7, "Imported" tag: now plain 12px secondary text with no pill. *verified*
- SHELL-V8, kicker repeating the title: removed the kickers in Help, Settings, Restore, Wallpaper and Welcome. *verified*
- SHELL-V9, dialog close glyph and ring: SVG close icon, 30px grid button, inset focus ring (DeskDialog.svelte). *verified*
- SHELL-V11, parentheses around kbd: removed in Help. *verified*
- SHELL-V12, Settings legend: padding 0, 14px/500, radios margin 0. *verified*
- SHELL-V14, appearance menu icons: only the check on the current item, spacer for the others. *verified*
- SHELL-V15, palette input inner ring: removed the focus-visible outline. *verified*
- SHELL-V16, palette legend on phone: hidden at ≤560px or on coarse pointers, kbd raised to 11px. *verified*
- SHELL-V17, stray ⌘K in the narrow dock: kbd hidden at ≤960px. *verified*
- SHELL-V18, bold active dock item and divider: weight 500, divider hidden, 8px margin. *verified*
- SHELL-V19, Welcome feature rules: borders removed, spaced with gaps. *verified*
- SHELL-V20, Files row dividers: removed, rows have padding and a radius so hover and selection read. *verified*
- SHELL-V21, Files toolbar heights: buttons are 32px, the select has padding and max-width 120px. *verified*
- SHELL-V22, Download page rules and accent bars: removed, spacing used instead (DownloadContent.svelte). *verified*
- SHELL-V23, wallpaper tile divider and 11px caption: divider removed, caption 12px, radius tokens. *verified*
- SHELL-V24, 10px sponsor text: now 11px. *verified*

### NATIVE
- NATIVE-V1, outline/primary links showing link colours: `.btn-outline` sets colour, no underline and centred content, and `.btn-primary` has no underline (app.css). *verified*
- NATIVE-V2, recent-row grid ignored: selector is now `.file-row.recent-row` with display:grid, including the 720px rule. *code*
- NATIVE-V3, shell icon sizes: every shell-bar icon is 16px. *verified*
- NATIVE-V5, docname hover and height: 30px, hover uses `--bg-surface`. *code*
- NATIVE-V7, ZIP icon: Compress uses `#i-compress` (routes/+page.svelte). *verified*
- NATIVE-V10, footer background: `--bg-subtle`, matching the shell bar. *verified*
- NATIVE-V12, File panel tiles indented: `.fp-tiles` margin is `0 -8px 24px`, with a matching narrow width. *verified*
- NATIVE-V13, Save/Save a copy icon: Save a copy uses `#i-copy`. *verified*
- NATIVE-V14, Back vs nav rows: 40px, 10px padding, 18px icon, and the gap fixed to 10px during verification. *verified*
- NATIVE-V15, hard-coded version: renders `RELEASE.version` without the suffix (1.1.0). *verified*
- NATIVE-V16, Help dialog stacked dividers: head and foot borders removed (HelpDialog.svelte). *verified*
- NATIVE-V17, Help tabs and shortcuts offset: strip padding 8px, list margin -8px, underline inset 12px. *verified*
- NATIVE-V18, Formats dialog dividers: three rules and the repeated footer text removed (FormatsDialog.svelte). *verified*
- NATIVE-V19, Formats rows indented: ul margin `0 -8px`. *verified*
- NATIVE-V20, Formats search border: `--control-border`, 38px. *verified*
- NATIVE-V22, palette double line and footer rule: single 2px focus line, footer border removed. *verified*
- NATIVE-V23, tab underline insets: 12px to match padding, with 9px and 7px at the breakpoints. *verified*
- NATIVE-V24, Download page dividers: same change as SHELL-V22. *verified*
- NATIVE-V25, accent bars: `h2::before` deleted. *verified*
- NATIVE-V26, off-scale sizes on the download page: DownloadContent uses `--text-*` tokens with 32px buttons. The route-page header and footer were not changed. *verified*
- NATIVE-V27, wordmark icon low: `.mark` is 16x20 with margin-top -2px (routes/download/+page.svelte). *verified*
- NATIVE-V28, "unsigned" repeated: suffix stripped from the version, Linux says "No build yet". *verified*

### DATA
- DATA-V1, header labels offset 10px: column grip absolutely positioned (SheetGrid.svelte). *verified*
- DATA-V2, header row taller than body rows: `vertical-align: middle`, compact 18px "+" button. *verified*
- DATA-V3, empty strip under "+": `td.add-spacer` in each row, no doubled right border. *verified*
- DATA-V4, legacy `.desk-table`/`.desk-textarea` rules: deleted from desk.css after grep confirmed nothing else used them. *verified*
- DATA-V5, grid touching the status bar: margin-bottom 16px. *verified*
- DATA-V6, toolbar button styles: one 28px control spec across text, spreadsheet, sheet tabs and the Transform/Inspect buttons. *verified*
- DATA-V7, unstyled Preview select: 28px token-styled select. *verified*
- DATA-V8, heavy editor frame: `--border-subtle`, 1px focus outline. *verified*
- DATA-V13, Cut/Select All icons: scissors, and a spacer for Select All (TextWorkspace). *verified*
- DATA-V15, cell menu casing: Title Case Insert/Delete items. *verified*
- DATA-V16, dark danger contrast: `--text-danger` token added and wired to `.danger` in desk.css. *post-capture*
- DATA-V17, toolbar crowded to the right: header toggle moved left. *verified*
- DATA-V20, "Export All Sheets…" wrapping: actions wrap as a group, buttons nowrap. *verified*
- DATA-V21, phone Preview/Find alignment: `.tools-end` group replaces the spacer. *verified*
- DATA-V24, status bar overflow: footer cells truncate. *verified*
- DATA-V25, format badge in the text toolbar: moved to the footer. *verified*
- DATA-V27, title filename baseline: same fix as SHELL-V1. *verified*
- DATA-V28, sheet tab height: 28px, active weight 500. *verified*
- DATA-V30, "+ Add row" alignment: padding lines it up with the first column. *verified*
- DATA-V31, row-number shading: fixed by the DATA-V4 deletion. *verified*
- DATA-V33, system-blue checkboxes: `accent-color` on checkbox, radio and range (app.css). *verified*
- DATA-V34, 600 weights: set to 500 in the grid, tabs, Transform and Inspect. *verified*
- DATA-V35, hard-coded mono stack: `var(--font-mono)`. *verified*
- DATA-V38, nested Inspect cards: borders and fills removed, 16px gap. *code*
- DATA-V39, doubled table border: last row and last output have no bottom border. *code*
- DATA-V41, hex find highlights: `--highlight-match(-active)` tokens wired in SheetGrid and TextWorkspace. *post-capture*
- DATA-V42, desk-wide focus ring: `.desk-windows:focus-visible` outline removed. *verified*

### DOCS
- DOCS-V3, "Select all text" checkmark: copy icons on the Copy items, no icon on Select all. *verified*
- DOCS-V4, Extract and Split sharing an icon: Extract uses `#i-export`. *verified*
- DOCS-V5, two "Pages" headings: removed the one above the thumbnails. *verified*
- DOCS-V6, dark page-number chip: paper background and paper-muted text. *verified*
- DOCS-V7, current thumbnail barely marked: 1px `--action-primary` border. *verified*
- DOCS-V8, rail icons indented: negative margin lines them up with the headings. *verified*
- DOCS-V9, rail spacing off-scale: 12px padding, 8px gap, 16px above headings (PDF and Font). *verified*
- DOCS-V14, text-glyph zoom and find buttons: SVG icons. *verified*
- DOCS-V15, document buttons losing their outline: wrapper renamed to `.doc-actions`. *verified*
- DOCS-V16, bold "Read-only preview" pill: plain secondary text, duplicate footer text removed. *verified*
- DOCS-V21, uppercase Font rail headings: 12px/500 sentence case. *verified*
- DOCS-V22, two "Size" labels: now "File size" and "Text size". *verified*
- DOCS-V23, slider value on its own line: value moved onto the label row. *verified*
- DOCS-V24, Download content left-aligned: centred. *verified*
- DOCS-V25, specimen breaking mid-word: size capped with `cqi`, break-word plus balance. *verified*
- DOCS-V27, duplicated PDF and document styles: removed from desk.css. *verified*
- DOCS-V30, repeated privacy note: shown only for install messages. *verified*
- DOCS-V32, mixed casing: PDF and Document labels sentence-cased. *verified*
- DOCS-V34, desk focus frame on Font: the stage is focusable with an inset ring. *verified*
- DOCS-V36, footer against the resize grip: footer padding `0 24px 0 16px`. *verified*
- DOCS-V37, title baseline: same fix as SHELL-V1. *verified*

### MEDIA
- MEDIA-V1, V1/A1 labels 8px high: labels get the same 8px top margin as the tracks. *verified*
- MEDIA-V2, filmstrip lines cutting thumbnails: removed the 6-column gradient. *verified*
- MEDIA-V3, stray leading "·": facts built as an array, each in its own span. *verified*
- MEDIA-V4, volume always blue: `.on` removed, `aria-pressed` added. *verified*
- MEDIA-V5, mismatched frame-step icons: mirrored `#i-forward`. *verified*
- MEDIA-V6, rotate and flip icons: `.mirror` and `.turn` modifiers. *verified*
- MEDIA-V7, three left edges in the image rail: padding added, icons on Undo/Redo/Revert. *verified*
- MEDIA-V8, image rail divider: replaced by a 12px space. *verified*
- MEDIA-V9, media rail dividers: removed, spacing used instead. *verified*
- MEDIA-V10, History divider: removed, 24px margin. *verified*
- MEDIA-V11, cut mode underline: removed. *verified*
- MEDIA-V12, 8–10px text: every case set to `--text-2xs` (11px), seg buttons 28px. *verified*
- MEDIA-V13, raw hex colours: `--media-preview-*` tokens. The video letterbox `#050708` remains. *verified*
- MEDIA-V14, border plus shadow: video and audio keep the border, the edit card keeps the shadow. *verified*
- MEDIA-V16, video-only controls on audio: hidden for audio-only files. *verified*
- MEDIA-V17, truncated timeline hint: hidden by a container query. *verified*
- MEDIA-V22, first ruler label under the playhead: 6px offset. *verified*
- MEDIA-V23, zoom % separated from its buttons: moved between −/+. *verified*
- MEDIA-V25, badge looked like a button: border removed. *verified*
- MEDIA-V28, "×" glyph on the image popover: `#i-close` in a 30px button. *verified*
- MEDIA-V29, phone image note clipped: ellipsis, and hidden at ≤720px. *verified*
- MEDIA-V40, duplicated image styles in desk.css: deleted. *verified*

### TOOLS
- TOOLS-V2, archive buttons spilling on phone: actions wrap, full width at ≤520px. *verified*
- TOOLS-V3, unstyled Templates detail line: xs, secondary colour, tabular numbers. *verified*
- TOOLS-V5, 9–10px Templates text: `--text-xs`/`--text-2xs`. *verified*
- TOOLS-V7, three field heights: inputs and selects are 32px. *verified*
- TOOLS-V8, Fill/Clear crammed together: spacing fixed, disabled Clear is secondary text. *verified*
- TOOLS-V9, Save/Open form data: now `.btn-outline .btn-block`. *verified*
- TOOLS-V12, `#fff` paper: `var(--paper)`. *verified*
- TOOLS-V13, tiny page-step glyphs: 24px buttons with a chevron icon. *code*
- TOOLS-V14, nested line-item cards: spacing only. *code*
- TOOLS-V16, zip icon on every archive entry: icon chosen by extension. *verified*
- TOOLS-V17, uneven archive button icons: 16px icons, 32px buttons. *verified*
- TOOLS-V20, undefined `--accent-subtle`: uses `--bg-hover`. *verified*
- TOOLS-V21, one-off radii and spacing: tokens, 8px rows. *verified*
- TOOLS-V22, tinted icon squares: bare 24px icons, top-aligned. *verified*
- TOOLS-V23, orphan words: `text-wrap: pretty`, 60ch. *verified*
- TOOLS-V25, invalid `.bcheck` colour: valid colour and font size. *verified*
- TOOLS-V26, 9–11px Batch text: raised to the 11px and 13px tokens. *code*
- TOOLS-V29, invisible Pixels/Percent state: wash plus inset accent ring. *code*
- TOOLS-V30, drop zone not wrapping: wraps at ≤820px. *code*
- TOOLS-V31, results table row rules: removed, hover wash added. *code*

### SYSTEM
- SYSTEM-V1, title baseline: same fix as SHELL-V1. *verified*
- SYSTEM-V3, Document button class clash: `.doc-actions`. *verified*
- SYSTEM-V4, desk-wide focus frame: outline removed. Focus forwarding is not done yet (section 4). *verified*
- SYSTEM-V5, icons over windows: same fix as SHELL-V2. *verified*
- SYSTEM-V12, image rail Undo/Redo alignment: icons added, divider removed. *verified*
- SYSTEM-V14, duplicate "Pages": resolved by DOCS-V5. *verified*
- SYSTEM-V15, dark thumbnail badges: paper tokens, duplicate rule deleted. *verified*
- SYSTEM-V16, dark Help pills: same fix as SHELL-V6. *verified*
- SYSTEM-V21, heavy content frames: legacy global rules deleted, scoped frames use subtle borders. *verified*
- SYSTEM-V22, too many dividers: Welcome, Files, dialog, docbar, download, media, archive and sponsor rules removed. *verified*
- SYSTEM-V23, dialog edge alignment: 24px left and right on head, body and actions. *verified*
- SYSTEM-V24, dialog close glyph: same fix as SHELL-V9. *verified*
- SYSTEM-V25, eyebrow repeats: same fix as SHELL-V8. *verified*
- SYSTEM-V27, nested sponsor panel: shadow, grid border and gutters removed. *verified*
- SYSTEM-V28, chrome icon sizes and hovers: 16px icons, `--window-control-hover`. App.css was handled under NATIVE-V3. *verified*
- SYSTEM-V33, link-coloured outline buttons and unstyled selects: `.btn-outline` colour fixed, selects styled. *verified*
- SYSTEM-V35, uneven dock spacing: the close slot is collapsed on inactive items. *verified*

---

## 4. Still open

### Immediate issues not fixed, or only partly fixed
- **SYSTEM-V6 / DATA-V9, tall menus cover their own tab** (not fixed). `.desk-context-menu` now has a max-height and scrolls, but [ContextMenu.svelte](apps/desktop/src/lib/ContextMenu.svelte) still moves `top` up to keep the menu on screen. To fix: keep `top` at the anchor (`Math.max(8, …)`), and set max-height to the space between the anchor and the dock.
- **SHELL-V13 / MEDIA-V34, context-menu focus ring** (skipped). ContextMenu.svelte was outside the fixer's files. Pick one rule: an inset `:focus-visible` ring plus the `--bg-hover` wash. Mouse-opened menus should show no ring.
- **SHELL-V5, New chooser buttons** (skipped). The NewChooser buttons still use their own `.new-cancel`/`.new-create` styles at 30px. The heading weight was fixed under SYSTEM-V2. This depends on the dialog-anatomy decision (2.8).
- **SHELL-V25, uneven page-window margins** (skipped). The change belongs in [state.ts](apps/desktop/src/lib/desk/state.ts) `pageBounds`/`docBounds`: centre the clamped width. It overlaps with the decision in 2.1.
- **SHELL-V10, palette footer divider** (partly). The dialog footer rules are gone, but `.desk-command-foot` still has a `border-top` ([CommandPalette.svelte](apps/desktop/src/lib/desk/CommandPalette.svelte)). It may be worth keeping, because it separates the scrolling list from the legend.
- **NATIVE-V6, Home button heights and borders** (partly). Tools are now 32px with `--control-border`, and `.btn-secondary` was moved to `--control-border` during verification. 40px and 32px heights remain on purpose until the control scale (2.4) is decided.
- **DATA-V19, disabled vs enabled buttons in dark mode** (partly). In dark mode the difference is only slightly dimmer text.
- **DATA-V40, off-scale spacing** (partly). Remaining values include 9px menu padding and gap, a 6px find input radius, a 2px mark radius, a 6px pre radius, and 12/14px panel padding.
- **DOCS-V1, Rotate left icon** (partly). The PDF rail button is mirrored. The page and thumbnail menu items (PdfWorkspace ~336, ~655) still use `rotate` for both directions.
- **DOCS-V2, Zoom out menu item** (open). It still uses the zoom-in icon (PdfWorkspace ~661). `#i-zoom-out` exists in the media sprite and the footer already uses it.
- **DOCS-V10, docbar** (partly). The rule is gone, but "3 pages" still always shows and repeats the footer. See 2.6.
- **TOOLS-V4, Templates count and size** (partly). They are now in the same order, but still shown twice. See 2.6.
- **TOOLS-V15, archive inset** (partly, then fixed after capture). Padding is now `12px 16px 0` to match the new 16px footer inset. Not recaptured.
- **SYSTEM-V2, faux-bold 600 weights** (partly, then completed after capture). No 600 weights are left in `src`. The screenshots still show the old "New" heading.
- **SYSTEM-V11, all-caps tracked labels** (partly). Fixed in Font. Still in Media (MediaWorkspace ~1574, ~1614, ~1708; MediaInspector ~759, ~897; MediaTimeline ~648), Generator (~929) and Batch (~1130).
- **SYSTEM-V13, rotate and flip icons** (partly). The same as DOCS-V1 for the PDF menus.
- **SYSTEM-V17, undefined tokens** (partly). `var(--text-link, #2563eb)` remains in TextWorkspace (~870) and `var(--warning, #c98a1b)` in BatchWorkspace (~963). See 2.20.
- **SYSTEM-V18, hard-coded colours** (partly). New tokens exist (`--shadow-window`, `--action-danger`, `--text-danger`, `--find-highlight`), but these places don't use them yet:
  - desk.css: `.desk-danger` `#c62828`, the window and sponsor shadows, and `--desk-ink`/`--desk-link`.
  - PdfWorkspace: find highlight.
  - MediaWorkspace: `#050708`.
  - ImageWorkspace: `#ffffff`.
  - GeneratorWorkspace: rgba shadows.
- **SYSTEM-V19, off-scale radii** (partly). Remaining: app.css (2px and 3px), ContextMenu (6px and 3px), CommandPalette (10px and 3px), and TextWorkspace (2px).
- **SYSTEM-V31, middle-dot meta strings** (partly). The audio string is fixed. The status bars, Files rows and the download meta still join facts with " · ". See 2.6.
- **SYSTEM-V4 / DATA-V42, follow-up**. When the skip link targets `#desk-active`, forward focus to the active `.desk-shell` (Desk.svelte). On menu close, return focus to the element that opened the menu (ContextMenu.svelte).

### Regressions found during verification, not fixed
- **Phone Text window status bar cuts off "UTF-8 · LF"** (SHELL / DATA-V25). Moving the format into the footer made the phone row too long. It now truncates. Decide which items drop out on narrow screens. Screenshot: light-phone-desk-many-windows.png.
- **Phone document toolbar wraps "Download" onto its own row** (DOCS-V15). The outlined buttons no longer fit on one row. Fold this into 2.3. Screenshots: light-phone-doc-sample.docx.png, light-phone-doc-sample.rtf.png.

Regressions fixed during verification: the New… border was lighter than the Tools buttons (NATIVE-V6); the File panel Back gap (NATIVE-V14); the archive inset flip (TOOLS-V15); unavailable platforms on the download page are muted again (NATIVE-V28, `.dl-platform.muted b` restored); the desk palette input shows a single focus line on keyboard focus, as on native (SHELL-V15).

---

## 5. Coverage

This pass did not capture the following:
- **Native document windows (Tauri).** The workspace components are shared, so the workspace findings should carry over, but the native shell chrome around them (ShellBar, File panel, footer) was only seen on Home.
  - Next time: run the Tauri dev build, open each sample file, and capture screenshots of the window at 1440x900 and a narrow window size, in light and dark.
- **Native macOS menu bar menus** (File, Edit, Transform, View from `menu.rs`). This matters for the Title Case vs sentence case decision.
  - Next time: run the native build and capture each open menu with the system screenshot tool or computer-use.
- **Real Safari and Firefox.** Everything was rendered in Chromium. Native selects, range tracks, `text-wrap`, container queries and the focus-visible heuristics differ between browsers.
  - Next time: run the same capture script through Playwright WebKit and Firefox, and spot-check in real Safari.
- **High contrast and forced colours.**
  - Next time: emulate `forced-colors: active` and `prefers-contrast: more` in Playwright, and recheck the dividers that were removed. Rows and cards that now rely on spacing and washes need a visible boundary in forced-colours mode.
- **States missing from the screenshots:** a populated native Recent list (NATIVE-V2), multi-page Templates (TOOLS-V13), Batch running and results (TOOLS-V26 to V31), the Transform and Inspect panels open (DATA-V37 to V39), and keyboard-opened menus. These were verified in code only.
  - Next time: add seeded fixtures and scripted states to the capture run.
- **Post-capture fixes** (DATA-V16, DATA-V41, TOOLS-V15, SYSTEM-V2, and the SYSTEM-V13 PDF rail): recapture the affected screens.
