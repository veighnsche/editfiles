import assert from "node:assert/strict";
import test from "node:test";
import {
  base64ToBytes,
  bytesToBase64,
  mimeFor,
  parseWorkspaceBackupData,
} from "../src/lib/desk/backupCodec.ts";

function validBackup() {
  return {
    format: "editfiles-workspace",
    version: 1,
    exportedAt: "2026-12-06T00:00:00.000Z",
    prefs: { wallpaper: "01-still-lake", theme: "dark", welcomeSeen: true },
    workspace: { version: 1, windows: [], icons: {}, activeId: null, savedAt: 0 },
    docs: [],
    working: [],
  };
}

test("workspace backups validate and base64 round-trip", () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 255]);
  assert.deepEqual([...base64ToBytes(bytesToBase64(bytes))], [...bytes]);
  const parsed = parseWorkspaceBackupData(validBackup());
  assert.equal(parsed.format, "editfiles-workspace");
});

test("workspace backups reject unknown versions and unsafe identifiers", () => {
  assert.throws(() => parseWorkspaceBackupData({ ...validBackup(), version: 2 }), /different EditFiles version/);
  const backup = validBackup();
  backup.docs = [{
    meta: { id: "../escape", name: "bad.txt", kind: "text", ext: "txt", size: 1, source: "imported", createdAt: 0, updatedAt: 0 },
    data: "",
  }];
  assert.throws(() => parseWorkspaceBackupData(backup), /unsafe file identifier/);
});

test("backup MIME mapping preserves the file kind", () => {
  assert.equal(mimeFor({ id: "a", name: "a.pdf", kind: "pdf", ext: "pdf", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }), "application/pdf");
  assert.equal(mimeFor({ id: "b", name: "b.tsv", kind: "table", ext: "tsv", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }), "text/tab-separated-values");
  assert.equal(mimeFor({ id: "c", name: "c.jpg", kind: "image", ext: "jpg", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }), "image/jpeg");
  assert.equal(mimeFor({ id: "d", name: "d.docx", kind: "document", ext: "docx", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(mimeFor({ id: "e", name: "e.zip", kind: "archive", ext: "zip", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }), "application/zip");
  assert.equal(mimeFor({ id: "f", name: "f.rar", kind: "archive", ext: "rar", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }), "application/vnd.rar");
  assert.equal(mimeFor({ id: "g", name: "g.heic", kind: "image", ext: "heic", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }), "image/heic");
  assert.equal(mimeFor({ id: "h", name: "h.tiff", kind: "image", ext: "tiff", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }), "image/tiff");
  assert.equal(mimeFor({ id: "i", name: "i.woff2", kind: "font", ext: "woff2", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }), "font/woff2");
});
