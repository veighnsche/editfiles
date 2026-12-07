# Third-party notices

EditFiles is free software licensed under **GNU GPL v3.0 or later (`GPL-3.0-or-later`)**
(see `LICENSE`). It is local-first software that runs third-party engines as isolated
sidecar processes or links open-source libraries. Nothing is uploaded.

## Bundled sidecar engines (`apps/desktop/scripts/engines.lock.json`)

| Component | Version | License | Source & Build |
|---|---|---|---|
| **FFmpeg** (minimal GPL build: `x264`, `libvpx`, `opus`, `lame`; `--enable-gpl --enable-version3 --disable-nonfree --disable-network`) | 7.1.6 | `GPL-3.0-or-later` (`x264`: `GPL-2.0-or-later`, `libvpx`/`opus`: `BSD-3-Clause`, `lame`: `LGPL-2.0-or-later`) | `https://ffmpeg.org/releases/ffmpeg-7.1.6.tar.xz` · Built by `scripts/build-ffmpeg.sh` |
| **libarchive (`bsdtar`)** (RAR/RAR5 read-only listing and extraction) | 3.8.11 | `BSD-2-Clause` | `https://github.com/libarchive/libarchive/releases/download/v3.8.11/libarchive-3.8.11.tar.xz` · Built by `scripts/build-libarchive.sh` |
| **Typst** (with bundled open-source fonts) | 0.15.1 | `Apache-2.0` (bundled fonts: `OFL-1.1` / `Apache-2.0`) | `https://github.com/typst/typst/releases/tag/v0.15.1` |

### Corresponding source offer (GPL-3.0 §6)

Complete corresponding source code for EditFiles (`EditFiles-1.0.0-source.tar.xz`,
listed in `dist/SHA256SUMS`) and all GPL/LGPL sidecar components (including exact
pinned source tarball URLs and SHA-256 digests in `apps/desktop/scripts/engines.lock.json`,
build scripts `scripts/build-ffmpeg.sh` and `scripts/build-libarchive.sh`, and
`engines-gpl-sources.tar.xz` produced by `.github/workflows/engines.yml`) is distributed
alongside each binary release. Copies of `LICENSE`, `THIRD_PARTY_NOTICES.md`, and
`engines.lock.json` are bundled inside `EditFiles.app/Contents/Resources/legal/` (and
`legal/` on Windows), and `LICENSE`, `THIRD_PARTY_NOTICES.md`, and `SOURCE_OFFER.txt`
are placed at the root of the macOS DMG. FFmpeg is compiled strictly without
`--enable-nonfree` and without network protocols. No separate `ffprobe` binary is bundled.

### Codec patent notice

Open-source copyright licenses (including GPL-3.0) do not grant third-party patent
licenses. Media formats such as H.264, HEVC, and AAC may be covered by third-party
patents in some jurisdictions.

## Linked libraries and assets

| Component | License |
|---|---|
| Tauri (`tauri`, `tauri-plugin-dialog`, `tauri-plugin-single-instance`) | `Apache-2.0 OR MIT` |
| Svelte, SvelteKit, Vite, `svelte-check` | `MIT` |
| `wasm-bindgen`, `js-sys`, `console_error_panic_hook`, `getrandom` (WebAssembly PDF core) | `MIT` / `Apache-2.0` |
| TypeScript | `Apache-2.0` |
| PDF.js (`pdfjs-dist`) | `Apache-2.0` |
| `avif-decode`, `rav1d`, `avif-parse` | `BSD-3-Clause`, `BSD-2-Clause`, `MPL-2.0` |
| `sevenz-rust2` | `Apache-2.0` |
| `image`, `webp` (`libwebp`), `resvg`, `img-parts`, `lopdf`, `calamine`, `csv`, `rust_xlsxwriter`, `zip`, `zopfli`, `tar`, `flate2`, `quick-xml`, `qrcode`, `rusqlite` (SQLite public domain), `encoding_rs`, `chardetng`, `serde`, `sha2`, `base64`, `percent-encoding`, `deunicode`, `serde_yaml_ng`, `pulldown-cmark` | `MIT` / `Apache-2.0` / `BSD-family` / `Unlicense`, per crate metadata |
| Transitive `MPL-2.0` Rust crates (`avif-parse`, `cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext`, `selectors`) | `MPL-2.0` (combined under MPL-2.0 §3.3; source recorded in `Cargo.lock`) |
| Phosphor icons | `MIT` |
| Source Sans 3, Source Serif 4 | `OFL-1.1` (SIL Open Font License 1.1) |

The complete transitive dependency graph and exact pinned versions are recorded in
`apps/desktop/src-tauri/Cargo.lock`, `crates/core-pdf/Cargo.lock`,
`apps/desktop/pnpm-lock.yaml`, and `apps/desktop/scripts/engines.lock.json`. License compliance is enforced in CI via
`apps/desktop/src-tauri/deny.toml` (`cargo-deny`) and `scripts/verify-pnpm-licenses.py`.
