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
