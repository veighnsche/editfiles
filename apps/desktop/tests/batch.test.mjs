import test from "node:test";
import assert from "node:assert/strict";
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

function batchSettings(kind, images = {}, media = {}) {
  return {
    kind,
    destinationRef: "files",
    images: { operation: "resize", resizeMode: "pixels", width: 100, height: 100, percent: 50, preserve: true, allowUpscale: false, format: "source", quality: 80, ...images },
    media: { operation: "compress", quality: "balanced", maxHeight: "source", audioBitrate: 160, resizeMode: "percent", width: 0, height: 0, percent: 50, preserve: true, allowUpscale: false, quarterTurns: 1, flipH: false, flipV: false, speed: 2, format: "mp4", ...media },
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
