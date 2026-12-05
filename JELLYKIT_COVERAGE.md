# Jellykit coverage

## What is actually there

- The sitemap contains **547 unique tool slugs** (12,034 URLs including locale variants).
- The category pages list **695 placements** because tools are cross-listed (for example JSON Formatter appears in Data, Developer and Text; image tools appear in Images, Design, Social and Security).
- The category counts are: Images 99, PDF 61, Data 38, Developer 134, Text 68, Design 45, Career 0, Files 17, Utilities 91, Business 32, Social 33, Security 36, Media 41.

The important number is **547 unique tools**, not 695 pages. Most are variations of a small set of operations: convert, compress, resize, clean, inspect, generate, encode, extract. **Do not design 547 screens.**

## Coverage matrix

| Category | Tools | Primary workspace(s) | Verdict |
|---|---:|---|---|
| Images | 99 | Canvas + Generator | High. Most are image transforms; AI background removal, colourisation and a few framed mockups need extra engines or the Generator. |
| PDF | 61 | Page | High for page operations with a PDF engine. Office → PDF, HTML → PDF, OCR and some structural tools are gaps. |
| Data | 38 | Table | High. Parsers, cleaning, charts and SQL fit the table workspace. |
| Developer | 134 | Text + Utility + Generator + Skip | Mixed. Text/code tools fit Text; keys and random tools fit Utility; image/code generators fit Generator; HTTP client, cURL, subnet and browser-network tools are out of the local-first core. |
| Text | 68 | Text + Generator | High. LaTeX and PDF → text need feature packs or a PDF engine. |
| Design | 45 | Canvas + Generator + Text | High for SVG/colour/type; CSS generators fit Generator with live preview; formatters and playgrounds fit Text. |
| Career | 0 | Generator | Not listed on the category page. If it is a resume builder, it belongs in Generator; otherwise later. |
| Files | 17 | Archive | High for ZIP, inspect, rename, hash, compare and file encryption. RAR/7Z support needs libarchive or a feature pack. |
| Utilities | 91 | Utility | Optional. Calculators, timers and converters are stateless; a lightweight drawer, not a file workspace. QR/vCard/barcode belong in Generator. |
| Business | 32 | Generator + Utility | High. Invoices, receipts, quotes and packing slips are Generator documents; margin, ROI and break-even are Utility. |
| Social | 33 | Canvas + Generator + Text + Utility | High. Social image templates are Canvas/Generator; counters, captions and hashtags are Text; UTM is Utility. |
| Security | 36 | Archive + Page + Canvas + Text + Utility | High for file security; passwords, keys and TOTP are Utility; JWT and redaction are Text. |
| Media | 41 | Timeline | High in UI, engine-heavy in practice. WebCodecs/ffmpeg for video; WebAudio for inspection and trimming; recorders use MediaRecorder. |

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
| Canvas | Rust `image`, ravif, oxipng, imagequant, resvg/usvg; WebP/AVIF codecs; AI later. |
| Table | Rust or JS CSV/JSON/YAML/XML parsers; sql.js; charts in canvas/SVG. |
| Text | JS/Rust Markdown, diff, regex, encoding; TeX Live feature pack for LaTeX. |
| Timeline | WebCodecs + mp4-muxer for video; WebAudio for audio analysis; ffmpeg.wasm feature pack; MediaRecorder for capture. |
| Archive | fflate/zip.js or Rust zip; libarchive wasm for RAR/7Z later; WebCrypto for .enc. |
| Generator | Typst or HTML → PDF for documents; QR/barcode/vCard libraries; canvas/SVG for social/OG images; live CSS preview. |
| Utility | No engine; only JS and WebCrypto. |

## Full inventory

These are the unique slugs from each category page. Cross-listed tools appear in more than one category; the matrix above says which workspace they use.

### Images (99)

- `photo-editor`
- `screenshot-studio`
- `image-compress`
- `image-convert`
- `image-resize`
- `pdf-to-images`
- `remove-metadata`
- `images-to-pdf`
- `image-crop`
- `image-rotate`
- `image-metadata`
- `image-optimizer`
- `batch-resize`
- `batch-convert`
- `batch-compress`
- `image-redact`
- `image-pixelate`
- `image-split`
- `image-combine`
- `contact-sheet`
- `color-extractor`
- `image-palette`
- `image-dimensions`
- `image-compare`
- `image-watermark`
- `image-filters`
- `image-effects`
- `grayscale-image`
- `sepia-filter`
- `invert-image`
- `duotone-generator`
- `posterize-image`
- `threshold-image`
- `emboss-image`
- `edge-detection`
- `photo-to-sketch`
- `halftone-generator`
- `pixel-art-maker`
- `colorize-image`
- `vignette-effect`
- `film-grain`
- `blur-image`
- `sharpen-image`
- `gamma-correction`
- `hue-shift`
- `solarize-image`
- `image-color-blindness`
- `image-viewer`
- `image-transform`
- `image-flip`
- `batch-rotate`
- `batch-crop`
- `image-border`
- `rounded-corners`
- `circle-crop`
- `screenshot-stitch-vertical`
- `screenshot-stitch-horizontal`
- `browser-mockup`
- `macos-window-frame`
- `windows-window-frame`
- `phone-mockup`
- `laptop-mockup`
- `jpg-to-png`
- `png-to-jpg`
- `jpg-to-webp`
- `png-to-webp`
- `webp-to-jpg`
- `webp-to-png`
- `avif-to-jpg`
- `avif-to-png`
- `bmp-to-png`
- `gif-to-png`
- `gif-maker`
- `favicon-generator`
- `text-favicon`
- `image-to-ico`
- `app-icon-generator`
- `remove-background`
- `remove-white-background`
- `signature-extractor`
- `green-screen-remover`
- `meme-generator`
- `add-caption`
- `add-text-to-image`
- `image-to-ascii`
- `sprite-sheet-generator`
- `placeholder-image`
- `image-to-base64`
- `batch-images`
- `pdf-images`
- `svg-to-png`
- `color-blindness-simulator`
- `background-generator`
- `mesh-gradient-generator`
- `pattern-generator`
- `noise-texture-generator`
- `css-pattern-generator`
- `gif-frames`
- `webcam-photo`

### PDF (61)

- `pdf-editor`
- `pdf-studio`
- `pdf-compress`
- `pdf-merge`
- `pdf-split`
- `pdf-unlock`
- `pdf-to-images`
- `pdf-redact`
- `images-to-pdf`
- `pdf-viewer`
- `pdf-extract`
- `pdf-delete-pages`
- `pdf-reorder`
- `pdf-rotate`
- `pdf-duplicate`
- `pdf-reverse`
- `pdf-organizer`
- `pdf-annotate`
- `pdf-sign`
- `pdf-to-text`
- `pdf-inspector`
- `pdf-remove-metadata`
- `pdf-size-analyzer`
- `pdf-watermark`
- `pdf-page-numbers`
- `pdf-images`
- `pdf-screenshot`
- `pdf-delete-blank`
- `pdf-compare`
- `pdf-header-footer`
- `pdf-add-date`
- `pdf-bates`
- `pdf-flatten`
- `pdf-structure`
- `pdf-page-counter`
- `pdf-page-dimensions`
- `pdf-version`
- `pdf-fonts`
- `pdf-attachments`
- `pdf-color-space`
- `text-to-pdf`
- `markdown-to-pdf`
- `docx-to-pdf`
- `pptx-to-pdf`
- `html-to-pdf`
- `pdf-word-counter`
- `pdf-to-html`
- `pdf-presentation`
- `pdf-to-webp`
- `pdf-to-jpg`
- `pdf-to-png`
- `pdf-extract-odd-even`
- `pdf-protect`
- `pdf-change-password`
- `pdf-restrict`
- `pdf-n-up`
- `pdf-booklet`
- `pdf-crop`
- `pdf-resize`
- `pdf-margins`
- `pdf-interleave`

### Data (38)

- `csv-studio`
- `json-studio`
- `json-formatter`
- `mock-data-generator`
- `csv-analyzer`
- `csv-cleaner`
- `csv-chart`
- `csv-duplicates`
- `csv-missing`
- `csv-split-column`
- `csv-merge-columns`
- `csv-sort-filter`
- `csv-to-json`
- `json-to-csv`
- `json-validator`
- `json-viewer`
- `json-schema`
- `json-diff`
- `tsv-to-csv`
- `csv-to-tsv`
- `csv-delimiter-converter`
- `csv-validator`
- `csv-formatter`
- `statistics-calculator`
- `standard-deviation`
- `percentile-calculator`
- `yaml-json`
- `json-minifier`
- `json-sort-keys`
- `json-flatten`
- `json-unflatten`
- `json-escape`
- `json-unescape`
- `json-path`
- `json-to-typescript`
- `csv-to-sql`
- `json-to-sql`
- `mock-csv`

### Developer (134)

- `regex-tester`
- `diff-checker`
- `jwt-decoder`
- `json-formatter`
- `uuid-generator`
- `base64`
- `timestamp-converter`
- `color-tools`
- `mock-data-generator`
- `contrast-checker`
- `url-cleaner`
- `regex-library`
- `base64-decode`
- `url-encoder`
- `url-decoder`
- `html-entities`
- `html-decode`
- `hash-generator`
- `nanoid-generator`
- `sql-formatter`
- `sql-minifier`
- `yaml-formatter`
- `yaml-json`
- `xml-formatter`
- `xml-validator`
- `cron-helper`
- `http-status`
- `mime-lookup`
- `user-agent`
- `browser-info`
- `keyboard-tester`
- `hex-encoder`
- `hex-decoder`
- `binary-converter`
- `ascii-converter`
- `octal-converter`
- `unicode-converter`
- `code-point-converter`
- `base32-encoder`
- `rot13`
- `morse-code`
- `unicode-inspector`
- `json-minifier`
- `json-sort-keys`
- `json-flatten`
- `json-unflatten`
- `json-escape`
- `json-unescape`
- `json-path`
- `json-to-typescript`
- `url-parser`
- `utm-cleaner`
- `query-string-builder`
- `query-string-parser`
- `utm-builder`
- `http-client`
- `curl-converter`
- `curl-generator`
- `fetch-generator`
- `axios-generator`
- `httpie-generator`
- `http-headers-reference`
- `git-commands`
- `ascii-table`
- `gitignore-generator`
- `conventional-commit`
- `git-branch-name`
- `semver-calculator`
- `semver-parser`
- `github-url-parser`
- `csv-to-sql`
- `json-to-sql`
- `sql-insert-generator`
- `sql-in-clause`
- `mock-json`
- `mock-csv`
- `html-formatter`
- `html-minifier`
- `css-formatter`
- `css-minifier`
- `html-playground`
- `css-playground`
- `javascript-playground`
- `regex-escape`
- `regex-splitter`
- `regex-match-extractor`
- `jwt-generator`
- `subnet-calculator`
- `cidr-splitter`
- `ip-range-to-cidr`
- `ipv6-calculator`
- `ip-converter`
- `chmod-calculator`
- `code-to-image`
- `favicon-generator`
- `app-icon-generator`
- `sprite-sheet-generator`
- `placeholder-image`
- `image-to-base64`
- `html-to-pdf`
- `json-studio`
- `json-validator`
- `json-viewer`
- `json-schema`
- `json-diff`
- `unix-timestamp`
- `camel-case`
- `pascal-case`
- `snake-case`
- `kebab-case`
- `slug-generator`
- `whitespace-visualizer`
- `constant-case`
- `dot-case`
- `path-case`
- `lowercase`
- `uppercase`
- `title-case`
- `sentence-case`
- `clamp-generator`
- `hex-viewer`
- `px-to-rem`
- `viewport-calculator`
- `grid-calculator`
- `golden-ratio`
- `number-base-converter`
- `random-string`
- `secret-generator`
- `file-hash`
- `totp-generator`
- `key-pair-generator`
- `ssh-key-generator`
- `rsa-key-generator`
- `og-image-maker`

### Text (68)

- `markdown-editor`
- `text-cleaner`
- `word-counter`
- `case-converter`
- `markdown-preview`
- `text-analyzer`
- `character-counter`
- `reading-time`
- `remove-duplicate-lines`
- `sort-lines`
- `reverse-lines`
- `remove-empty-lines`
- `extract-urls`
- `extract-emails`
- `extract-hashtags`
- `extract-mentions`
- `camel-case`
- `pascal-case`
- `snake-case`
- `kebab-case`
- `slug-generator`
- `lorem-ipsum`
- `text-diff`
- `find-replace`
- `line-numbers`
- `whitespace-visualizer`
- `markdown-to-html`
- `html-to-markdown`
- `markdown-toc`
- `markdown-link-extractor`
- `markdown-formatter`
- `duplicate-word-finder`
- `repeated-phrase-finder`
- `shuffle-lines`
- `trim-whitespace`
- `remove-extra-spaces`
- `strip-html-tags`
- `smart-quotes`
- `extract-numbers`
- `extract-phone-numbers`
- `constant-case`
- `dot-case`
- `path-case`
- `lowercase`
- `uppercase`
- `title-case`
- `sentence-case`
- `sentence-counter`
- `paragraph-counter`
- `line-counter`
- `markdown-diff`
- `fancy-text-generator`
- `bold-text-generator`
- `italic-text-generator`
- `cursive-text-generator`
- `strikethrough-text`
- `upside-down-text`
- `small-caps-text`
- `bubble-text`
- `fancy-to-plain-text`
- `image-to-ascii`
- `pdf-to-text`
- `text-to-pdf`
- `markdown-to-pdf`
- `unicode-inspector`
- `text-redactor`
- `encrypt-text`
- `decrypt-text`

### Design (45)

- `color-tools`
- `gradient-generator`
- `svg-tools`
- `contrast-checker`
- `palette-generator`
- `css-shadow`
- `border-radius`
- `type-scale`
- `font-pairing`
- `font-inspector`
- `svg-optimizer`
- `svg-to-png`
- `svg-inspector`
- `spacing-calculator`
- `text-shadow-generator`
- `glassmorphism-generator`
- `neumorphism-generator`
- `neo-brutalism-generator`
- `css-button-generator`
- `css-blob-generator`
- `css-noise-generator`
- `clamp-generator`
- `responsive-font-calculator`
- `color-blindness-simulator`
- `background-generator`
- `mesh-gradient-generator`
- `pattern-generator`
- `noise-texture-generator`
- `css-pattern-generator`
- `px-to-rem`
- `viewport-calculator`
- `grid-calculator`
- `golden-ratio`
- `color-extractor`
- `image-palette`
- `favicon-generator`
- `text-favicon`
- `sprite-sheet-generator`
- `placeholder-image`
- `css-formatter`
- `css-playground`
- `code-to-image`
- `lorem-ipsum`
- `aspect-ratio`
- `dpi-calculator`

### Career (0)



### Files (17)

- `file-inspector`
- `zip-tool`
- `batch-images`
- `zip-create`
- `file-type-detector`
- `file-size-analyzer`
- `batch-rename`
- `duplicate-files`
- `file-compare`
- `folder-inspector`
- `zip-browser`
- `hex-viewer`
- `contact-sheet`
- `mime-lookup`
- `file-hash`
- `encrypt-file`
- `decrypt-file`

### Utilities (91)

- `scientific-calculator-pro`
- `unit-converter`
- `compound-interest`
- `qr-generator`
- `timestamp-converter`
- `unix-timestamp`
- `aspect-ratio`
- `length-converter`
- `weight-converter`
- `temperature-converter`
- `speed-converter`
- `area-converter`
- `volume-converter`
- `bytes-converter`
- `percentage-calculator`
- `percentage-change`
- `ratio-calculator`
- `cagr-calculator`
- `loan-calculator`
- `emi-calculator`
- `discount-calculator`
- `tip-calculator`
- `time-calculator`
- `date-difference`
- `timezone-converter`
- `dpi-calculator`
- `resolution-calculator`
- `scientific-calculator`
- `simple-interest`
- `sip-calculator`
- `inflation-calculator`
- `savings-goal`
- `rule-of-72`
- `unit-price`
- `vat-calculator`
- `average-calculator`
- `weighted-average`
- `prime-checker`
- `gcd-lcm`
- `factorial-calculator`
- `exponent-calculator`
- `logarithm-calculator`
- `modulo-calculator`
- `quadratic-solver`
- `fraction-calculator`
- `split-bill`
- `proportion-calculator`
- `mortgage-calculator`
- `world-clock`
- `wifi-qr`
- `vcard-qr`
- `qr-scanner`
- `barcode-generator`
- `ean-barcode`
- `upc-barcode`
- `week-number`
- `iso-8601-formatter`
- `relative-time`
- `countdown-timer`
- `duration-calculator`
- `working-days`
- `add-days`
- `random-number`
- `random-color`
- `random-name`
- `random-picker`
- `dice-roller`
- `number-base-converter`
- `roman-numerals`
- `number-to-words`
- `amount-in-words`
- `stopwatch`
- `timer`
- `pomodoro-timer`
- `bmi-calculator`
- `calorie-calculator`
- `age-calculator`
- `fuel-cost-calculator`
- `electricity-cost-calculator`
- `pace-calculator`
- `statistics-calculator`
- `px-to-rem`
- `viewport-calculator`
- `grid-calculator`
- `golden-ratio`
- `tone-generator`
- `noise-generator`
- `metronome`
- `salary-calculator`
- `roi-calculator`
- `freelance-rate-calculator`

### Business (32)

- `invoice-generator`
- `receipt-generator`
- `quote-generator`
- `qr-generator`
- `bill-generator`
- `expense-report`
- `packing-slip`
- `profit-margin`
- `markup-calculator`
- `break-even-calculator`
- `revenue-calculator`
- `commission-calculator`
- `salary-calculator`
- `roi-calculator`
- `roas-calculator`
- `conversion-rate`
- `ctr-calculator`
- `cpm-calculator`
- `cpc-calculator`
- `invoice-hours`
- `purchase-order`
- `proforma-invoice`
- `credit-note`
- `freelance-rate-calculator`
- `signature-extractor`
- `utm-builder`
- `simple-interest`
- `vat-calculator`
- `mortgage-calculator`
- `vcard-qr`
- `barcode-generator`
- `amount-in-words`

### Social (33)

- `social-image-maker`
- `social-character-counter`
- `caption-formatter`
- `qr-generator`
- `url-cleaner`
- `social-image-resizer`
- `instagram-post-image`
- `instagram-story-image`
- `x-post-image`
- `x-header-image`
- `linkedin-post-image`
- `linkedin-banner-image`
- `youtube-thumbnail-image`
- `youtube-banner-image`
- `og-image-maker`
- `profile-picture-maker`
- `line-break-formatter`
- `hashtag-formatter`
- `thread-splitter`
- `meme-generator`
- `add-caption`
- `utm-builder`
- `code-to-image`
- `extract-hashtags`
- `extract-mentions`
- `fancy-text-generator`
- `bold-text-generator`
- `italic-text-generator`
- `cursive-text-generator`
- `strikethrough-text`
- `upside-down-text`
- `small-caps-text`
- `bubble-text`

### Security (36)

- `password-generator`
- `text-redactor`
- `pdf-unlock`
- `uuid-generator`
- `base64`
- `remove-metadata`
- `jwt-decoder`
- `url-cleaner`
- `pdf-redact`
- `hash-generator`
- `passphrase-generator`
- `random-string`
- `secret-generator`
- `exif-viewer`
- `exif-remover`
- `jwt-inspect`
- `random-hex`
- `random-base64`
- `pin-generator`
- `file-hash`
- `encrypt-file`
- `decrypt-file`
- `encrypt-text`
- `decrypt-text`
- `totp-generator`
- `key-pair-generator`
- `ssh-key-generator`
- `rsa-key-generator`
- `image-metadata`
- `image-redact`
- `pdf-remove-metadata`
- `pdf-protect`
- `pdf-change-password`
- `pdf-restrict`
- `jwt-generator`
- `file-inspector`

### Media (41)

- `audio-inspector`
- `audio-trimmer`
- `video-frames`
- `video-trim`
- `audio-waveform`
- `video-inspector`
- `video-thumbnails`
- `video-to-gif`
- `gif-frames`
- `audio-spectrogram`
- `extract-audio`
- `audio-volume`
- `audio-fade`
- `video-crop`
- `video-compress`
- `video-resize`
- `mute-video`
- `gif-maker-media`
- `screen-recorder`
- `webcam-recorder`
- `voice-recorder`
- `webcam-photo`
- `audio-speed`
- `audio-tempo`
- `audio-pitch`
- `reverse-audio`
- `normalize-audio`
- `remove-silence`
- `stereo-to-mono`
- `audio-converter`
- `audio-joiner`
- `tone-generator`
- `noise-generator`
- `frequency-sweep`
- `binaural-beats`
- `dtmf-generator`
- `metronome`
- `video-rotate`
- `video-speed`
- `video-converter`
- `gif-maker`
