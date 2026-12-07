# Window shell

Status: implemented in `apps/desktop`. macOS is the human-test build; Windows and Linux
are configured from the same source and gated by their own test passes.

## The idea

One 44px bar is both the title bar and the main toolbar. The platform keeps its own window
controls; the app uses the rest of the bar for sections, the open document name and global
actions.

This is not a fake Windows title bar on macOS, and it is not traffic lights drawn in CSS on
Windows. Native where the platform has a strong convention, shared where it does not.

```
macOS    ● ● ●   File  PDF  View  Help   [PDF] Invoice-March.pdf  Edited ⌄      Undo Redo  Help  Search ⌘K
Windows          File  PDF  View  Help   [PDF] Invoice-March.pdf  Edited ⌄      Undo Redo  Help  Search Ctrl K   —  □  ✕
Linux            File  PDF  View  Help   [PDF] Invoice-March.pdf  Edited ⌄      Undo Redo  Help  Search Ctrl K   —  □  ✕
```

The second tab is the workspace's name: PDF, Image, Video & audio, Spreadsheet, Text,
Document, Font, Archive, Batch or Templates (`WORKSPACE_NAMES` in `lib/vocabulary.ts`).

The bar never wraps and never scrolls. The section tabs always start in the same place, in
every window and on every platform. The document name follows them as a muted title, never
as a chip that pushes the tabs around. It is also the title menu (Rename…, Show in Finder,
Copy path, Revert to Original), and "Edited" follows it while there are unsaved edits. When
space gets tight, the search label goes first, then the document name. The File panel opens
below the bar so the window controls stay reachable. Appearance lives in Settings (⌘,), not
in the bar.

## Each document gets its own window

The Home window is the app home. Opening a file does not replace Home or reuse
the current document; it creates a new top-level window with its own shell, page rail, history,
undo stack and File panel. This is the Office model: one document, one window, one app.

- Opening a file that is already open focuses its existing window instead of making a duplicate.
- The macOS menu bar routes its commands to the focused window, not to every open window.
- The Window menu lists every open document by its native title.
- Closing a document closes that window. Home stays available for the next file (⇧⌘H).
- New document windows use the same shell and the same platform chrome as the home window.

## Why one bar

- The previous four-row shell repeated the same information: the native title, an in-app
  brand row, tabs, and a command bar. Two of those rows were doing the same job.
- A single bar keeps the window title, the file name, the sections and the global actions in
  one predictable place.
- It is the same geometry on all three platforms, so the product looks like one product while
  the controls still feel native.

## Platform matrix

| | macOS 13+ | Windows 10/11 | Linux |
|---|---|---|---|
| Window frame | Native, `titleBarStyle: Overlay`, hidden title | Frameless, `decorations: false` | Frameless, `decorations: false` |
| Window controls | Native traffic lights at 20, 24 | Custom, right, 46 × 44, close-red hover | Custom, right, 30 × 30, 4px radius |
| Menus | System menu bar | In-window File / PDF / View / Help | In-window File / PDF / View / Help |
| Primary shortcut | ⌘ | Ctrl | Ctrl |
| Double-click bar | Zoom | Maximize / restore | Maximize / restore |
| Full screen | Native green button and View menu | F11 | F11 |
| Shadow / corners | Native | `shadow: true` (Win11 rounds; 1px frame) | Compositor-dependent |
| Resize | Native | Tauri/tao edge hit test | Tauri/tao edge hit test; verify GNOME and KDE |

### macOS

- Real traffic lights. The shell reserves 80px at the left and never draws its own window buttons.
- No in-window app name on any platform. The menu bar, Dock or taskbar already names the app,
  so the space after the traffic lights goes straight to the sections.
- `hiddenTitle` removes the duplicate title bar; the file name moves into the shell.
- The app menu, File, Edit, View, Window and Help live in the system menu bar, where macOS
  users expect them. The in-window File / PDF / View / Help are sections, not a second menu bar.
- Closing a document closes its window; Home (⇧⌘H) opens the next one.
- The File panel starts below the shell; the traffic lights stay visible and clickable.

### Windows

- Frameless with custom caption buttons on the right. Buttons are 46 × 52, the Windows 11 hit
  size, with a square hover and the standard close red.
- The window is draggable from every non-interactive part of the bar; double-click maximizes.
- `shadow: true` gives the undecorated window a drop shadow and, on Windows 11, rounded corners.
- No native menu bar. File / PDF / View / Help stay in the shell, and Ctrl shortcuts are handled
  in the webview.
- Known tradeoff: custom maximize buttons do not open the Windows 11 Snap Layouts flyout.
  Aero Snap by dragging the bar still works because Tauri starts a native drag.

### Linux

- Frameless with compact caption buttons on the right, close red on hover.
- The same bar, tabs and shortcuts as Windows. Ctrl is the modifier.
- Window resizing is delegated to Tauri/tao. Test on GNOME and KDE, X11 and Wayland, before
  treating Linux as supported. Button order follows this app, not every desktop's theme.

## Geometry

- Shell height: 44px.
- macOS traffic-light inset: 80px (lights at 20, 24: 8px lower than the centered position).
- Actions: 30 × 30 icon buttons; search is 30px high; tabs use the full height.
- Window controls: Windows 46 × 52; Linux 30 × 30 with a 4px radius.
- Footer stays: page, file size, offline, zoom.
- Borders: 1px `border-subtle`. No shadow on the resting shell; shadows only on floating layers.
- Radii and colours come from `tokens.css`; the only new primitive is the platform close red.

## States

- **Home:** File / Home / Help. The app has no in-window wordmark on any platform; the menu
  bar, Dock or taskbar carries the app identity.
- **File open:** File / \<workspace\> / View / Help, then the document name as a title menu with
  a bare file glyph and "Edited" while there are unsaved edits, then undo/redo, help, search.
  There is no back button; the document has its own window. The close button shows the
  standard dot while edits are unsaved.
- **File panel:** the shell stays; File is the active section; the panel covers the content below it.
- **Maximized:** the middle caption glyph becomes Restore.
- **Full screen:** the traffic-light inset and caption buttons collapse; the toolbar remains.
- **Inactive window:** title text dims; controls keep their platform behaviour.
- **Narrow:** the search label hides, then the document name. Under 560px the
  secondary tabs and search hide; the desktop minimum is 1000px, so this is a fallback.

## What the shell deliberately does not do

- No drawn macOS traffic lights on Windows or Linux, and no drawn Windows buttons on macOS.
- No second in-app brand row and no second command bar.
- No Mica, acrylic, vibrancy or translucent chrome. Solid surfaces only.
- No custom resize handles yet. Tauri/tao owns edge resizing; Linux needs a real test pass.
- No fake title text in the shell when the native title already carries it.

## System integration roadmap

The window chrome is only part of the system shell. These are the next shell-level pieces,
in order:

1. Single instance: opening a second file focuses the existing window.
2. File associations and Open With for the first supported formats.
3. Drag a file onto the window; the drop target is the whole content area, not the shell.
4. Recent files in the macOS Dock menu and the Windows jump list.
5. Window size, position and maximized state restored from SQLite.
6. Menu items enabled/disabled against the current document, including real Undo/Redo state.
   (Done: the menu bar follows the focused window's capability record. Undo and Redo don't
   yet name the image or video step there; the workspace rail does.)
7. Native open/save/print dialogs and real file I/O.
8. Signed and notarized builds; Windows installer and WebView2 bootstrapper.

## Files

- `apps/desktop/src-tauri/tauri.conf.json` — frameless base window for Windows/Linux.
- `apps/desktop/src-tauri/tauri.macos.conf.json` — overlay title bar, native traffic lights.
- `apps/desktop/src-tauri/src/lib.rs` — macOS menu, platform name command and window-per-document command.
- `apps/desktop/src/lib/ShellBar.svelte` — the shell itself.
- `apps/desktop/src/lib/app.css` — shell geometry and platform control styles.
- `apps/desktop/src/lib/tokens.css` — shell metrics and the close-red token.
- `apps/desktop/src-tauri/capabilities/default.json` — window control permissions.
