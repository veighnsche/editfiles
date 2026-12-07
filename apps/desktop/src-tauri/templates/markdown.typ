// EditFiles Markdown template (Convert to PDF, docs/REDESIGN.md 9.4).
// Reads data.json from the project root: { title, body }, where body is Typst markup that
// core-text made from the Markdown (every sign in the text escaped).
#let data = json("data.json")

#let ink = rgb("#1c1c1e")
#let muted = rgb("#6e6e73")
#let rule = rgb("#d8d8dd")
#let band = rgb("#f4f4f6")

#set document(title: data.title)
#set page(
  paper: "a4",
  margin: (x: 2.2cm, top: 2.2cm, bottom: 2.2cm),
  footer: context align(right, text(size: 8pt, fill: muted)[#counter(page).display("1 of 1", both: true)]),
)
#set text(font: "Libertinus Serif", size: 11pt, fill: ink)
#set par(justify: false, leading: 0.7em)
#show heading: set block(above: 1.3em, below: 0.7em)
#show heading.where(level: 1): set text(size: 20pt)
#show heading.where(level: 2): set text(size: 15pt)
#show raw: set text(font: ("DejaVu Sans Mono", "Libertinus Serif"), size: 9pt)
#show raw.where(block: true): block.with(fill: band, inset: 8pt, radius: 4pt, width: 100%)
#show link: set text(fill: rgb("#0b5cad"))
#show quote.where(block: true): it => block(inset: (left: 10pt), stroke: (left: 2pt + rule), text(fill: muted, it.body))
#set table(stroke: 0.5pt + rule, inset: 6pt)

#eval(data.body, mode: "markup")
