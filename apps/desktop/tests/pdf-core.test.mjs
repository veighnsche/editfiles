import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import init, {
  extractPdfPages,
  mergePdfs,
  pdfPageCount,
  rotatePdfPages,
} from "../src/lib/desk/pdf-core/core_pdf.js";

const wasm = await readFile(new URL("../static/desk-assets/pdf-core/core_pdf_bg.wasm", import.meta.url));
await init({ module_or_path: wasm });
const fixture = new Uint8Array(await readFile(new URL("../../../fixtures/sample-3-page.pdf", import.meta.url)));

test("the shared wasm core reads the PDF fixture", () => {
  assert.equal(pdfPageCount(fixture), 3);
});

test("the shared wasm core extracts pages", () => {
  const extracted = extractPdfPages(fixture, new Uint32Array([2, 1]));
  assert.equal(pdfPageCount(extracted), 2);
});

test("the shared wasm core merges PDFs", () => {
  const merged = mergePdfs([fixture, fixture]);
  assert.equal(pdfPageCount(merged), 6);
});

test("the shared wasm core rotates pages", () => {
  const rotated = rotatePdfPages(fixture, new Uint32Array([]), 90n);
  assert.equal(pdfPageCount(rotated), 3);
})