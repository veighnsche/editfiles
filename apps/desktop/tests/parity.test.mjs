import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SUPPORTED_EXTENSIONS } from "../src/lib/desk/fileTypes.ts";

test("every native-supported extension is accepted by the web app", () => {
  const native = readFileSync(new URL("../src/routes/+page.svelte", import.meta.url), "utf8");
  const match = native.match(/const SUPPORTED_EXTENSIONS = \[([\s\S]*?)\];/);
  assert.ok(match, "native extension list not found");
  const nativeExtensions = [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
  assert.ok(nativeExtensions.length > 0);
  const web = new Set(SUPPORTED_EXTENSIONS);
  const missing = nativeExtensions.filter((extension) => !web.has(extension));
  assert.deepEqual(missing, []);
});
