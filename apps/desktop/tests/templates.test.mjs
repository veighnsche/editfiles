import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceNumber,
  buildSnapshot,
  emptyForm,
  exampleForm,
  fileStem,
  formDataFile,
  formatNumber,
  hasContent,
  loadDraft,
  localeDefaults,
  missingHint,
  nextNumber,
  numberValue,
  parseFormData,
  saveDraft,
} from "../src/lib/workspaces/generator/templates.ts";
import { BLANK_OPTIONS, TEMPLATE_OPTIONS, isNewChoice } from "../src/lib/newChoices.ts";

function memoryStorage() {
  const map = new Map();
  return { get: (key) => map.get(key) ?? null, set: (key, value) => map.set(key, value), remove: (key) => map.delete(key) };
}

test("forms open empty, with the next number and locale defaults", () => {
  const form = emptyForm("invoice", { locale: "en-GB", number: "INV-0004" });
  assert.equal(form.fromName, "");
  assert.equal(form.toName, "");
  assert.equal(form.number, "INV-0004");
  assert.equal(form.paper, "a4");
  assert.equal(form.currency, "GBP");
  assert.equal(hasContent(form, "invoice"), false);
  assert.equal(emptyForm("receipt", { locale: "en-US" }).dueISO, "");
});

test("locale picks paper and currency", () => {
  assert.deepEqual(localeDefaults("en-US"), { paper: "us-letter", currency: "USD" });
  assert.deepEqual(localeDefaults("de-DE"), { paper: "a4", currency: "EUR" });
  assert.deepEqual(localeDefaults("ja-JP"), { paper: "a4", currency: "JPY" });
});

test("Fill with example keeps the number, currency and paper", () => {
  const empty = emptyForm("quote", { locale: "fr-FR", number: "QUO-0002" });
  const example = exampleForm("quote", empty);
  assert.equal(example.number, "QUO-0002");
  assert.equal(example.currency, "EUR");
  assert.equal(example.paper, "a4");
  assert.ok(hasContent(example, "quote"));
  assert.equal(missingHint(example, "quote"), null);
});

test("numbers count per template with their own prefix", () => {
  const storage = memoryStorage();
  assert.equal(nextNumber(storage, "invoice"), "INV-0001");
  advanceNumber(storage, "invoice", "INV-0001");
  assert.equal(nextNumber(storage, "invoice"), "INV-0002");
  assert.equal(nextNumber(storage, "receipt"), "REC-0001");
  advanceNumber(storage, "invoice", "INV-0041");
  assert.equal(nextNumber(storage, "invoice"), "INV-0042");
  assert.equal(formatNumber("quote", 7), "QUO-0007");
  assert.equal(numberValue("A-12"), 12);
  assert.equal(nextNumber(storage, "resume"), "");
});

test("a gentle hint for a document with no client or items", () => {
  const form = emptyForm("invoice", { locale: "en-US" });
  assert.equal(missingHint(form, "invoice"), "This invoice has no client or items yet.");
  form.toName = "Acme";
  assert.equal(missingHint(form, "invoice"), "This invoice has no items yet.");
  assert.equal(missingHint(form, "resume"), null);
});

test("form data round-trips and tolerates old or odd files", () => {
  const form = exampleForm("receipt", emptyForm("receipt", { locale: "en-US", number: "REC-0003" }));
  const back = parseFormData(formDataFile(form, "receipt"), "en-US");
  assert.equal(back.mode, "receipt");
  assert.deepEqual(back.form, form);

  const partial = parseFormData(
    JSON.stringify({ type: "editfiles-template", version: 1, mode: "resume", form: { resumeName: "Kim", items: "nope", paper: "a3" } }),
    "en-US",
  );
  assert.equal(partial.form.resumeName, "Kim");
  assert.ok(Array.isArray(partial.form.items));
  assert.equal(partial.form.paper, "us-letter");

  assert.throws(() => parseFormData("{}", "en-US"), /not EditFiles form data/);
  assert.throws(() => parseFormData("not json", "en-US"), /not EditFiles form data/);
});

test("drafts are kept per template", () => {
  const storage = memoryStorage();
  const form = emptyForm("invoice", { locale: "en-US" });
  form.toName = "Acme";
  saveDraft(storage, "invoice", form);
  assert.equal(loadDraft(storage, "invoice", "en-US")?.toName, "Acme");
  assert.equal(loadDraft(storage, "quote", "en-US"), null);
});

test("the Typst data carries the template's wording and the paper", () => {
  const form = exampleForm("document", emptyForm("document", { locale: "en-GB" }));
  const data = JSON.parse(buildSnapshot(form, "document", "en-GB"));
  assert.equal(data.kind, "document");
  assert.equal(data.paper, "a4");
  assert.equal(data.document.paragraphs.length, 2);
  const receipt = JSON.parse(buildSnapshot(emptyForm("receipt", { locale: "en-US" }), "receipt", "en-US"));
  assert.equal(receipt.due, "");
  assert.deepEqual(receipt.items, []);
  assert.equal(fileStem(form, "document"), "Project update");
  assert.equal(fileStem(emptyForm("invoice", { locale: "en-US", number: "INV-0009" }), "invoice"), "Invoice INV-0009");
});

test("the New chooser offers blanks and every template once", () => {
  const ids = [...BLANK_OPTIONS, ...TEMPLATE_OPTIONS].map((option) => option.id);
  assert.deepEqual(ids, ["text", "spreadsheet", "document", "invoice", "quote", "receipt", "resume", "qr", "vcard"]);
  assert.ok(isNewChoice("vcard"));
  assert.ok(!isNewChoice("generator"));
});
