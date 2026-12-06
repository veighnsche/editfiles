// EditFiles generator template.
// Reads data.json from the project root; the Rust engine writes it per preview.
#let data = json("data.json")

#let ink = rgb("#1c1c1e")
#let muted = rgb("#6e6e73")
#let rule = rgb("#d8d8dd")
#let accent = rgb("#2f6fed")

#let field(key, fallback) = if key in data and data.at(key) != none { data.at(key) } else { fallback }
#set page(paper: field("paper", "us-letter"), margin: (x: 0.85in, top: 0.7in, bottom: 0.7in))
#set text(font: "Libertinus Serif", size: 10pt, fill: ink)
#set par(leading: 0.65em)

#let commas(s) = {
  let chars = s.clusters()
  let out = ""
  for (i, c) in chars.enumerate() {
    if i > 0 and calc.rem(chars.len() - i, 3) == 0 { out = out + "," }
    out = out + c
  }
  out
}

#let money(value) = {
  let neg = value < 0
  let cents = calc.round(calc.abs(value) * 100)
  let whole = calc.floor(cents / 100)
  let frac = int(cents - whole * 100)
  let frac-text = if frac < 10 { "0" + str(frac) } else { str(frac) }
  let sign = if neg and cents > 0 { "−" } else { "" }
  sign + data.currency + commas(str(int(whole))) + "." + frac-text
}

#let section(title, body) = {
  text(size: 8pt, fill: muted, tracking: 0.1em, upper(title))
  v(4pt)
  body
  v(14pt)
}

#if data.kind == "document" [
  #let doc = data.document
  #if doc.title != "" [
    #text(size: 22pt, weight: "bold")[#doc.title]
    #v(12pt)
  ]
  #set par(justify: true, leading: 0.7em)
  #set text(size: 11pt)
  #for paragraph in doc.paragraphs [
    #par(paragraph)
    #v(0.6em)
  ]
] else if data.kind == "resume" [
  #let resume = data.resume
  #text(size: 26pt, weight: "bold")[#resume.name]
  #v(3pt)
  #text(size: 12pt, fill: muted)[#resume.role]
  #v(4pt)
  #text(size: 8.5pt, fill: muted)[
    #resume.email
    #if resume.phone != "" [ · #resume.phone]
    #if resume.location != "" [ · #resume.location]
  ]

  #v(14pt)
  #line(length: 100%, stroke: 0.6pt + rule)
  #v(14pt)

  #if resume.summary != "" [
    #section("Profile", text(size: 9.5pt)[#resume.summary])
  ]

  #if resume.experience.len() > 0 [
    #text(size: 8pt, fill: muted, tracking: 0.1em)[EXPERIENCE]
    #v(6pt)
    #for job in resume.experience [
      #grid(
        columns: (1fr, auto),
        align: (left, right),
        [*#job.role* — #job.company],
        [#text(size: 8.5pt, fill: muted)[#job.period]],
      )
      #v(2pt)
      #text(size: 9pt)[#job.details]
      #v(10pt)
    ]
  ]
] else [
  #let subtotal = data.items.fold(0, (acc, item) => acc + item.quantity * item.rate)
  #let discount = subtotal * data.discount / 100
  #let taxable = subtotal - discount
  #let tax = taxable * data.taxRate / 100
  #let total = taxable + tax

  // Header
  #grid(
    columns: (1fr, auto),
    align: (left, right),
    [
      #text(size: 16pt, weight: "bold")[#data.from.name] \
      #v(2pt)
      #for line in data.from.lines [
        #text(size: 8.5pt, fill: muted)[#line] \
      ]
    ],
    [
      #text(size: 28pt, weight: "regular")[#data.title] \
      #v(4pt)
      #if data.kind == "receipt" [
        #text(size: 8pt, fill: accent, tracking: 0.12em)[PAID] \
        #v(2pt)
      ]
      #text(size: 8.5pt, fill: muted)[#data.number] \
      #text(size: 8.5pt, fill: muted)[#data.date]
    ]
  )

  #v(22pt)
  #line(length: 100%, stroke: 0.6pt + rule)
  #v(14pt)

  #grid(
    columns: (1fr, 1fr),
    [
      #text(size: 8pt, fill: muted, tracking: 0.08em)[#if data.kind == "receipt" [RECEIVED FROM] else if data.kind == "quote" [PREPARED FOR] else [BILLED TO]] \
      #v(3pt)
      #text(weight: "bold")[#data.to.name] \
      #for line in data.to.lines [
        #text(size: 9pt, fill: muted)[#line] \
      ]
    ],
    [
      #if data.kind == "receipt" [
        #text(size: 8pt, fill: muted, tracking: 0.08em)[PAID ON] \
        #v(3pt)
        #text(size: 9pt)[#data.date] \
        #if field("paymentMethod", "") != "" [
          #v(6pt)
          #text(size: 8pt, fill: muted, tracking: 0.08em)[PAYMENT METHOD] \
          #v(3pt)
          #text(size: 9pt)[#data.paymentMethod]
        ]
      ]
      #if data.due != "" and data.kind != "receipt" [
        #text(
          size: 8pt,
          fill: muted,
          tracking: 0.08em,
        )[#if data.kind == "quote" [VALID UNTIL] else [DUE]] \
        #v(3pt)
        #text(size: 9pt)[#data.due]
      ]
    ]
  )

  #v(20pt)
  #table(
    columns: (1fr, auto, auto, auto),
    align: (left, right, right, right),
    stroke: none,
    inset: (left: 0pt, right: 12pt, y: 6pt),
    table.header(
      text(size: 8pt, fill: muted, tracking: 0.06em)[DESCRIPTION],
      text(size: 8pt, fill: muted, tracking: 0.06em)[QTY],
      text(size: 8pt, fill: muted, tracking: 0.06em)[RATE],
      text(size: 8pt, fill: muted, tracking: 0.06em)[AMOUNT],
    ),
    table.hline(stroke: 0.6pt + rule),
    ..data.items.map(item => (
      item.description,
      str(item.quantity),
      money(item.rate),
      money(item.quantity * item.rate),
    )).flatten(),
    table.hline(stroke: 0.6pt + rule),
  )

  #v(10pt)
  #let total-rows = (
    ([Subtotal], [#money(subtotal)]),
  )
  #if discount > 0 {
    total-rows.push(([Discount], [−#money(discount)]))
  }
  #if tax > 0 {
    total-rows.push(([Tax #data.taxRate%], [#money(tax)]))
  }
  #grid(
    columns: (1fr, 46%),
    [],
    grid(
      columns: (1fr, auto),
      align: (left, right),
      inset: (x: 0pt, y: 3pt),
      ..total-rows.flatten(),
      grid.hline(stroke: 0.6pt + rule),
      [*Total*], [*#money(total)*],
    ),
  )

  #v(26pt)
  #if data.notes != "" [
    #text(size: 8pt, fill: muted, tracking: 0.08em)[NOTES] \
    #v(3pt)
    #text(size: 9pt)[#data.notes]
  ]
]
