import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  batchKindForPath,
  nameForPath,
} from "../src/lib/batch/batch.ts";

test("classifies batch inputs by real extension", () => {
  assert.equal(batchKindForPath("/tmp/photo.JPG"), "image");
  assert.equal(batchKindForPath("/tmp/clip.mp4"), "media");
  assert.equal(batchKindForPath("/tmp/sound.flac"), "media");
  assert.equal(batchKindForPath("/tmp/report.pdf"), null);
  assert.equal(batchKindForPath("/tmp/no-extension"), null);
});

test("uses the path basename in the queue", () => {
  assert.equal(nameForPath("/tmp/photos/one.png"), "one.png");
  assert.equal(nameForPath("C:\\Users\\demo\\clip.mp4"), "clip.mp4");
});

import { batchJobLabel, batchNameExample, batchOutputName } from "../src/lib/workspaces/batch/naming.ts";
import { canStripMetadata, describeRemovedMetadata } from "../src/lib/workspaces/image/metadata.ts";

function batchSettings(kind, images = {}, media = {}, data = {}) {
  return {
    kind,
    destinationRef: "files",
    images: { operation: "resize", resizeMode: "pixels", width: 100, height: 100, percent: 50, preserve: true, allowUpscale: false, format: "source", quality: 80, ...images },
    media: { operation: "compress", quality: "balanced", maxHeight: "source", audioBitrate: 160, resizeMode: "percent", width: 0, height: 0, percent: 50, preserve: true, allowUpscale: false, quarterTurns: 1, flipH: false, flipV: false, speed: 2, format: "mp4", ...media },
    data: { operation: "utf8", ...data },
  };
}

test("batch outputs are named the same way on both surfaces", () => {
  assert.equal(batchOutputName(batchSettings("images"), "photo.jpeg"), "photo-resized.jpg");
  assert.equal(batchOutputName(batchSettings("images", { operation: "convert", format: "webp" }), "photo.png"), "photo-converted.webp");
  assert.equal(batchOutputName(batchSettings("images", { operation: "convert", format: "source" }), "photo.png"), "photo-compressed.png");
  assert.equal(batchOutputName(batchSettings("media", {}, { operation: "convert", format: "mp3" }), "talk.wav"), "talk-converted.mp3");
  assert.equal(batchOutputName(batchSettings("images", { operation: "rotate", format: "webp" }), "photo.jpeg"), "photo-rotated.jpg");
  assert.equal(batchOutputName(batchSettings("images", { operation: "strip" }), "scan.gif"), "scan-clean.gif");
  assert.equal(batchJobLabel(batchSettings("images", { operation: "strip" }), [{ ref: "a", name: "a.jpg", bytes: 1, kind: "image" }]), "Remove metadata from 1 image");
  assert.equal(batchNameExample(batchSettings("media", {}, { operation: "speed" }), "clip.mp4"), "clip.mp4 → clip-speed.mp4");
});

test("the start button names the job", () => {
  const items = (names) => names.map((name) => ({ ref: name, name, bytes: 1, kind: "media" }));
  assert.equal(batchJobLabel(batchSettings("images"), [{ ref: "a", name: "a.jpg", bytes: 1, kind: "image" }]), "Resize 1 image");
  assert.equal(batchJobLabel(batchSettings("media", {}, { operation: "convert" }), items(["a.wav", "b.mp3"])), "Convert 2 audio files");
  assert.equal(batchJobLabel(batchSettings("media"), items(["a.mp4", "b.wav"])), "Compress 2 files");
  assert.equal(batchJobLabel(batchSettings("media", {}, { operation: "speed" }), items(["a.mp4"])), "Change speed of 1 video");
});

test("strip metadata says what it removed", () => {
  assert.ok(canStripMetadata("GIF") && !canStripMetadata("bmp"));
  assert.equal(
    describeRemovedMetadata(["exif", "comment"]),
    "Removed camera details, dates and location (EXIF) and comments. The picture, its orientation and the color profile are unchanged.",
  );
  assert.match(describeRemovedMetadata([]), /^No metadata was found/);
});

import { DATA_OPERATIONS, dataEngine } from "../src/lib/workspaces/batch/dataBatch.ts";

test("text and spreadsheet batches name outputs like the Mac app and pick an engine per file", () => {
  const data = (operation) => batchSettings("data", {}, {}, { operation });
  assert.equal(batchOutputName(data("utf8"), "notes.txt"), "notes-utf8.txt");
  assert.equal(batchOutputName(data("csv-tsv"), "people.csv"), "people-converted.tsv");
  assert.equal(batchOutputName(data("csv-tsv"), "people.tsv"), "people-converted.csv");
  assert.equal(batchOutputName(data("to-xlsx"), "people.csv"), "people-converted.xlsx");
  assert.equal(batchOutputName(data("trim"), "book.ods"), "book-trimmed.xlsx");
  assert.equal(batchJobLabel(data("lf"), [{ name: "a.txt" }, { name: "b.md" }]), "Use LF line endings in 2 files");
  assert.equal(dataEngine("trim", "csv"), "table");
  assert.equal(dataEngine("trim", "txt"), "text");
  assert.equal(dataEngine("utf8", "csv"), "text");
  assert.deepEqual(dataEngine("utf8", "xlsx"), { skip: "Workbooks have no encoding or line endings to change" });
  assert.deepEqual(dataEngine("to-json", "txt"), { skip: "Not a spreadsheet file" });
  assert.deepEqual(dataEngine("pretty-json", "csv"), { skip: "Not a JSON file" });
  assert.equal(dataEngine("pretty-json", "geojson"), "text");
  // The Mac app's suffixes (src-tauri/src/batch_data.rs) match.
  const native = readFileSync(new URL("../src-tauri/src/batch_data.rs", import.meta.url), "utf8");
  for (const op of DATA_OPERATIONS) assert.ok(native.includes(`=> "${op.suffix}"`), op.value);
});
