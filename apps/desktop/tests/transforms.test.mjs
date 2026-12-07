import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TRANSFORMS,
  TRANSFORM_IDS,
  initialSettings,
  needsPanel,
  transformMenu,
  transformsFor,
  firstOption,
} from "../src/lib/workspaces/transforms.ts";
import { capabilitiesFor } from "../src/lib/workspaces/capabilities.ts";

test("the native Transform menu has the same ids, labels, groups, submenus and order", () => {
  const source = readFileSync(new URL("../src-tauri/src/menu.rs", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("pub const TRANSFORM_ITEMS"), source.indexOf("];", source.indexOf("pub const TRANSFORM_ITEMS")));
  const native = [...block.matchAll(/\("([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)", "([^"]*)"\)/g)].map(([, id, label, kind, group, submenu]) => ({ id, label, kind, group, submenu }));
  assert.deepEqual(native, TRANSFORMS.map(({ id, label, kind, group, submenu }) => ({ id, label, kind, group, submenu: submenu ?? "" })));
});

test("Spreadsheet and Text list their transforms in the capability record", () => {
  assert.deepEqual(capabilitiesFor("table", "csv").transforms, TRANSFORM_IDS.table);
  assert.deepEqual(capabilitiesFor("text", "txt").transforms, transformsFor("text", "txt").map((def) => def.id));
  assert.ok(!capabilitiesFor("text", "txt").transforms.includes("validate"));
  assert.ok(capabilitiesFor("text", "json").transforms.includes("validate"));
  assert.equal(TRANSFORM_IDS.text.length, transformsFor("text").length);
  assert.deepEqual(capabilitiesFor("image", "png").transforms, []);
});

test("items with settings open the panel, and labels say so with an ellipsis", () => {
  for (const def of TRANSFORMS) {
    assert.equal(needsPanel(def), def.label.endsWith("…"), def.id);
    if (def.mode === "convert" && def.kind === "text") assert.ok(def.settings[0].optionsFor("json").length, def.id);
    else if (def.mode === "convert") assert.equal(typeof def.convert(initialSettings(def)).format, "string");
    else if (def.mode === "combine") assert.equal(typeof def.combine(initialSettings(def)).kind, "string");
    else if (def.mode === "format") assert.ok(def.saveFormat, def.id);
    else if (def.mode !== "inspect" && def.mode !== "validate") assert.equal(typeof def.op(initialSettings(def)).kind, "string");
  }
});

test("buttons are named after the job", () => {
  const trim = TRANSFORMS.find((def) => def.id === "trim-spaces");
  assert.equal(trim.button({ changed: 1204, message: "" }), "Trim 1,204 cells");
  assert.equal(trim.button({ changed: 1, message: "" }), "Trim 1 cell");
  assert.equal(trim.button({ changed: 0, message: "" }), "Nothing to trim");
  assert.equal(trim.button(null), "Trim cells");
});

test("menus put a separator between groups", () => {
  const items = transformMenu("table", (def) => def.label, () => "—");
  assert.deepEqual(items, [
    "Inspect Columns…", "Trim Spaces…", "Remove Empty Rows", "Remove Duplicate Rows…", "Remove Empty Columns", "Even Out Rows", "Change Case…",
    "—",
    "Sort Rows…", "Filter Rows…", "Split Column…", "Join Columns…", "Transpose",
    "—",
    "Convert to…", "Append Files…", "Merge with File…", "Split File…",
  ]);
});

test("text menus fold into submenus when given a submenu builder", () => {
  const tree = (ext) =>
    transformMenu("text", (def) => def.label, () => "—", ext, (label, children) => ({ label, children }));
  const plain = tree("txt");
  assert.deepEqual(plain.filter((row) => typeof row !== "string").map((row) => row.label), [
    "Change Case", "Spaces and Characters", "Encode and Decode", "Line Endings and UTF-8",
  ]);
  assert.equal(plain.length, 11 + 2);
  const json = tree("json");
  assert.deepEqual(json.slice(0, 4), ["Pretty-Print…", "Minify", "Validate", "Convert to…"]);
  assert.equal(json.filter((row) => row !== "—").length, 9);
  assert.equal(tree("md").filter((row) => row !== "—").length, 12);
});

test("Combine items build their jobs from the panel", () => {
  const byId = (id) => TRANSFORMS.find((def) => def.id === id);
  const append = byId("append-files");
  assert.deepEqual(append.combine(initialSettings(append, { sourceColumn: true })), { kind: "append", source_column: true });
  assert.equal(append.button(null, { files: [] }), "Choose files to append");
  assert.equal(append.button(null, { files: ["a", "b"] }), "Append 2 files");
  const merge = byId("merge-file");
  assert.deepEqual(merge.combine(initialSettings(merge, { key: 2, otherKey: 1, how: "full" })), { kind: "merge", key: 2, other_key: 1, how: "full" });
  const split = byId("split-file");
  assert.deepEqual(split.combine(initialSettings(split, { by: "rows", every: "1,500" })), { kind: "split", by: "rows", column: 0, every: 1500 });
  assert.equal(split.button({ changed: 4, message: "" }), "Split into 4 files");
});

test("text items: line ops, case on the selection, and save formats", () => {
  const byId = (id) => TRANSFORMS.find((def) => def.id === id);
  assert.deepEqual(transformMenu("text", (def) => def.group, () => "—").filter((item, index, list) => item !== "—" && list.indexOf(item) === index), [
    "Structured", "Order lines", "Remove lines", "Change case", "Spaces and characters", "Base64", "URL", "Encoding", "Line endings",
  ]);
  const number = byId("number-lines");
  assert.deepEqual(number.op(initialSettings(number, { style: "padded", start: "10" })), { kind: "number-lines", style: "padded", start: 10 });
  assert.equal(byId("upper-case").range, "selection");
  assert.equal(byId("sort-lines").range, undefined);
  assert.equal(typeof byId("shuffle-lines").op({}).seed, "number");
  assert.deepEqual(byId("line-endings-crlf").saveFormat, { lineEnding: "CRLF" });
});

test("table ops carry the header choice and the panel's columns", () => {
  const byId = (id) => TRANSFORMS.find((def) => def.id === id);
  const sort = byId("sort-rows");
  assert.deepEqual(sort.op(initialSettings(sort, { keys: [{ column: 2, descending: true }] }), { header: false }), {
    kind: "sort-rows", header: false, keys: [{ column: 2, descending: true }],
  });
  const filter = byId("filter-rows");
  assert.deepEqual(filter.op(initialSettings(filter, { column: 1, keep: "remove", test: "is-empty" })), {
    kind: "filter-rows", header: true, column: 1, test: "is-empty", value: "", keep: false, ignore_case: true,
  });
  assert.equal(filter.settings.find((setting) => setting.key === "value").when({ test: "is-empty" }), false);
  assert.deepEqual(initialSettings(byId("change-case"), { column: 3, nope: 1 }), { column: 3, case: "upper" });
});

test("Convert to… names its button after the format and passes the writer's options", () => {
  const convert = TRANSFORMS.find((def) => def.id === "convert");
  const settings = initialSettings(convert, { format: "sql", tableName: " people " });
  assert.equal(convert.button(null, settings), "Convert to SQL");
  assert.equal(convert.button(null, initialSettings(convert)), "Convert to XLSX");
  assert.deepEqual(convert.convert(settings, { header: false, title: "a.csv" }), {
    format: "sql",
    options: { header: false, typed: true, table_name: "people", create_table: true, title: "a.csv" },
  });
  assert.equal(convert.settings.find((setting) => setting.key === "tableName").when({ format: "json" }), false);
});

test("structured items show only for their formats", () => {
  const ids = (ext) => transformsFor("text", ext).filter((def) => def.group === "Structured").map((def) => def.id);
  assert.deepEqual(ids("txt"), []);
  assert.deepEqual(ids("json"), ["pretty-print", "minify", "validate", "convert-text"]);
  assert.deepEqual(ids("yml"), ["validate", "convert-text"]);
  assert.deepEqual(ids("md"), ["convert-text"]);
  const convert = TRANSFORMS.find((def) => def.id === "convert-text");
  assert.equal(firstOption(convert, "format", "md"), "html");
  assert.equal(convert.button(null, { format: "pdf" }), "Convert to PDF");
  const pretty = TRANSFORMS.find((def) => def.id === "pretty-print");
  assert.deepEqual(pretty.op({ indent: "4" }, { header: false, ext: "xml" }), { kind: "pretty-print", format: "xml", indent: "4" });
});
