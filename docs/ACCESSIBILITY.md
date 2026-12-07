# Accessibility

EditFiles targets **WCAG 2.1 Level AA**, the level referenced by EN 301 549 for
web content. The web/PWA build is also checked against WCAG 2.2 AA where the
automated rules can evaluate it. This is an engineering target, not a legal
conformance certificate.

## What is implemented

- Keyboard access to the desk, dock, windows, file pickers, menus, dialogs,
  PDF controls, table cells, text editor and image tools. Spreadsheet cells move
  with Enter, Tab and the arrow keys; Escape cancels a cell's edit.
- Find (⌘F) in PDF, spreadsheet and text windows, with the match count
  announced in a status region.
- Archive entries are a multi-select listbox: arrow keys and ⌘A select, Enter
  opens the selected file, Escape clears the selection.
- A visible “Skip to open windows” link.
- Native modal dialogs for Help, Wallpaper and workspace restore; focus is
  contained while they are open and returns on close.
- The command palette is a labelled combobox/listbox, traps Tab/Shift+Tab,
  makes the rest of the desk inert while open, and returns focus to the control
  that opened it (or to the window area) when dismissed.
- Keyboard alternatives to dragging:
  - focus a window title bar and use arrow keys to move it;
  - use Shift+Arrow keys to resize it;
  - focus a desktop file icon and use Shift+Arrow keys to reposition it.
- Visible focus indicators on buttons, links, inputs, scrollable canvases and
  the focused window title bar.
- Decorative SVGs are hidden from assistive technology; controls have labels.
- PDF thumbnails use the page aspect ratio, have accessible names, and show a
  non-color selected checkmark.
- Status messages use `role="status"` or `aria-live`; motion respects
  `prefers-reduced-motion`.
- Reflow works at 320 CSS pixels without page-level horizontal scrolling.
  PDF pages and large images intentionally scroll in two dimensions, which is
  the WCAG reflow exception for content requiring two-dimensional layout.
- Desktop shortcuts hide when a window would partially cover them. Sponsors do
  the same. Show desktop restores them, and the dock/Files/command palette
  provide the same actions.
- Minimized dock entries use italic labels rather than reduced opacity, so
  their text keeps AA contrast.
- At 320 CSS pixels, WCAG 1.4.12 text spacing (line height 1.5, letter spacing
  0.12em, word spacing 0.16em) introduces no page-level horizontal scrolling.

## Audit performed

### Redesign pass (Phase F)

After the UX redesign (`docs/REDESIGN.md`), axe-core with the same tags was run
on every changed window, one window at a time, in the dark and light themes:
Files, PDF, spreadsheet, text, image, video & audio, archive, document, font
and Batch (chooser, setup with Add from Files, and results).

It found and fixed:

- archive list roles on the scroll container rather than the list
  (`aria-required-children`, `aria-required-parent`, `list`);
- the "Show examples" link inside the Files listbox (`aria-required-children`);
- Batch's underlined text links at 3.7:1 on the dark surface;
- the ⌘K hint on the dock's Search button at 2.9:1 in the light theme.

The final runs show no violations other than Target Size (Minimum), which is
WCAG 2.2 only. Two cases remain:

- the close button of a window partly covered by another (see Known limits);
- the 8 px In and Out handles on the video timeline. These are covered by the
  equivalent-control exception: the I and O keys and the In and Out fields set
  the same points.

At 390 × 844 the page has no horizontal scrolling and every window fits the
width. The spreadsheet grid scrolls inside its own region (two-dimensional
content).

### Earlier full audit

Automated checks used **axe-core 4.14.1** with the tags `wcag2a`, `wcag2aa`,
`wcag21a`, `wcag21aa` and `wcag22aa` against:

- the desk in light and dark themes;
- Welcome, Files, Download, PDF, image, spreadsheet, text, document, archive,
  media, font, generator and batch windows;
- PDF find bar, PDF thumbnail rail, context menus and command palette;
- Help, Wallpaper and Restore workspace dialogs;
- the single-writer lock screen;
- the public `/download` page in light and dark themes;
- a 320 × 800 reflow frame with a PDF window open, with and without text
  spacing overrides.

The final runs returned no automated violations under the WCAG 2.1 A/AA rules
referenced by EN 301 549. The additional WCAG 2.2 A/AA run is also clean except
for Target Size (Minimum) on a control in a window that another window partially
covers. Focusing that window raises it and makes the control fully visible; the
criterion is evaluated against the resting overlap, not the focused state.

Manual keyboard checks covered:

- skip link and focus target;
- command palette focus trap, Escape and focus return;
- dialog focus containment;
- PDF find and print shortcuts;
- window move/resize shortcuts;
- desktop icon move shortcuts;
- keyboard focus visibility when a window was previously behind another.

Lighthouse reported 1.0 for Accessibility, Best Practices and SEO on `/desk`
and `/download`.

## Known limits

- Desktop shortcut and window placement is spatial. The dock, Files page and
  command palette provide equivalent actions, and keyboard movement is
  available, but the layout itself is not a linear document.
- Windows overlap. A close or window-control target on a background window can
  be partly covered by the window in front, which WCAG 2.2 Target Size
  (Minimum) flags. Any focus inside that window raises it immediately, so the
  control becomes fully visible before use. Overlapping windows are essential
  to the desktop model; WCAG 2.1 AA, the EN 301 549 reference, does not include
  Target Size.
- PDF pages and large images can require two-dimensional scrolling. This is
  the WCAG 1.4.10 exception, not a missing reflow rule.
- Automated checks cannot prove screen-reader quality. A release audit should
  still include VoiceOver on macOS, NVDA on Windows and a browser zoom pass at
  200%.
- The native Tauri application uses operating-system window chrome and native
  menus; this document covers the browser/PWA interface.

## Re-running axe

`axe-core` is kept as a dev dependency. Start the app, inject
`apps/desktop/node_modules/axe-core/axe.min.js` into the running page (or serve it through
Vite), then run:

```js
axe.run(document, {
  runOnly: {
    type: "tag",
    values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
  },
});
```

Audit the states listed above, in both themes.
