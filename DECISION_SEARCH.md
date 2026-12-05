# Offline action search and decision model

Status: idea / planning. Not implemented.

## Goal

A user types what they want in plain language. The app returns the exact action in the current workspace, with the slots filled, or asks one clarifying question. It runs offline in the PWA, with no network call and no prose.

Example:

- PDF open, "make this smaller" → `compress`, `{ format: "pdf", preset: "balanced" }`, Page.
- JPG open, "make this smaller" → `compress`, `{ format: "image", target: "web" }`, Canvas.
- No file, "combine two PDFs" → `merge`, workspace Page, ask for files.
- DOCX open, "turn this into a PDF" → `convert`, `{ from: "docx", to: "pdf" }`, capability check.
- JPG open, "remove the location" → `strip-metadata`, Canvas.

## The key reduction

Jellykit has 547 tools, but they are not 547 actions. They collapse to roughly 80–120 operations:

- `compress` is one action with a format slot.
- `convert` is one action with from/to format slots.
- `merge`, `split`, `crop`, `resize`, `redact`, `sign`, `extract`, `hash`, `encrypt` are actions.
- The 547 pages are presentation and deep links.

The model predicts **action + slots + workspace**, not a page.

## Why this shape

TypeSafe's System One / Jev is useful because it returns a choice from fixed options, not prose. That is exactly what a tool router needs: a finite label space, typed output and a confidence score. We can reproduce the useful part offline with retrieval plus a small constrained model, without the hosted API.

The model is not a chatbot. It never writes an answer. It chooses from the catalog and fills typed slots.

## Architecture

### 1. Action catalog

Every operation is a typed record:

```ts
type Action = {
  id: ActionId;                 // stable enum, not a page slug
  label: string;                // "Compress"
  verbs: string[];              // compress, shrink, reduce, optimise
  workspaces: WorkspaceId[];    // Page, Canvas, ...
  accepts: Format[];            // pdf, jpg, png, ...
  produces: Format[];
  slots: SlotSchema;            // preset, format, pages, size, quality, ...
  examples: string[];           // user phrasings
  capability: "preview" | "convert" | "edit" | "generate";
};
```

The catalog is the source of truth. The decision model may only return an `id` from this catalog. Unknown IDs are rejected.

### 2. Instant deterministic search

Zero model. Searches names, synonyms, verbs, file types, recent actions and pinned actions. Must work before any model loads.

### 3. Semantic retrieval

A small embedding model embeds the query and the action descriptions, then returns the top 10 candidates. This handles paraphrases ("make this picture smaller") and typos.

### 4. Reranker / decision head

A small cross-encoder or classifier chooses among the top 10 using:

- the query,
- the current file type,
- the current workspace,
- the selection (page, region, column),
- recent actions.

It returns `{ actionId, slots, confidence, alternatives }`.

### 5. Optional tiny decision pack

Only for multi-step or ambiguous requests ("compress this, sign it, export a web-sized copy"). A 135M–360M instruct model with a LoRA, constrained to the candidate IDs and slot enums. This is an optional download, not the default path.

### 6. Slot filling and confirmation

Deterministic extractors fill numbers, formats, page ranges and dimensions. Missing slots become one question with 2–3 options. Low confidence shows top 3 actions. Destructive actions get a confirmation.

## Model tiers

| Tier | Component | Size | Role |
|---|---|---:|---|
| 0 | Index + rules | 0 | names, synonyms, file types, recents, pinned |
| 1 | Embedding model | ~20–30 MB | paraphrase recall, top 10 actions |
| 2 | Cross-encoder reranker | ~20–40 MB | choose the action, score confidence |
| 3 | Tiny instruct + LoRA | ~100–250 MB | multi-step plans, slot reasoning, clarification |

Tier 3 is the "System One offline" equivalent. The base model at 1–3B parameters is too large for an office PWA first load; a 135M–360M base at Q4 is the realistic ceiling, and only as an optional pack.

## Training the decision pack

Input: `query + current file type + current workspace + top 10 retrieved actions`.

Output: `{ actionId, slots, confidence }` only.

- 50–100 paraphrases per action, including office-worker phrasing and typos.
- Context variants: the same query with a PDF, JPG, CSV, no file.
- Hard negatives: compress vs resize vs convert; merge vs combine; crop vs resize.
- Ambiguous queries labelled "clarify", not guessed.
- 5k–10k examples is enough for a small adapter; human-review a sample.
- Constrain decoding to candidate IDs and slot enums; validate with Zod.
- Evaluate top-1, top-3, slot accuracy, wrong-action rate, clarification rate, p95 latency.

If the reranker reaches the target accuracy, skip the LoRA.

## Runtime

- Web Worker.
- ONNX Runtime Web or Transformers.js for embeddings/reranker.
- llama.cpp WASM/WebGPU for the optional instruct pack.
- Cache in OPFS/Cache Storage; service worker; versioned model packs.
- Download on first use with size and progress; offline after.
- Deterministic search is the fallback when the model is unavailable, slow or low confidence.
- No network calls at runtime; no telemetry by default.

## UX

- `Ctrl+K` command palette: one input, context chips, top 3 actions, preview, one-click apply.
- The result is an action, not an answer: "Compress Invoice-March.pdf to 58 KB" with a preview.
- If ambiguous, ask one question with options, not a conversation.
- Recent and pinned actions outrank the model; habit beats inference.
- Show why an action matched when it is not obvious: file type, recent use, workspace.

## Build order

1. Action catalog and typed schema.
2. Deterministic search and command palette. Useful with zero AI.
3. 300–500 query evaluation set from real office-worker phrasing.
4. Embedding retrieval + reranker. Measure.
5. Only if multi-step or ambiguous queries still fail, train the tiny decision pack.

## Non-goals

- A chat interface or prose answers.
- Cloud inference or an API key.
- Free-form command execution.
- A 1B+ model as the default download.
- Predicting 547 page slugs from scratch.

## Open questions

- How many actions are there really after collapsing the 547 pages? Target ~100.
- Which embedding/reranker pair fits the 30–50 MB budget with acceptable accuracy?
- Do we need the decision pack at all if retrieval + reranker is good enough?
- How do we version and migrate the model when the action catalog changes?
- How do we keep the model out of the critical path on low-end office PCs?
