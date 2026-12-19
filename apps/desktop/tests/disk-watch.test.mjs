import assert from "node:assert/strict";
import test from "node:test";
import { createDiskWatcher, signaturesEqual } from "../src/lib/diskWatch.ts";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const sig = (overrides = {}) => ({
  exists: true,
  size: 100,
  modifiedMs: 1000,
  modifiedNanos: 123,
  inode: "42",
  ...overrides,
});

test("signaturesEqual detects inode and nanosecond changes even when size and ms match", () => {
  const a = sig();
  assert.equal(signaturesEqual(a, sig()), true);
  assert.equal(signaturesEqual(a, sig({ inode: "43" })), false);
  assert.equal(signaturesEqual(a, sig({ modifiedNanos: 124 })), false);
  assert.equal(signaturesEqual(a, sig({ exists: false })), false);
});

test("coalesces a rapid burst of agent writes into one reload after settle", async (t) => {
  let current = sig({ size: 10, modifiedMs: 1000 });
  let reloads = 0;
  const watcher = createDiskWatcher({
    readSignature: async () => current,
    hasUnsavedEdits: () => false,
    onReload: async () => {
      reloads += 1;
      return true;
    },
    onConflict: () => assert.fail("should not conflict"),
    pollMs: 5000,
    settleMs: 35,
  });
  t.after(() => watcher.stop());

  watcher.start("/tmp/demo.md");
  await sleep(10);
  assert.equal(reloads, 0);

  // Agent writes 3 times faster than the settle window.
  current = sig({ size: 20, modifiedMs: 1001 });
  await watcher.checkNow();
  await sleep(15);
  current = sig({ size: 30, modifiedMs: 1002 });
  await watcher.checkNow();
  await sleep(15);
  current = sig({ size: 40, modifiedMs: 1003 });
  await watcher.checkNow();
  assert.equal(reloads, 0, "must not reload mid-burst");

  // Once the agent pauses past settleMs, reloads cleanly once.
  await sleep(60);
  assert.equal(reloads, 1);
  watcher.stop();
});

test("retries automatically when a reload hits a transient read failure", async (t) => {
  let current = sig({ size: 10, modifiedMs: 1000 });
  let attempts = 0;
  const watcher = createDiskWatcher({
    readSignature: async () => current,
    hasUnsavedEdits: () => false,
    onReload: async () => {
      attempts += 1;
      return attempts >= 2;
    },
    onConflict: () => assert.fail("should not conflict"),
    pollMs: 5000,
    settleMs: 20,
    retryMs: 30,
  });
  t.after(() => watcher.stop());

  watcher.start("/tmp/demo.md");
  await sleep(10);

  current = sig({ size: 25, modifiedMs: 2000 });
  await watcher.checkNow();
  await sleep(110);
  assert.equal(attempts, 2, "should retry once after transient failure and then stop");

  await sleep(50);
  assert.equal(attempts, 2, "should not reload again after succeeding");
  watcher.stop();
});

test("tolerates transient atomic-replace unlink and recovers when file reappears", async (t) => {
  let current = sig({ size: 10, modifiedMs: 1000, inode: "1" });
  const missingEvents = [];
  let reloads = 0;

  const watcher = createDiskWatcher({
    readSignature: async () => current,
    hasUnsavedEdits: () => false,
    onReload: async () => {
      reloads += 1;
      return true;
    },
    onConflict: () => assert.fail("should not conflict"),
    onMissingChange: (missing) => missingEvents.push(missing),
    pollMs: 5000,
    settleMs: 20,
    missingThreshold: 2,
  });
  t.after(() => watcher.stop());

  watcher.start("/tmp/demo.md");
  await sleep(10);

  // Brief unlink during atomic replace (1 miss) followed by new inode.
  current = sig({ exists: false, size: 0, modifiedMs: 0, modifiedNanos: 0, inode: null });
  await watcher.checkNow();
  assert.deepEqual(missingEvents, [], "single transient unlink must not flash missing banner");

  current = sig({ size: 10, modifiedMs: 1000, inode: "2" });
  await sleep(70);
  assert.deepEqual(missingEvents, []);
  assert.equal(reloads, 1, "should reload the replacement file with new inode");
  watcher.stop();
});

test("reports persistent deletion and recovers cleanly if recreated", async (t) => {
  let current = sig({ size: 10, modifiedMs: 1000, inode: "1" });
  const missingEvents = [];
  let reloads = 0;

  const watcher = createDiskWatcher({
    readSignature: async () => current,
    hasUnsavedEdits: () => false,
    onReload: async () => {
      reloads += 1;
      return true;
    },
    onConflict: () => assert.fail("should not conflict"),
    onMissingChange: (missing) => missingEvents.push(missing),
    pollMs: 5000,
    settleMs: 20,
    missingThreshold: 2,
  });
  t.after(() => watcher.stop());

  watcher.start("/tmp/demo.md");
  await sleep(10);

  current = sig({ exists: false, size: 0, modifiedMs: 0, modifiedNanos: 0, inode: null });
  await watcher.checkNow();
  await sleep(40);
  assert.deepEqual(missingEvents, [true]);

  // Recreated later with same size/mtime still triggers recovery reload.
  current = sig({ size: 10, modifiedMs: 1000, inode: "1" });
  await watcher.checkNow();
  await sleep(50);
  assert.deepEqual(missingEvents, [true, false]);
  assert.equal(reloads, 1);
  watcher.stop();
});

test("never clobbers unsaved edits and suppresses reload during own saves", async (t) => {
  let current = sig({ size: 10, modifiedMs: 1000 });
  let unsaved = true;
  let conflicts = 0;
  let reloads = 0;

  const watcher = createDiskWatcher({
    readSignature: async () => current,
    hasUnsavedEdits: () => unsaved,
    onReload: async () => {
      reloads += 1;
      return true;
    },
    onConflict: () => {
      conflicts += 1;
    },
    pollMs: 5000,
    settleMs: 20,
  });
  t.after(() => watcher.stop());

  watcher.start("/tmp/demo.md");
  await sleep(10);

  // External change while user has unsaved edits -> conflict, no reload.
  current = sig({ size: 50, modifiedMs: 2000 });
  await watcher.checkNow();
  assert.equal(conflicts, 1);
  assert.equal(reloads, 0);

  // User saves their own edits -> must not trigger a self-reload.
  unsaved = false;
  watcher.beginSave();
  current = sig({ size: 60, modifiedMs: 3000 });
  await watcher.checkNow();
  await watcher.endSave("/tmp/demo.md");
  await sleep(40);
  assert.equal(reloads, 0);
  watcher.stop();
});
