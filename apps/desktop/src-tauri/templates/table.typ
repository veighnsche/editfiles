// EditFiles table template (Convert to PDF, docs/REDESIGN.md 9.3).
// Reads data.json from the project root: { title, header, columns, numeric, rows, landscape }.
#let data = json("data.json")

#let ink = rgb("#1c1c1e")
#let muted = rgb("#6e6e73")
#let rule = rgb("#d8d8dd")
#let band = rgb("#f4f4f6")

#set page(
  paper: "a4",
  flipped: data.landscape,
  margin: (x: 1.4cm, top: 1.6cm, bottom: 1.6cm),
  footer: context align(right, text(size: 7.5pt, fill: muted)[#counter(page).display("1 of 1", both: true)]),
)
#set text(font: "Libertinus Serif", size: if data.columns.len() > 10 { 7pt } else { 8.5pt }, fill: ink)
#set par(justify: false)

#if data.title != "" {
  text(size: 13pt, weight: "bold", data.title)
  v(6pt)
}

#let count = data.columns.len()
#let side(index) = if data.numeric.at(index) { right } else { left }

#table(
  columns: (auto,) * count,
  stroke: (x, y) => (bottom: 0.4pt + rule),
  fill: (x, y) => if data.header and y == 0 { band } else { none },
  inset: (x: 4pt, y: 3pt),
  align: (x, y) => side(x) + top,
  ..if data.header {
    (table.header(..data.columns.map(name => text(weight: "bold", name))),)
  } else { () },
  ..data.rows.flatten(),
)
