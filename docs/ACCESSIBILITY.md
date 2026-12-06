# Accessibility

EditFiles targets **WCAG 2.1 Level AA**, the level referenced by EN 301 549 for
web content. The web/PWA build is also checked against WCAG 2.2 AA where the
automated rules can evaluate it. This is an engineering target, not a legal
conformance certificate.

## What is implemented

- Keyboard access to the desk, dock, windows, file pickers, menus, dialogs,
  PDF controls, table cells, text editor and image tools.
- A visible “Skip to open windows” link.
- Native modal dialogs for Help, Wallpaper and workspace restore; focus is
  contained while they are open and returns on close.
- The command palette traps Tab/Shift+Tab and makes the rest of the desk inert
  while open.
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
- Desktop shortcuts hide when a window would partially cover them. Show desktop
  restores them, and the dock/Files/command palette provide the same actions.

## Audit performed

Automated checks used **axe-core 4.14.1** with the tags `wcag2a`, `wcag2aa`,
`wcag21a`, `wcag21aa` and `wcag22aa` against:

- the desk in light and dark themes;
- Welcome, Files, Download, PDF, image, table and text windows;
- PDF find bar, PDF thumbnail rail, context menus and command palette;
- Help, Wallpaper and Restore workspace dialogs;
- the single-writer lock screen;
- the public `/download` page in light and dark themes;
- a 320 × 800 reflow frame with a PDF window open.

The final runs returned no automated violations for those states under both
the WCAG 2.1 A/AA rules referenced by EN 301 549 and the additional WCAG 2.2 AA
rules.

Manual keyboard checks covered:

- skip link and focus target;
- command palette focus trap and Escape;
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
