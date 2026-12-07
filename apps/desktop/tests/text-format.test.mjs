import assert from "node:assert/strict";
import test from "node:test";
import { describeTextBytes, findAll, isCodeExt, withLineEnding } from "../src/lib/workspaces/text/textFormat.ts";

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
