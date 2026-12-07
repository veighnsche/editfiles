import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { readFontInfo } from "../src/lib/workspaces/font/fontInfo.ts";

function nameTable(records) {
  const strings = [];
  let offset = 0;
  const heads = records.map(([id, text]) => {
    const bytes = Buffer.alloc(text.length * 2);
    for (let i = 0; i < text.length; i += 1) bytes.writeUInt16BE(text.charCodeAt(i), i * 2);
    strings.push(bytes);
    const head = Buffer.alloc(12);
    head.writeUInt16BE(3, 0); head.writeUInt16BE(1, 2); head.writeUInt16BE(0x409, 4);
    head.writeUInt16BE(id, 6); head.writeUInt16BE(bytes.length, 8); head.writeUInt16BE(offset, 10);
    offset += bytes.length;
    return head;
  });
  const top = Buffer.alloc(6);
  top.writeUInt16BE(0, 0); top.writeUInt16BE(records.length, 2); top.writeUInt16BE(6 + records.length * 12, 4);
  return Buffer.concat([top, ...heads, ...strings]);
}

function maxp(glyphs) {
  const table = Buffer.alloc(6);
  table.writeUInt32BE(0x00005000, 0);
  table.writeUInt16BE(glyphs, 4);
  return table;
}

const NAME = nameTable([[1, "Sample Sans"], [2, "Bold"], [4, "Sample Sans Bold"], [5, "Version 1.200"]]);
const MAXP = maxp(321);

function sfnt() {
  const tables = [["maxp", MAXP], ["name", NAME]];
  const head = Buffer.alloc(12 + tables.length * 16);
  head.writeUInt32BE(0x00010000, 0);
  head.writeUInt16BE(tables.length, 4);
  let offset = head.length;
  tables.forEach(([tag, data], i) => {
    head.write(tag, 12 + i * 16, "latin1");
    head.writeUInt32BE(offset, 12 + i * 16 + 8);
    head.writeUInt32BE(data.length, 12 + i * 16 + 12);
    offset += data.length;
  });
  return new Uint8Array(Buffer.concat([head, ...tables.map(([, data]) => data)]));
}

function woff() {
  const tables = [["maxp", MAXP, MAXP], ["name", NAME, deflateSync(NAME)]];
  const head = Buffer.alloc(44 + tables.length * 20);
  head.write("wOFF", 0, "latin1");
  head.writeUInt16BE(tables.length, 12);
  let offset = head.length;
  tables.forEach(([tag, raw, stored], i) => {
    const at = 44 + i * 20;
    head.write(tag, at, "latin1");
    head.writeUInt32BE(offset, at + 4);
    head.writeUInt32BE(stored.length, at + 8);
    head.writeUInt32BE(raw.length, at + 12);
    offset += stored.length;
  });
  return new Uint8Array(Buffer.concat([head, ...tables.map(([, , stored]) => stored)]));
}

test("reads a TrueType font's names and glyph count", async () => {
  assert.deepEqual(await readFontInfo(sfnt(), "ttf"), {
    format: "TTF",
    family: "Sample Sans",
    style: "Bold",
    fullName: "Sample Sans Bold",
    version: "1.200",
    glyphs: 321,
  });
});

test("reads a WOFF font through its compressed tables", async () => {
  const info = await readFontInfo(woff(), "woff");
  assert.equal(info.format, "WOFF");
  assert.equal(info.family, "Sample Sans");
  assert.equal(info.glyphs, 321);
});

test("WOFF2 and unknown bytes give only the format", async () => {
  assert.deepEqual(await readFontInfo(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 0, 0, 0, 0, 0, 0, 0]), "woff2"), { format: "WOFF2" });
  assert.deepEqual(await readFontInfo(new Uint8Array(20), "ttf"), { format: "TTF" });
});
