# editfiles-core-pdf

The single implementation of EditFiles PDF manipulation. It takes PDF bytes in and
returns PDF bytes out, so the native app and the browser build run the same code.

Native: `apps/desktop/src-tauri` depends on this crate directly.

Web: the same crate is compiled to `wasm32-unknown-unknown`, wrapped with
`wasm-bindgen`, and loaded by `apps/desktop/src/lib/desk/pdfCore.ts`.

## Commands

```bash
cargo test --manifest-path crates/core-pdf/Cargo.toml
cd apps/desktop && pnpm build:pdf-core
```

`pnpm build:pdf-core` overwrites the generated wrapper in
`apps/desktop/src/lib/desk/pdf-core` and the versioned WASM asset in
`apps/desktop/static/desk-assets/pdf-core`. Commit both with source changes.

The web test suite (`apps/desktop/tests/pdf-core.test.mjs`) runs the compiled WASM
against the same fixture as the Rust tests.

## Scope

- page count
- extract pages
- merge
- rotate
- split
- compress

Signing is deliberately not implemented. EditFiles does not draw a mark and call it
a cryptographic signature.
