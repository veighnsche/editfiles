import assert from "node:assert/strict";
import test from "node:test";
import { capabilitiesFor } from "../src/lib/workspaces/capabilities.ts";

test("Save writes in place only where the format can be written back", () => {
  assert.equal(capabilitiesFor("text", "txt").save, "in-place");
  assert.equal(capabilitiesFor("table", "csv").save, "in-place");
  assert.equal(capabilitiesFor("table", "TSV").save, "in-place");
  assert.equal(capabilitiesFor("table", "xlsx").save, "export-only");
  assert.equal(capabilitiesFor("pdf", "pdf").save, "in-place");
  assert.equal(capabilitiesFor("image", "jpg").save, "in-place");
  assert.equal(capabilitiesFor("image", "heic").save, "export-only");
  assert.equal(capabilitiesFor("image", "svg").save, "export-only");
  assert.equal(capabilitiesFor("media", "mp3").save, "in-place");
  assert.equal(capabilitiesFor("document", "docx").save, "none");
  assert.equal(capabilitiesFor("font", "ttf").save, "none");
  assert.equal(capabilitiesFor("archive", "zip").save, "none");
});

test("read-only and export-only formats offer no Save a Copy", () => {
  assert.equal(capabilitiesFor("table", "xlsx").saveCopy, false);
  assert.equal(capabilitiesFor("archive", "zip").saveCopy, false);
  assert.equal(capabilitiesFor("text", "md").saveCopy, true);
});

test("print, find and zoom are only offered where the workspace supports them", () => {
  assert.equal(capabilitiesFor("archive", "zip").print, false);
  assert.equal(capabilitiesFor("media", "mp4").print, false);
  assert.equal(capabilitiesFor("pdf").find, true);
  assert.equal(capabilitiesFor("image", "png").find, false);
  assert.equal(capabilitiesFor("font", "otf").zoom, false);
});

test("media export keeps the source format available", () => {
  const formats = capabilitiesFor("media", "mp3").export.formats.map((format) => format.ext);
  assert.ok(formats.includes("mp3"));
  assert.ok(formats.includes("mov"));
});
