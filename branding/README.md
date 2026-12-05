# EditFiles — logo exploration

A first identity pass: generated concept drafts, then folds-first studies. The brief
changed during review: **no letterform as the logo**, and **the folded paper is the
identity, not a detail to simplify away**.

## Selected mark: Diamond Fold

![Diamond Fold](diamond-fold/contact-sheet.png)

One sheet folded into a diamond window: four thick curled corners, a central opening,
blue and amber on the folded undersides, no four-square Office grid and no letterform.

- The **fold render** is the master. It is not a flattened vector.
- The **app icon** puts the same folded object on the graphite tile.
- The **16/32/48px cut** keeps the four folded planes and the diamond opening; it is a
  pixel translation, not a different logo.
- The curls, undersides and cast shadows stay in every size from 64px up.

Open **[`diamond-fold/contact-sheet.png`](diamond-fold/contact-sheet.png)** or
[`diamond-fold/contact-sheet.html`](diamond-fold/contact-sheet.html).

Assets:

- Master render: [`diamond-fold/mark-paper-1024.png`](diamond-fold/mark-paper-1024.png)
- App icon: [`diamond-fold/app-icon-macos-1024.png`](diamond-fold/app-icon-macos-1024.png)
- Small cut: [`vector/app-icon-diamond-fold-small.svg`](vector/app-icon-diamond-fold-small.svg)
- macOS: [`app-icons/DiamondFold.icns`](app-icons/DiamondFold.icns)
- Windows: [`app-icons/DiamondFold.ico`](app-icons/DiamondFold.ico)

## Folds-first studies

The round that led to Diamond Fold kept the curls in every direction:

- **Diamond Fold** — selected: one sheet, diamond composition, large curls.
- **Curled Window** — direct evolution of the original four-panel fold.
- **Fortune Window** — one sheet with all four corners folded inward.
- **Pinwheel Stack** — four offset folded panels.

Open **[`folding/contact-sheet.png`](folding/contact-sheet.png)**.

## Tabled: Diagonal Mullion

The diagonal mullion was rejected because it simplified the folds into a frame and a
line. It remains in the files for history, but it is **not** the current direction.

## Alternate: Folded window, 2026

An earlier single-sheet four-pane window with offset mullions and a matte paper fold.
It is the calmer alternate if the diamond feels too sculptural.

Open **[`folded-window-2026/contact-sheet.png`](folded-window-2026/contact-sheet.png)**.

## Exploration: continuous fold, iteration 02

The continuous-ribbon round, including the diagonal mullion, lap joint, peeled end and
architectural frame. Kept for history; it is not selected.

Open **[`continuous-fold/contact-sheet.png`](continuous-fold/contact-sheet.png)**.

## Alternate: Edited Page

A quiet page-plus-edit-stroke mark. Useful as a secondary illustration, especially in
empty states and documentation.

Open **[`recommendation.png`](recommendation.png)**.

## Office 2010 study

We studied the Microsoft Office 2010 four-pane mark and its glossy app tiles, then made
original directions from the material language. The folds-first round is the result we
kept; the Office four-square composition and gloss are not used.

No Microsoft artwork is stored in this repository.

## Shortlist

| Use | Direction | Why |
|---|---|---|
| Selected mark + app icon | **Diamond Fold** | Folds fully preserved, no letter, no Office grid. |
| Alternate | **Curled Window** | Closest to the original four-panel fold. |
| Alternate | **Fortune Window** | Most origami; busiest at small sizes. |
| Alternate | **Folded window 2026** | Calmer four-pane window; less sculptural. |
| Secondary | **Edited Page** | Page + edit stroke for empty states. |
| Tabled | **Diagonal Mullion** | Removed too much of the folding. |
| Not using | **E / Ribbon E / Paper E** | Letterform logos are excluded. |

## Files

```
branding/
  diamond-fold/            selected mark, app icon, size cuts, contact sheet
  folding/                 folds-first round (original + four directions)
  folded-window-2026/      four-pane 2026 window studies
  continuous-fold/         ribbon-frame iteration 02
  office-inspired/         four Office 2010 material studies
  logos/                   first generated concept drafts
  vector/                  SVG assets: marks, small cuts, earlier ideas
  png/                     renders, paper/graphite previews, size tests
  app-icons/               DiamondFold.icns/.ico plus earlier icon candidates
  fonts/                   Source Sans 3 / Source Serif 4 for the live sheets
```

## Palette

| Token | Hex |
|---|---|
| Paper | `#F5F2EC` |
| Ink | `#1C1C1E` |
| Sapphire | `#2F74BD` |
| Amber | `#E8A23A` |
| Amber shadow | `#D9781F` |
| Graphite | `#14181B` |

Source Sans 3 and Source Serif 4 are used under the SIL Open Font License; see
`../THIRD_PARTY_NOTICES.md`.

## What to refine next

1. Set the “EditFiles” wordmark beside Diamond Fold and make a horizontal lockup.
2. Test the 16/32/48px cut in the actual macOS Dock and Windows taskbar.
3. Produce a one-colour paper-sculpture variant for stamps and engraving.
4. Replace `apps/desktop/src-tauri/icons/` only after the wordmark is settled.

The folds are the identity; do not flatten them to make a vector.
