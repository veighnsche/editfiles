import assert from "node:assert/strict";
import test from "node:test";
import { readStoredZip, storedZip } from "../src/lib/desk/backupZip.ts";
import { parseManifestData } from "../src/lib/desk/backupCodec.ts";

test("a stored backup ZIP round-trips its entries", async () => {
  const first = new TextEncoder().encode("first file\n".repeat(1000));
  const second = new Uint8Array([0, 1, 2, 250, 255]);
  const zip = await storedZip([
    { name: "manifest.json", blob: new Blob([JSON.stringify({ hello: "world" })]) },
    { name: "files/a", blob: new Blob([first]) },
    { name: "files/b", blob: new Blob([second]) },
  ]);
  assert.equal(zip.type, "application/zip");
  assert.ok(zip.size > first.length + second.length);
  const entries = await readStoredZip(zip, ["manifest.json", "files/a", "files/b"]);
  assert.equal(JSON.parse(await entries.get("manifest.json").blob.text()).hello, "world");
  assert.deepEqual(new Uint8Array(await entries.get("files/a").blob.arrayBuffer()), first);
  assert.deepEqual(new Uint8Array(await entries.get("files/b").blob.arrayBuffer()), second);
});

test("a v2 manifest validates and rejects unsafe ids", () => {
  const manifest = {
    format: "editfiles-backup",
    version: 2,
    exportedAt: "2026-12-07T00:00:00.000Z",
    prefs: { wallpaper: "01-still-lake", theme: "dark", welcomeSeen: true },
    workspace: { version: 1, windows: [], icons: {}, activeId: null, savedAt: 0 },
    docs: [{ id: "doc-1", name: "a.txt", kind: "text", ext: "txt", size: 1, source: "imported", createdAt: 0, updatedAt: 0 }],
    working: [],
  };
  assert.equal(parseManifestData(manifest).docs.length, 1);
  assert.throws(
    () => parseManifestData({ ...manifest, docs: [{ ...manifest.docs[0], id: "../escape" }] }),
    /unsafe file identifier/,
  );
});

test("a v2 backup file is recognized and its manifest is read", async () => {
  const manifest = {
    format: "editfiles-backup",
    version: 2,
    exportedAt: "2026-12-07T00:00:00.000Z",
    prefs: { wallpaper: "01-still-lake", theme: "dark", welcomeSeen: true },
    workspace: { version: 1, windows: [], icons: {}, activeId: null, savedAt: 0 },
    docs: [],
    working: [],
  };
  const zip = await storedZip([{ name: "manifest.json", blob: new Blob([JSON.stringify(manifest)]) }]);
  const file = new File([await zip.arrayBuffer()], "test.editfiles-backup");
  const { parseWorkspaceBackup } = await import("../src/lib/desk/backupCodec.ts");
  const parsed = await parseWorkspaceBackup(file);
  assert.equal(parsed.format, "editfiles-backup");
  assert.equal(parsed.version, 2);
  assert.equal(parsed.workspace.windows.length, 0);
});
