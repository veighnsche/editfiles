# EditFiles night shift

Started: 2026-12-05 (local)
Goal: wake up to a real PDF workspace: open from disk, one window per file,
real metadata, rendering, export, SQLite recents, search if time.

Design is frozen. No shell/divider/workspace changes.

## Checkpoints

### 00:00 Phase 0 — baseline
- Git initialized locally.
- Baseline commit: shell, per-file windows, sample PDF workspace.
- Fixture generated: `fixtures/sample-3-page.pdf` (Typst source committed).
- No personal documents used.

## Rules
- Checkpoint every phase: `pnpm check`, `cargo check`, build, launch, screenshot.
- Commit after every phase.
- Never fake file sizes or compression results.
- Originals are never overwritten.
- PDFium primary; PDF.js fallback at the 4:30 gate.
- Test fixture only.
