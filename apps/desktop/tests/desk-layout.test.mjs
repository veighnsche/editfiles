import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPACT_MAX,
  MENU_ORDER,
  OVERFLOW_ORDER,
  PHONE_MAX,
  SHORT_DESK,
  deskModeFor,
  titleBarLayout,
} from "../src/lib/desk/layout.ts";

// docs/VISUAL_AUDIT.md 2.1 and 2.2: desk modes and narrow title bars.

test("the desk mode comes from the desk area's own size", () => {
  const cases = [
    [390, 788, "phone"], // phone portrait
    [844, 334, "compact"], // phone landscape: short
    [820, 1124, "compact"], // iPad portrait
    [1180, 764, "wide"], // iPad landscape
    [1024, 464, "compact"], // short laptop window
    [1440, 844, "wide"],
  ];
  for (const [w, h, mode] of cases) assert.equal(deskModeFor(w, h), mode, `${w}×${h}`);
  assert.equal(deskModeFor(PHONE_MAX - 1, 900), "phone");
  assert.equal(deskModeFor(PHONE_MAX, 900), "compact");
  assert.equal(deskModeFor(COMPACT_MAX - 1, 900), "compact");
  assert.equal(deskModeFor(COMPACT_MAX, SHORT_DESK), "wide");
  assert.equal(deskModeFor(COMPACT_MAX, SHORT_DESK - 1), "compact");
});

const TABLE = ["edit", "transform", "view"];
const PDF = ["edit", "view", "tools"];

test("title bars keep every menu inline while they fit", () => {
  for (const [effW, menus, mode] of [
    [900, TABLE, "wide"],
    [820, TABLE, "compact"],
    [820, PDF, "compact"],
    [640, TABLE, "compact"],
  ]) {
    const layout = titleBarLayout(effW, menus, mode, false);
    assert.deepEqual(layout.inline, menus, `${effW} ${mode}`);
    assert.deepEqual(layout.overflow, []);
    assert.equal(layout.showLabel, true);
    assert.equal(layout.helpInline, true);
    assert.equal(layout.more, false);
  }
});

test("narrow title bars move menus into ⋯ in menu-bar order, and drop the label last", () => {
  const floating = titleBarLayout(400, TABLE, "wide", false);
  assert.deepEqual(floating.inline, []);
  assert.deepEqual(floating.overflow, ["edit", "transform", "view"]);
  assert.equal(floating.showLabel, false);
  assert.equal(floating.helpInline, false);
  assert.equal(floating.more, true);

  const phone = titleBarLayout(390, TABLE, "phone", false);
  assert.deepEqual(phone.overflow, ["edit", "transform", "view"]);
  assert.equal(phone.showLabel, true);
  assert.deepEqual(phone.controls, ["close"]);

  const smallPhone = titleBarLayout(360, PDF, "phone", false);
  assert.deepEqual(smallPhone.overflow, ["edit", "view", "tools"]);
  assert.equal(smallPhone.showLabel, false);
});

test("window controls and the Example badge follow the mode", () => {
  assert.deepEqual(titleBarLayout(1200, TABLE, "wide", false).controls, ["min", "max", "close"]);
  assert.deepEqual(titleBarLayout(820, TABLE, "compact", false).controls, ["min", "close"]);
  assert.deepEqual(titleBarLayout(390, TABLE, "phone", false).controls, ["close"]);
  assert.equal(titleBarLayout(900, TABLE, "wide", false).showExample, true);
  assert.equal(titleBarLayout(899, TABLE, "wide", false).showExample, false);
  assert.equal(titleBarLayout(1200, TABLE, "compact", false).showExample, false);
});

test("page windows show the label, help and controls only", () => {
  const wide = titleBarLayout(1440, [], "wide", true);
  assert.deepEqual([wide.inline, wide.overflow, wide.showLabel, wide.helpInline, wide.more], [[], [], true, true, false]);
  const phone = titleBarLayout(390, [], "phone", true);
  assert.equal(phone.helpInline, false);
  assert.equal(phone.more, true);
});

test("File never moves into ⋯, and Transform moves last", () => {
  assert.ok(!OVERFLOW_ORDER.includes("file"));
  assert.equal(OVERFLOW_ORDER.at(-1), "transform");
  assert.equal(OVERFLOW_ORDER[0], "tools");
  assert.deepEqual([...OVERFLOW_ORDER].sort(), [...MENU_ORDER].sort());
});
