import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { COMPACT_MAX, NARROW_MAX } from "../src/lib/workspaces/layout.ts";

// docs/VISUAL_AUDIT.md 2.3: workspaces answer to their window's width through the named
// `workspace` container, never the viewport.

const root = new URL("../src/lib/workspaces", import.meta.url).pathname;

function files(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(svelte|css|ts)$/.test(path) ? [path] : [];
  });
}

test("layout.css uses the same breakpoints as layout.ts", () => {
  const css = readFileSync(join(root, "layout.css"), "utf8");
  assert.ok(css.includes(`@container workspace (max-width: ${COMPACT_MAX}px)`));
  assert.ok(css.includes(`@container workspace (max-width: ${NARROW_MAX}px)`));
});

test("workspaces use no viewport width rules", () => {
  for (const path of files(root)) {
    assert.ok(!/@media\s*\(max-width/.test(readFileSync(path, "utf8")), `${path} has a viewport width rule`);
  }
});

test("every container query in a workspace is named", () => {
  for (const path of files(root)) {
    // MediaTimeline keeps its own unnamed container for the timeline's width.
    if (path.endsWith("MediaTimeline.svelte")) continue;
    for (const match of readFileSync(path, "utf8").matchAll(/@container\s+([^{]*)\{/g)) {
      assert.match(match[1], /^workspace\s*\(/, `${path}: @container ${match[1].trim()}`);
    }
  }
});

test("the desk window body and the native main area are the workspace container", () => {
  const desk = readFileSync(new URL("../src/lib/desk/desk.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../src/lib/app.css", import.meta.url), "utf8");
  assert.match(desk, /\.desk-window-body\s*\{[^}]*container:\s*workspace\s*\/\s*inline-size/);
  assert.match(app, /\.main\{[^}]*container:\s*workspace\s*\/\s*inline-size/);
});
