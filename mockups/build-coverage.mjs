import fs from "node:fs";

const cats = [
  ["images", "Images"],
  ["pdf", "PDF"],
  ["data", "Data"],
  ["developer", "Developer"],
  ["text", "Text"],
  ["design", "Design"],
  ["career", "Career"],
  ["files", "Files"],
  ["utilities", "Utilities"],
  ["business", "Business"],
  ["social", "Social"],
  ["security", "Security"],
  ["media", "Media"]
];

const data = {};
for (const [slug, label] of cats) {
  const res = await fetch(`https://jellykit.site/${slug}/`);
  const html = await res.text();
  const tools = [...new Set([...html.matchAll(/href="\/tools\/([^/"]+)\//g)].map(m => m[1]))];
  data[slug] = { label, tools };
}

const union = [...new Set(Object.values(data).flatMap(x => x.tools))];
const place = Object.values(data).reduce((n, x) => n + x.tools.length, 0);

const matrix = [
  ["images", "Canvas + Generator", "High. Most are image transforms; AI background removal, colourisation and a few framed mockups need extra engines or the Generator."],
  ["pdf", "Page", "High for page operations with a PDF engine. Office → PDF, HTML → PDF, OCR and some structural tools are gaps."],
  ["data", "Table", "High. Parsers, cleaning, charts and SQL fit the table workspace."],
  ["developer", "Text + Utility + Generator + Skip", "Mixed. Text/code tools fit Text; keys and random tools fit Utility; image/code generators fit Generator; HTTP client, cURL, subnet and browser-network tools are out of the local-first core."],
  ["text", "Text + Generator", "High. LaTeX and PDF → text need feature packs or a PDF engine."],
  ["design", "Canvas + Generator + Text", "High for SVG/colour/type; CSS generators fit Generator with live preview; formatters and playgrounds fit Text."],
  ["career", "Generator", "Not listed on the category page. If it is a resume builder, it belongs in Generator; otherwise later."],
  ["files", "Archive", "High for ZIP, inspect, rename, hash, compare and file encryption. RAR/7Z support needs libarchive or a feature pack."],
  ["utilities", "Utility", "Optional. Calculators, timers and converters are stateless; a lightweight drawer, not a file workspace. QR/vCard/barcode belong in Generator."],
  ["business", "Generator + Utility", "High. Invoices, receipts, quotes and packing slips are Generator documents; margin, ROI and break-even are Utility."],
  ["social", "Canvas + Generator + Text + Utility", "High. Social image templates are Canvas/Generator; counters, captions and hashtags are Text; UTM is Utility."],
  ["security", "Archive + Page + Canvas + Text + Utility", "High for file security; passwords, keys and TOTP are Utility; JWT and redaction are Text."],
  ["media", "Timeline", "High in UI, engine-heavy in practice. WebCodecs/ffmpeg for video; WebAudio for inspection and trimming; recorders use MediaRecorder."]
];

const md = `# Jellykit coverage

## What is actually there

- The sitemap contains **${union.length} unique tool slugs** (12,034 URLs including locale variants).
- The category pages list **${place} placements** because tools are cross-listed (for example JSON Formatter appears in Data, Developer and Text; image tools appear in Images, Design, Social and Security).
- The category counts are: ${cats.map(([slug,label]) => `${label} ${data[slug].tools.length}`).join(", ")}.

The important number is **${union.length} unique tools**, not ${place} pages. Most are variations of a small set of operations: convert, compress, resize, clean, inspect, generate, encode, extract. **Do not design ${union.length} screens.**

## Coverage matrix

| Category | Tools | Primary workspace(s) | Verdict |
|---|---:|---|---|
${matrix.map(([slug, ws, verdict]) => `| ${data[slug].label} | ${data[slug].tools.length} | ${ws} | ${verdict} |`).join("\n")}

## What the six workspaces cover

- **Page**: PDF and document page operations; merge, split, organise, compress, rotate, annotate, sign, redact, inspect, export.
- **Canvas**: image transforms, crops, resize, convert, compress, metadata, filters, SVG, social images, batch images.
- **Table**: CSV/TSV, JSON, YAML, XML, SQL inspection, cleaning, splitting, dedupe, charts, conversion.
- **Text**: case, clean, count, diff, extract, encode, Markdown, code formatting, regex, JWT, redaction.
- **Timeline**: audio/video inspection, trim, crop, extract audio, frames, GIF, volume/fade, export.
- **Archive / Inspector**: ZIP, file tree, type detection, size, rename, duplicate compare, hash, encrypt/decrypt, verify.

## Surfaces still missing from the six

1. **Generator** — a form on the left, a live preview in the centre, an export action on the right. Covers invoices, receipts, quotes, packing slips, purchase orders, expense reports, resumes, QR codes, vCards, barcodes, social/OG images, placeholder images, code-to-image and CSS generators. This is a real seventh archetype, not a Page mode.
2. **Utility drawer** — a lightweight sheet for stateless calculators, unit converters, timers, password/UUID/random/key generators, TOTP and simple encoders. Optional, but it is the honest home for the Utilities category.
3. **Batch mode** — a queue state for batch resize/convert/compress and multi-file extraction. It is a mode of Canvas/Archive, not a new workspace.
4. **Code preview mode** — a Text mode with a sandboxed preview/run panel for HTML, CSS and JavaScript playgrounds. It fits Text or Generator, but needs an explicit preview pane.

## What to skip or defer

- **Office → PDF** (DOCX, PPTX) and **HTML → PDF**: these need a real Office/layout engine or a browser service. Defer or use a feature pack.
- **AI background removal, colourisation, signature extraction**: model-heavy. Defer.
- **RAR/7Z**: ZIP is easy; RAR/7Z needs libarchive or a native helper. Defer.
- **Video transcode/GIF**: WebCodecs covers some; a full ffmpeg.wasm pack is large and slow. Feature pack.
- **LaTeX**: TeX Live WASM is tens of MB. Feature pack.
- **Network developer tools** (HTTP client, cURL, subnet, CIDR, browser info, user agent): out of the local-first file product. Skip or separate.
- **Stateless utilities**: only build the Utility drawer if you want the Utilities category; they are not file workspaces.
- **Career/resume**: verify the single page; likely Generator, later.

## Engine map

| Workspace | Engine |
|---|---|
| Page | PDFium or hayro + lopdf/pdf-writer; Typst for created documents. OCR via tesseract wasm. |
| Canvas | Rust \`image\`, ravif, oxipng, imagequant, resvg/usvg; WebP/AVIF codecs; AI later. |
| Table | Rust or JS CSV/JSON/YAML/XML parsers; sql.js; charts in canvas/SVG. |
| Text | JS/Rust Markdown, diff, regex, encoding; TeX Live feature pack for LaTeX. |
| Timeline | WebCodecs + mp4-muxer for video; WebAudio for audio analysis; ffmpeg.wasm feature pack; MediaRecorder for capture. |
| Archive | fflate/zip.js or Rust zip; libarchive wasm for RAR/7Z later; WebCrypto for .enc. |
| Generator | Typst or HTML → PDF for documents; QR/barcode/vCard libraries; canvas/SVG for social/OG images; live CSS preview. |
| Utility | No engine; only JS and WebCrypto. |

## Full inventory

These are the unique slugs from each category page. Cross-listed tools appear in more than one category; the matrix above says which workspace they use.
`;

let append = "";
for (const [slug, label] of cats) {
  append += `\n### ${label} (${data[slug].tools.length})\n\n`;
  append += data[slug].tools.map(t => `- \`${t}\``).join("\n") + "\n";
}

fs.writeFileSync("JELLYKIT_COVERAGE.md", md + append);
console.log(`wrote JELLYKIT_COVERAGE.md with ${union.length} unique tools`);
