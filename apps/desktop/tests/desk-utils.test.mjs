import assert from "node:assert/strict";
import test from "node:test";
import { ACCEPT_ATTRIBUTE, kindForExtension, kindForFileName } from "../src/lib/desk/fileTypes.ts";
import { formatBytes } from "../src/lib/format.ts";

test("the browser picker and importer agree on supported extensions", () => {
  assert.match(ACCEPT_ATTRIBUTE, /\.pdf/);
  assert.match(ACCEPT_ATTRIBUTE, /\.csv/);
  assert.match(ACCEPT_ATTRIBUTE, /\.webp/);
  assert.match(ACCEPT_ATTRIBUTE, /\.zip/);
  assert.equal(kindForExtension("pdf"), "pdf");
  assert.equal(kindForExtension("jpeg"), "image");
  assert.equal(kindForExtension("heic"), "image");
  assert.equal(kindForExtension("tiff"), "image");
  assert.equal(kindForExtension("ico"), "image");
  assert.equal(kindForExtension("psd"), "image");
  assert.equal(kindForExtension("woff2"), "font");
  assert.equal(kindForExtension("tsv"), "table");
  assert.equal(kindForExtension("docx"), "document");
  assert.equal(kindForExtension("zip"), "archive");
  assert.equal(kindForExtension("7z"), "archive");
  assert.equal(kindForExtension("rar"), "archive");
  assert.equal(kindForExtension("md"), "text");
  assert.equal(kindForExtension("mp4"), "media");
  assert.equal(kindForExtension("wav"), "media");
  assert.equal(kindForExtension("mkv"), "media");
  assert.equal(kindForExtension("jsonl"), "text");
  assert.equal(kindForExtension("toml"), "text");
  assert.equal(kindForFileName("LICENSE"), "text");
  assert.equal(kindForFileName("Makefile"), "text");
  assert.equal(kindForFileName(".env.local"), "text");
  assert.equal(kindForFileName(".gitignore"), "text");
  assert.equal(kindForFileName("unknown.bin"), null);
});

test("byte formatting has stable user-facing units", () => {
  assert.equal(formatBytes(1), "1 B");
  assert.equal(formatBytes(2048), "2 KB");
  assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
  assert.equal(formatBytes(0), "0 B");
});
