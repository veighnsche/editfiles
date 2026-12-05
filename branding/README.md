# EditFiles — logo exploration

A first identity pass: generated concept drafts, then clean vector marks. The brief
changed during review: **no letterform as the logo**. The recommendation below follows
that constraint.

## Current direction: folds first

You liked the folded-window study; the Diagonal Mullion removed too much of the
folding, so it is tabled. The current round keeps thick curls, overlapping corners
and visible undersides, and changes only the composition.

- **Diamond Fold** — recommended: one sheet folded into a diamond frame with large
  curls, blue and amber undersides. Keeps the folds and breaks the Office grid.
- **Curled Window** — direct evolution of your original: four panels, deep curls,
  one blue panel. Closest to the reference, but still four-square.
- **Fortune Window** — most origami: one sheet with all four corners folded inward.
- **Pinwheel Stack** — most layered: four offset folded panels.

Open **[`folding/contact-sheet.png`](folding/contact-sheet.png)**. No vector pass until
the fold language is chosen; vectorizing too early is what flattened it last time.

## Tabled: Diagonal Mullion

The diagonal was rejected because it simplified the folds into a frame and a line.
It remains in the files for history, but it is **not** the current direction.

## Tabled: Diagonal Mullion

The continuous fold with one diagonal mullion is now the selected direction.

- A single folded paper frame with a top-right lap.
- A diagonal mullion, sapphire above the midpoint and amber below.
- No letterform, no Office four-square, no gloss.
- A dedicated 16px cut with a thicker mullion and no fold detail.
- App icon on the graphite tile, with the dark opening reading as a window.

![Diagonal Mullion](diagonal-mullion.png)

Open **[`diagonal-mullion.html`](diagonal-mullion.html)** for the production sheet.

- Master: [`vector/mark-diagonal-mullion.svg`](vector/mark-diagonal-mullion.svg)
- App icon: [`vector/app-icon-diagonal-mullion.svg`](vector/app-icon-diagonal-mullion.svg)
- Small cuts: [`vector/mark-diagonal-mullion-small.svg`](vector/mark-diagonal-mullion-small.svg),
  [`vector/app-icon-diagonal-mullion-small.svg`](vector/app-icon-diagonal-mullion-small.svg)
- macOS: [`app-icons/DiagonalMullion.icns`](app-icons/DiagonalMullion.icns)
- Windows: [`app-icons/DiagonalMullion.ico`](app-icons/DiagonalMullion.ico)

## Alternate: Folded window, 2026

The folded-window idea is back as the lead, modernised rather than reproduced.

- **One object:** a single rounded paper sheet, not four separate Office-like tiles.
- **Offset grid:** mullions at 55% and 45%, so the window is asymmetric.
- **Matte paper:** no chrome, bevel or 2010 enamel gloss.
- **One fold, two colors:** a pale amber corner fold, one sapphire blue pane.

Primary vector: [`vector/mark-window-2026-open.svg`](vector/mark-window-2026-open.svg)
· icon: [`vector/app-icon-window-2026-open.svg`](vector/app-icon-window-2026-open.svg)
· ready-to-try: [`app-icons/Window2026.icns`](app-icons/Window2026.icns),
[`app-icons/Window2026.ico`](app-icons/Window2026.ico).

Open **[`folded-window-2026/contact-sheet.png`](folded-window-2026/contact-sheet.png)**
for the four 2026 studies and the vector. The **Continuous Fold** in that sheet is the
more differentiated alternate if the window still feels too close to Office.

## Exploration: continuous fold, iteration 02

The continuous-fold idea got a second round. The goal was to stop it reading as an O.

- **Diagonal Mullion** — one paper frame, one diagonal mullion, blue above and amber
  below. It reads as a window, not a ring. **Recommended.**
- **Architectural Frame** — wide blue jamb, amber jamb, paper lintel and sill. The
  calmer alternate; it edges toward a folder icon.
- **Lap Joint** — elegant, but still ring-adjacent.
- **Peeled End** — tactile, but the detail disappears below 32px.
- **Four-Pane Fold** — strong, but too close to Office.

Open **[`continuous-fold/contact-sheet.png`](continuous-fold/contact-sheet.png)** for
the five studies, both app-icon tests and the notes.

Vector status: the first flat SVG ring lost the fold, so the AI studies are the master
for now. The next pass needs one controlled paper shadow and a dedicated 16px cut, not
a flat outline. Do not ship the flat vector sketches yet.

## Alternate: Edited Page

![Edited Page](recommendation.png)

- **Alternate mark:** a single sheet cut by one blue edit stroke, with a warm amber fold.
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
- the original **Folded Window 2010** study — too close in its four-tile form; the 2026 Open Pane rebuild is the exception;
- the **File shelf** — reads like a chart;
- full 2010 gloss inside the app — it fights the quiet paper/ink shell.

No Microsoft artwork is stored in this repository. The study only describes the
reference marks.

## Shortlist after the no-letter constraint

| Use | Direction | Why |
|---|---|---|
| Primary mark + app icon | **Open Pane 2026** | Folded paper window, offset grid, one blue pane. No letter. |
| Alternate | **Edited Page** | Page + edit stroke; quieter, more generic. |
| Workspace system | **Suite tiles** | One color-coded tile per workspace, symbolic glyphs, no letters. |
| Secondary illustration | **Selected line** | A page with a selected line and I-beam for empty states and docs. |
| Alternate | **Continuous Fold** | One ribbon frame; most differentiated, less window-like. |
| Not using | **E / Ribbon E / Paper E** | Letterform logos are excluded. |
| Not using | **2010 Folded Window** | The original four-tile form is too close; the 2026 Open Pane rebuild replaces it. |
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
  folded-window-2026/      four 2026 studies + vector contact sheet
  vector/                  SVG masters, 512 grid, transparent background
    mark-window-2026-open.svg    primary 2026 mark
    app-icon-window-2026-open.svg
    mark-edited-page.svg         alternate mark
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
  app-icons/               Window2026.icns/.ico, EditedPage.icns/.ico and earlier candidates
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

1. Tune the Open Pane mark at 16/24/32px and decide whether to peel the pane fully open.
2. Set the “EditFiles” wordmark in Source Sans 3 or Source Serif 4 and make a
   horizontal lockup. The wordmark is type; the logo mark remains non-letter.
3. Build the seven workspace tiles on one grid, flat in-app.
4. Produce the full macOS `.icns`, Windows `.ico`, favicon and monochrome variants.
5. Replace `apps/desktop/src-tauri/icons/` only after the direction is approved.

The generated drafts in `logos/` are for choosing a direction; the SVGs are the
production candidates.
