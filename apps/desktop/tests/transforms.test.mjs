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
  const native = [...block.matchAll(/\("([^"]+)", "([^"]+)", "([^"]+)"\)/g)].map(([, id, label, kind]) => ({ id, label, kind }));
  assert.deepEqual(native, TRANSFORMS.map(({ id, label, kind }) => ({ id, label, kind })));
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
  assert.deepEqual(items, ["Trim Spaces…", "Remove Empty Rows"]);
});
