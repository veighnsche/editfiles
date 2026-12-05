#set page(margin: 2.2cm)
#set text(font: "New Computer Modern", size: 10pt)
#set par(justify: true)

#let brand = [NORTHWIND #text(fill: rgb("#5d686f"))[STUDIO]]

#align(right)[#brand]
#v(0.4em)
#line(length: 100%, stroke: 1.2pt)
#v(0.8em)

#text(size: 26pt, weight: 500)[Invoice]
#v(0.1em)
#text(fill: rgb("#5d686f"))[For brand identity and design services]
#v(1.2em)

#grid(
  columns: (1fr, 1fr),
  gutter: 2em,
  [
    #text(size: 8pt, fill: rgb("#5d686f"))[Billed to]
    #text(weight: 500)[Acme Corporation] \
    1200 Market Street \
    San Francisco, CA 94102
  ],
  [
    #text(size: 8pt, fill: rgb("#5d686f"))[Project]
    #text(weight: 500)[Brand identity] \
    Project 24-118 \
    Due April 14, 2026
  ],
)
#v(1.4em)

#table(
  columns: (1fr, auto, auto, auto),
  align: (left, right, right, right),
  stroke: none,
  table.header(
    [#text(size: 8pt, fill: rgb("#5d686f"))[Description]],
    [#text(size: 8pt, fill: rgb("#5d686f"))[Qty]],
    [#text(size: 8pt, fill: rgb("#5d686f"))[Rate]],
    [#text(size: 8pt, fill: rgb("#5d686f"))[Amount]],
  ),
  [Discovery workshop], [2], [\$450.00], [\$900.00],
  [Logo system], [1], [\$1,800.00], [\$1,800.00],
  [Brand guidelines], [1], [\$1,200.00], [\$1,200.00],
  [Stationery design], [1], [\$380.00], [\$380.00],
)

#v(0.6em)
#align(right)[
  #text(size: 8pt, fill: rgb("#5d686f"))[Total due]
  #h(1em)
  #text(size: 16pt, weight: 500)[\$4,280.00]
]
#v(2em)
#line(length: 100%, stroke: 0.5pt)

#pagebreak()
#text(size: 8pt, fill: rgb("#5d686f"))[INVOICE #1042 · PAGE 2 OF 3]
#v(0.4em)
#line(length: 100%, stroke: 1.2pt)
#v(0.8em)
#text(size: 22pt, weight: 500)[Expenses]
#v(0.2em)
#text(fill: rgb("#5d686f"))[Reimbursable costs included with this invoice]
#v(1.2em)
#table(
  columns: (auto, 1fr, auto),
  align: (left, left, right),
  stroke: none,
  table.header(
    [#text(size: 8pt, fill: rgb("#5d686f"))[Date]],
    [#text(size: 8pt, fill: rgb("#5d686f"))[Description]],
    [#text(size: 8pt, fill: rgb("#5d686f"))[Amount]],
  ),
  [Mar 3], [Client workshop, room hire], [\$180.00],
  [Mar 5], [Print proofs and courier], [\$64.00],
  [Mar 9], [Stock photography licence], [\$240.00],
  [Mar 11], [Travel, client presentation], [\$96.00],
)
#v(1em)
#align(right)[
  #text(size: 8pt, fill: rgb("#5d686f"))[Expenses total]
  #h(1em)
  #text(size: 12pt, weight: 500)[\$580.00]
]

#pagebreak()
#text(size: 8pt, fill: rgb("#5d686f"))[INVOICE #1042 · PAGE 3 OF 3]
#v(0.4em)
#line(length: 100%, stroke: 1.2pt)
#v(0.8em)
#text(size: 22pt, weight: 500)[Terms]
#v(0.2em)
#text(fill: rgb("#5d686f"))[A short summary of how this project is billed]
#v(1em)
#text(weight: 500)[Payment]
Payment is due within 30 days of the invoice date. Please include the invoice number with your transfer.
#v(0.8em)
#text(weight: 500)[What is included]
- Discovery workshop and written summary
- Logo system, colour palette and type choices
- Brand guidelines in PDF and print-ready formats
#v(0.8em)
#text(weight: 500)[Changes]
Work outside the agreed scope is quoted before it starts. The original files remain the property of Northwind Studio until the invoice is paid in full.

#v(1.5em)
#line(length: 100%, stroke: 0.5pt)
#text(size: 8pt, fill: rgb("#5d686f"))[Generated for the EditFiles test fixture. No personal data.]
