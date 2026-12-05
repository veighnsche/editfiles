# Third-party notices

EditFiles is local-first software. It runs these third-party engines as separate
processes or links these libraries. Nothing is uploaded.

## Bundled engines

| Component | License | Source |
|---|---|---|
| FFmpeg | GPL-3.0-or-later for these static builds | https://github.com/eugeneware/ffmpeg-static · https://evermeet.cx/ffmpeg/ · https://ffmpeg.org/download.html |
| Typst | Apache-2.0 | https://github.com/typst/typst |

FFmpeg is invoked as a sidecar process for media inspection, trim, conversion and
frame/GIF export. Media inspection reads ffmpeg's probe output; no separate ffprobe
binary is bundled. The exact static builds are produced by the projects linked above;
their source and build scripts are available there. Typst is invoked as a sidecar to
compile generated documents. Its bundled fonts are covered by their own OFL/Apache
licenses in the Typst distribution.

## Libraries and assets

| Component | License |
|---|---|
| Tauri | MIT / Apache-2.0 |
| Svelte, Vite, TypeScript tooling | MIT |
| PDF.js | Apache-2.0 |
| Rust crates (image, lopdf, calamine, zip, tar, flate2, sevenz-rust, resvg, qrcode, rusqlite, serde, quick-xml, csv, webp) | MIT / Apache-2.0 / BSD-family, per crate metadata |
| Phosphor icons | MIT |
| Source Sans 3, Source Serif 4 | SIL Open Font License 1.1 |

The complete dependency graph and versions are recorded in
`apps/desktop/src-tauri/Cargo.lock` and `apps/desktop/pnpm-lock.yaml`.
