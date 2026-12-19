import assert from "node:assert/strict";
import test from "node:test";
import { describeTextBytes, detectClipboardTextFormat, findAll, isCodeExt, looksLikeTextBytes, looksMinified, withLineEnding, countText, findPattern } from "../src/lib/workspaces/text/textFormat.ts";
import { buildJsonTree, defaultExpanded, flattenTree } from "../src/lib/workspaces/text/structuredTree.ts";

const bytes = (text) => new TextEncoder().encode(text);

test("describes encoding and line endings like the Mac app's save", () => {
  assert.deepEqual(describeTextBytes(bytes("a\nb\n")), { encoding: "UTF-8", lineEnding: "LF" });
  assert.deepEqual(describeTextBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a])), {
    encoding: "UTF-8 with BOM",
    lineEnding: "CRLF",
  });
  assert.equal(describeTextBytes(new Uint8Array([0xff, 0xfe, 0x61, 0])).encoding, "UTF-16 LE");
  assert.equal(describeTextBytes(new Uint8Array([0x63, 0x61, 0x66, 0xe9])).encoding, "Legacy encoding");
});

test("puts the file's own line endings back", () => {
  assert.equal(withLineEnding("a\nb", "CRLF"), "a\r\nb");
  assert.equal(withLineEnding("a\r\nb", "LF"), "a\nb");
});

test("finds every match, with or without case", () => {
  assert.deepEqual(findAll("Cat cat CAT", "cat", false), [[0, 3], [4, 7], [8, 11]]);
  assert.deepEqual(findAll("Cat cat CAT", "cat", true), [[4, 7]]);
  assert.deepEqual(findAll("abc", "", false), []);
});

test("code and data files are monospace; prose is not", () => {
  assert.equal(isCodeExt("JSON"), true);
  assert.equal(isCodeExt("md"), false);
  assert.equal(isCodeExt("txt"), false);
});

test("Find with a pattern skips empty matches and reports bad patterns", () => {
  const pattern = findPattern("(\\d+)-(\\w)", false);
  assert.deepEqual(findAll("a 12-b 3-C x", pattern, false), [[2, 6], [7, 10]]);
  assert.deepEqual(findAll("abc", findPattern("x*", false), false), []);
  assert.ok(findPattern("(", false) instanceof Error);
});

test("counts words and characters as people do", () => {
  assert.deepEqual(countText("  Hello  wide\nworld 👋 "), { words: 4, characters: 22 });
  assert.deepEqual(countText(""), { words: 0, characters: 0 });
});

test("sniffs plain text and rejects binary bytes", () => {
  assert.equal(looksLikeTextBytes(new Uint8Array()), true);
  assert.equal(looksLikeTextBytes(bytes('{"ok": true, "name": "café"}\n')), true);
  assert.equal(looksLikeTextBytes(new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00])), true);
  assert.equal(looksLikeTextBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])), false);
  assert.equal(looksLikeTextBytes(new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06])), false);
});

test("detects minified JSON and XML for non-destructive formatted view", () => {
  const denseJson = JSON.stringify({ users: Array.from({ length: 8 }, (_, i) => ({ id: i, name: `user-${i}` })) });
  assert.equal(looksMinified(denseJson, "json"), true);
  assert.equal(looksMinified(JSON.stringify({ a: 1, b: 2 }, null, 2), "json"), false);
  const denseXml = `<root>${"<item id=\"1\"><name>Alpha</name></item>".repeat(8)}</root>`;
  assert.equal(looksMinified(denseXml, "xml"), true);
  assert.equal(looksMinified("<root>\n  <item>Alpha</item>\n  <item>Beta</item>\n</root>", "xml"), false);
});

test("detects clipboard text format for New from Clipboard", () => {
  assert.deepEqual(detectClipboardTextFormat('{"ok": true}'), { ext: "json", name: "Clipboard.json" });
  assert.deepEqual(detectClipboardTextFormat('<?xml version="1.0"?><feed><item/></feed>'), { ext: "xml", name: "Clipboard.xml" });
  assert.deepEqual(detectClipboardTextFormat("<!DOCTYPE html><html><body>Hi</body></html>"), { ext: "html", name: "Clipboard.html" });
  assert.deepEqual(detectClipboardTextFormat("# Notes\n\n- First item\n- Second item\n"), { ext: "md", name: "Clipboard.md" });
  assert.deepEqual(detectClipboardTextFormat("Just plain notes"), { ext: "txt", name: "Clipboard.txt" });
});

test("builds a filterable JSON tree with accurate JSONPath and unescaped values", () => {
  const result = buildJsonTree(JSON.stringify({ user: { "full.name": "Ada Lovelace", url: "https://example.com" }, items: [10, 20] }));
  assert.equal(result.error, "");
  assert.ok(result.root);
  const expanded = defaultExpanded(result.root, 2);
  const all = flattenTree(result.root, expanded, "");
  const nameNode = all.find((node) => node.key === "full.name");
  assert.equal(nameNode?.path, '$.user["full.name"]');
  assert.equal(nameNode?.copyValue, "Ada Lovelace");
  const urlNode = all.find((node) => node.key === "url");
  assert.equal(urlNode?.url, "https://example.com");
  const filtered = flattenTree(result.root, new Set(), "lovelace");
  assert.ok(filtered.some((node) => node.key === "full.name"));
  assert.ok(filtered.some((node) => node.key === "user"));
});
