# EditFiles — logo exploration

A first identity pass: generated concept drafts, then clean vector marks. The brief
changed during review: **no letterform as the logo**. The recommendation below follows
that constraint.

## Recommended: Edited Page

![Edited Page](recommendation.png)

- **Primary mark:** a single sheet cut by one blue edit stroke, with a warm amber fold.
- **App icon:** paper, amber and sapphire on graphite.
- **No letterform:** not an E, not a monogram.
- **Why it works:** it reads as a file and an edit at once, it is broader than text
  documents, and the silhouette plus blue diagonal still read at 16px.
- **Warm cue:** the amber fold is the one Office 2010 cue that survives small sizes
  without the full 2010 gloss.

Files: [`vector/mark-edited-page.svg`](vector/mark-edited-page.svg),
[`vector/app-icon-edited-page.svg`](vector/app-icon-edited-page.svg).
Ready-to-try icons: [`app-icons/EditedPage.icns`](app-icons/EditedPage.icns) and
[`app-icons/EditedPage.ico`](app-icons/EditedPage.ico).

Open **[`recommendation.html`](recommendation.html)** for the full recommendation sheet.

## Office 2010 study

We studied the Microsoft Office 2010 four-pane mark and its glossy app tiles, then
made original EditFiles directions from the material language. See
**[`office-inspired/contact-sheet.png`](office-inspired/contact-sheet.png)**.

What we kept:

- warm enamel gradients and a thin light rim;
- one soft top highlight rather than a hard bevel;
- a color-coded square tile family with white paper glyphs;
- the idea of a suite that feels like a family.

What we rejected:

- the **Ribbon E** and **Paper E** — both are letterforms, so they are out;
- the **Folded window** — too close to the Office four-square composition;
- the **File shelf** — reads like a chart;
- full 2010 gloss inside the app — it fights the quiet paper/ink shell.

No Microsoft artwork is stored in this repository. The study only describes the
reference marks.

## Shortlist after the no-letter constraint

| Use | Direction | Why |
|---|---|---|
| Primary mark + app icon | **Edited Page** | Page + edit stroke. No letter. Reads at 16px. |
| Workspace system | **Suite tiles** | One color-coded tile per workspace, symbolic glyphs, no letters. |
| Secondary illustration | **Selected line** | A page with a selected line and I-beam for empty states and docs. |
| Alternate | **Stacked pages** | Three documents and a stroke; better at 64px than 16px. |
| Not using | **E / Ribbon E / Paper E** | Letterform logos are excluded. |
| Not using | **Folded window** | Too close to the Office 2010 mark. |
| Not using | **File shelf** | Too chart-like. |

## Files

```
branding/
  recommendation.png       recommended direction, 1600 × 2400
  recommendation.html      live recommendation sheet
  contact-sheet.png        first exploration overview
  contact-sheet.html       live exploration overview
  logos/                   six generated raster concepts (exploration only)
  office-inspired/         four original Office 2010-inspired studies
  vector/                  SVG masters, 512 grid, transparent background
    mark-edited-page.svg         recommended mark
    app-icon-edited-page.svg     recommended app icon
    mark-selected-line.svg       secondary illustration
    mark-stacked-pages.svg
    mark-stacked-pages-solid.svg
    mark-selection-box.svg
    mark-file-shelf.svg
    mark-e-monogram*.svg         archived: no longer recommended
    app-icon-e-monogram.svg      archived: no longer recommended
    app-icon-selected-line.svg
  png/                     1024 and 256 px renders, plus 16/32 px tests
  app-icons/               EditedPage.icns/.ico plus earlier candidates
  fonts/                   Source Sans 3 / Source Serif 4 for the live sheets
```

App icon SVGs use a 1024 canvas with an 824px graphite tile, leaving the macOS safe
area. The `.icns` and `.ico` files are ready to try; the app's current icons have
**not** been replaced.

## Palette

| Token | Hex |
|---|---|
| Paper | `#F5F2EC` |
| Ink | `#1C1C1E` |
| Action blue | `#2F74BD` |
| Amber | `#F3A81B` |
| Copper | `#D75B1F` |
| Graphite | `#14181B` |

Source Sans 3 and Source Serif 4 are used under the SIL Open Font License; see
`../THIRD_PARTY_NOTICES.md`.

## What to refine next

1. Redraw the Edited Page mark at 16/24/32px optical sizes.
2. Set the “EditFiles” wordmark in Source Sans 3 or Source Serif 4 and make a
   horizontal lockup. The wordmark is type; the logo mark remains non-letter.
3. Build the seven workspace tiles on one grid, flat in-app.
4. Produce the full macOS `.icns`, Windows `.ico`, favicon and monochrome variants.
5. Replace `apps/desktop/src-tauri/icons/` only after the direction is approved.

The generated drafts in `logos/` are for choosing a direction; the SVGs are the
production candidates.
