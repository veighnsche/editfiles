import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = new URL("../src/lib/workspaces", import.meta.url).pathname;
const forbidden = [
  "@tauri-apps",
  "$app/",
  "/desk/",
  "../platform/",
  "desk/state",
  "desk/storage",
  "desk/ui",
  "desk/menu",
];

function files(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith(".svelte") || path.endsWith(".ts") ? [path] : [];
  });
}

test("shared workspaces do not import platform or shell modules", () => {
  for (const path of files(root)) {
    const source = readFileSync(path, "utf8");
    for (const needle of forbidden) {
      assert.ok(!source.includes(needle), `${path} imports ${needle}`);
    }
  }
});
