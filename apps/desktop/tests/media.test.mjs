import test from "node:test";
import assert from "node:assert/strict";
import {
  applyHistoryRedo,
  applyHistoryUndo,
  canPlayDirect,
  canStartBatch,
  formatBatchSummary,
  formatBytes,
  formatTimecode,
  parseTimecode,
  recordHistoryTransition,
  snapToFrame,
} from "../src/lib/media/media.ts";

function sampleInfo(overrides = {}) {
  return {
    duration: 10,
    start: 0,
    bytes: 500_000,
    rotation: 0,
    format: "MP4",
    container: "MP4",
    detail: "video: h264 · audio: aac",
    width: 1280,
    height: 720,
    audio: true,
    video: true,
    fps: 25,
    frames: 250,
    videoCodec: "h264",
    audioCodec: "aac",
    audioChannels: 2,
    audioRate: 44100,
    ...overrides,
  };
}

test("formats and parses media timecodes", () => {
  assert.equal(formatTimecode(0), "00:00.000");
  assert.equal(formatTimecode(65.125), "01:05.125");
  assert.equal(formatTimecode(3661.5), "1:01:01.500");
  assert.equal(parseTimecode("01:05.125"), 65.125);
  assert.equal(parseTimecode("12.5"), 12.5);
  assert.equal(parseTimecode("bad"), null);
  assert.equal(snapToFrame(1.03, 25), 1.04);
  assert.equal(formatBytes(1536), "2 KB");
});

test("routes direct playback vs proxy honestly", () => {
  assert.equal(canPlayDirect(sampleInfo(), "mp4"), true);
  assert.equal(canPlayDirect(sampleInfo({ videoCodec: "hevc" }), "mp4"), false);
  assert.equal(canPlayDirect(sampleInfo({ videoCodec: "wmv2" }), "wmv"), false);
  assert.equal(canPlayDirect(sampleInfo({ videoCodec: "h264" }), "mkv"), false);
  assert.equal(
    canPlayDirect(sampleInfo({ video: false, videoCodec: "", audioCodec: "mp3" }), "mp3"),
    true,
  );
  assert.equal(
    canPlayDirect(sampleInfo({ video: false, videoCodec: "", audioCodec: "opus" }), "ogg"),
    false,
  );
});

test("working-copy undo/redo state machine tracks range and applied edits", () => {
  let state = {
    versionIndex: 0,
    inPoint: 0,
    outPoint: 10,
    undoStack: [],
    redoStack: [],
  };

  state = recordHistoryTransition(state, { versionIndex: 0, inPoint: 2, outPoint: 8 });
  assert.equal(state.inPoint, 2);
  assert.equal(state.undoStack.length, 1);

  state = recordHistoryTransition(state, { versionIndex: 1, inPoint: 2, outPoint: 8 });
  assert.equal(state.versionIndex, 1);
  assert.equal(state.undoStack.length, 2);

  state = recordHistoryTransition(state, { versionIndex: 0, inPoint: 0, outPoint: 10 });
  assert.equal(state.versionIndex, 0);
  assert.equal(state.undoStack.length, 3);

  const afterUndo = applyHistoryUndo(state);
  assert.ok(afterUndo);
  assert.equal(afterUndo.versionIndex, 1);
  assert.equal(afterUndo.inPoint, 2);
  assert.equal(afterUndo.outPoint, 8);
  assert.equal(afterUndo.redoStack.length, 1);

  const afterRedo = applyHistoryRedo(afterUndo);
  assert.ok(afterRedo);
  assert.equal(afterRedo.versionIndex, 0);
  assert.equal(afterRedo.redoStack.length, 0);

  const undoneAgain = applyHistoryUndo(afterRedo);
  assert.ok(undoneAgain);
  const branched = recordHistoryTransition(undoneAgain, {
    versionIndex: 2,
    inPoint: 1,
    outPoint: 4,
  });
  assert.equal(branched.redoStack.length, 0);
  assert.equal(branched.versionIndex, 2);
});

test("batch dialog start guard and summary formatting", () => {
  assert.equal(canStartBatch(false, 0, "/tmp/out"), false);
  assert.equal(canStartBatch(false, 2, ""), false);
  assert.equal(canStartBatch(true, 2, "/tmp/out"), false);
  assert.equal(canStartBatch(false, 2, "/tmp/out"), true);

  const mixed = [
    {
      source: "/tmp/clip.mp4",
      destination: "/tmp/out/clip-resized.mp4",
      bytes: 120_000,
      width: 640,
      height: 360,
      duration: 5.0,
      error: null,
    },
    {
      source: "/tmp/tone.wav",
      destination: null,
      bytes: 0,
      width: 0,
      height: 0,
      duration: 0,
      error: "Resize is for video files with known dimensions.",
    },
  ];
  assert.equal(
    formatBatchSummary(mixed, false),
    "Batch finished: 1 of 2 files written.",
  );
  assert.equal(
    formatBatchSummary(mixed, true),
    "Batch canceled after 1 of 2 files.",
  );
});
