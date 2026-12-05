# EditFiles — logo exploration

A first identity pass: six generated concept drafts, then five marks redrawn as clean
vectors. Everything uses the app's existing paper / ink / blue palette.

Open **[`contact-sheet.png`](contact-sheet.png)** for the overview, or
[`contact-sheet.html`](contact-sheet.html) in a browser.


## Office 2010 study

We also studied the Microsoft Office 2010 four-pane mark and its glossy app tiles,
then made original EditFiles directions from the material language. See
**[`office-inspired/contact-sheet.png`](office-inspired/contact-sheet.png)**.

- The **Ribbon E** is the strongest expressive mark: warm enamel, sharp folds, one
  sapphire accent. It is original geometry, not the Office mark.
- The **Suite tiles** are the strongest system: one tile per workspace, color-coded,
  with white paper glyphs.
- The **Folded window** study is deliberately marked *too close to the reference*; do
  not take it forward as-is.
- No Microsoft artwork is stored in this repository. The study only describes the
  reference marks.

**Recommended hybrid:** Ribbon E for the brand and app icon; Suite tiles for the
website, docs and workspace identity; keep the flat paper/ink/blue system inside the
working UI.

## The shortlist

| Use | Direction | Why |
|---|---|---|
| App icon, favicon, tiny sizes | **Paper E** | A strong letterform first, a folded page second. Still reads at 16px. |
| Product mark, docs, social | **Selected line** | A page with one blue selected line and an I-beam. Says “edit” without a cursor cliché. |
| Warmer / more physical alternate | **Solid stack** | Three documents and a pen stroke. Better at 64px than 16px. |
| Secondary graphic | **File shelf** | Seven tabs for seven workspaces. Do not use as the app icon. |
| Exploratory | **Selection box** | The clearest “editing” signal, but too busy below 24px. |

**Recommended pairing:** Paper E as the app icon and small-size mark; Selected line as
the product mark in the app, site and documentation. They share the same page fold,
blue accent and stroke weight, so they can live in one system.

## Files

```
branding/
  contact-sheet.png        overview image, 1600 × 3520
  contact-sheet.html       live overview
  logos/                   six generated raster concepts (exploration only)
  vector/                  SVG masters, 512 grid, transparent background
    mark-selected-line.svg
    mark-selected-line-mono.svg
    mark-e-monogram.svg
    mark-e-monogram-mono.svg
    mark-e-monogram-reverse.svg
    mark-stacked-pages.svg
    mark-stacked-pages-solid.svg
    mark-selection-box.svg
    mark-file-shelf.svg
    app-icon-e-monogram.svg
    app-icon-selected-line.svg
  png/                     1024 and 256 px renders, plus 16/32 px tests
  app-icons/               PaperE.icns / .ico and SelectedLine.icns / .ico
  fonts/                   Source Sans 3 / Source Serif 4 for the live sheet
```

App icon SVGs use a 1024 canvas with an 824 px graphite tile, leaving the macOS safe
area. The `.icns` and `.ico` files are ready to try; the app's current icons have
**not** been replaced.

## Palette

| Token | Hex |
|---|---|
| Paper | `#F5F2EC` |
| Ink | `#1C1C1E` |
| Action blue | `#2F74BD` |
| Graphite | `#14181B` |
| Warm grey | `#B9B5AA` |

Source Sans 3 and Source Serif 4 are used under the SIL Open Font License; see
`../THIRD_PARTY_NOTICES.md`.

## What to refine next

1. Pick a direction (or mix the E icon with the selected-line product mark).
2. Set the wordmark in Source Serif 4 or Source Sans 3 and make a horizontal lockup.
3. Tune the chosen icon at 16, 32, 48 and 128 px, then produce the full iconset.
4. Add light/dark and one-colour versions; test on paper, graphite and photography.
5. Replace `apps/desktop/src-tauri/icons/` only after the direction is approved.

The generated drafts in `logos/` are for choosing a direction; the SVGs are the
production candidates.
