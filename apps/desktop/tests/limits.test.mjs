import assert from "node:assert/strict";
import test from "node:test";
import {
  LIMITS,
  cancelledMessage,
  formatLimit,
  hostPlace,
  kindLabel,
  openLimit,
  operationLimit,
  readOnlyAbove,
  readOnlyMessage,
  sizeHelpLines,
  sizesHelp,
  softWarning,
  storageMessage,
  tooLargeAtOpen,
  tooLargeForOperation,
} from "../src/lib/limits.ts";
import { ACTIONS, SIZE, retiredPhrasesIn } from "../src/lib/vocabulary.ts";

test("limits.json is keyed by kind, host and operation", () => {
  assert.equal(LIMITS.version, 1);
  assert.equal(openLimit("pdf", "native"), 2 * 1024 * 1024 * 1024);
  assert.equal(openLimit("pdf", "web"), 2 * 1024 * 1024 * 1024);
  assert.equal(openLimit("video", "native"), null, "video has no app cap");
  assert.equal(openLimit("archive", "native"), null, "a native archive has no app cap");
  assert.equal(operationLimit("pdf.split", "web"), 500);
  assert.equal(operationLimit("archive.extractFiles", "native"), 100_000);
});

test("the agreed words exist once", () => {
  assert.equal(ACTIONS.cancel, "Cancel");
  assert.equal(ACTIONS.goToLine, "Go to Line…");
  assert.equal(SIZE.readOnly, "Read-only");
  assert.equal(SIZE.desktopApp, "the desktop app");
  assert.deepEqual(retiredPhrasesIn("This PDF is larger than the preview limit."), ["preview limit"]);
  assert.deepEqual(retiredPhrasesIn("This archive is over the browser limit."), ["browser limit"]);
  assert.deepEqual(retiredPhrasesIn("The import limit is 2 GB."), ["import limit"]);
});

test("refused at open says the size, the cap, the place and the next step", () => {
  assert.equal(
    tooLargeAtOpen({ kind: "video", size: 3.4 * 1024 ** 3, host: "web", cap: 2 * 1024 ** 3, nextStep: "Open it in the desktop app." }),
    "This video is 3.4 GB. EditFiles opens videos up to 2.0 GB in the browser. Open it in the desktop app.",
  );
  assert.equal(
    tooLargeAtOpen({ kind: "pdf", size: 3 * 1024 * 1024 * 1024, host: "native" }),
    "This PDF is 3.0 GB. EditFiles opens PDFs up to 2.0 GB here. Use a smaller PDF.",
  );
  assert.equal(hostPlace("native"), "here");
  assert.equal(hostPlace("web"), "in the browser");
  assert.equal(kindLabel("pdf", true), "PDFs");
  assert.equal(kindLabel("audio"), "audio file");
});

test("refused for one operation names the operation, kind, cap and unit", () => {
  assert.equal(
    tooLargeForOperation({ operation: "pdf.split", host: "web" }),
    "Split Every Page works on PDFs up to 500 pages in the browser.",
  );
  assert.equal(
    tooLargeForOperation({ operation: "archive.extractFiles", host: "native" }),
    "Extract All works on archives up to 100,000 files.",
  );
  assert.equal(formatLimit("bytes", 512 * 1024 * 1024), "512.0 MB");
  assert.equal(formatLimit("pages", 500), "500 pages");
  assert.equal(formatLimit("files", 1), "1 file");
  assert.equal(formatLimit("megapixels", 40), "40 MP");
});

test("read-only, storage, soft warning and cancel match their patterns", () => {
  assert.equal(
    readOnlyMessage(1.2 * 1024 ** 3, 64 * 1024 * 1024),
    "This file is 1.2 GB, so it opens read-only. Editing works on files up to 64.0 MB.",
  );
  assert.equal(readOnlyAbove("text"), 64 * 1024 * 1024);
  assert.equal(
    storageMessage({ name: "clip.mov", size: 3.1 * 1024 ** 3, free: 1.4 * 1024 ** 3 }),
    "There isn't enough browser storage for clip.mov (3.1 GB, 1.4 GB free). Remove files from the desk, or use the desktop app.",
  );
  assert.equal(
    softWarning("Converting", 6.2 * 1024 ** 3),
    "Converting on a 6.2 GB file can take a few minutes.",
  );
  assert.equal(cancelledMessage(), "Cancelled. Nothing was written.");
  assert.equal(
    cancelledMessage("1,204 of 5,000 files were extracted."),
    "Cancelled. 1,204 of 5,000 files were extracted.",
  );
});

test("Help's File sizes topic is generated from limits.json", () => {
  const lines = sizeHelpLines("native");
  assert.ok(lines.some((line) => line.startsWith("PDFs: up to 2.0 GB.")), lines.join("\n"));
  const webLines = sizeHelpLines("web");
  assert.ok(webLines.includes("Split Every Page: PDFs up to 500 pages."), webLines.join("\n"));
  const help = sizesHelp("web");
  assert.match(help, /^These are the limits in the browser\./);
  assert.match(help, /PDFs: up to 2\.0 GB\./);
  assert.deepEqual(retiredPhrasesIn(help), []);
});
