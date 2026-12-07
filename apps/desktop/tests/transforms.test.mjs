import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TRANSFORMS,
  TRANSFORM_IDS,
  initialSettings,
  needsPanel,
  transformMenu,
} from "../src/lib/workspaces/transforms.ts";
import { capabilitiesFor } from "../src/lib/workspaces/capabilities.ts";

test("the native Transform menu has the same ids, labels and order", () => {
  const source = readFileSync(new URL("../src-tauri/src/menu.rs", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("pub const TRANSFORM_ITEMS"), source.indexOf("];", source.indexOf("pub const TRANSFORM_ITEMS")));
  const native = [...block.matchAll(/\("([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)"\)/g)].map(([, id, label, kind, group]) => ({ id, label, kind, group }));
  assert.deepEqual(native, TRANSFORMS.map(({ id, label, kind, group }) => ({ id, label, kind, group })));
});

test("Spreadsheet and Text list their transforms in the capability record", () => {
  assert.deepEqual(capabilitiesFor("table", "csv").transforms, TRANSFORM_IDS.table);
  assert.deepEqual(capabilitiesFor("text", "txt").transforms, TRANSFORM_IDS.text);
  assert.deepEqual(capabilitiesFor("image", "png").transforms, []);
});

test("items with settings open the panel, and labels say so with an ellipsis", () => {
  for (const def of TRANSFORMS) {
    assert.equal(needsPanel(def), def.label.endsWith("…"), def.id);
    assert.equal(typeof def.op(initialSettings(def)).kind, "string");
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
    "Trim Spaces…", "Remove Empty Rows", "Remove Duplicate Rows…", "Remove Empty Columns", "Even Out Rows", "Change Case…",
    "—",
    "Sort…", "Filter Rows…", "Split Column…", "Join Columns…", "Transpose",
  ]);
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
