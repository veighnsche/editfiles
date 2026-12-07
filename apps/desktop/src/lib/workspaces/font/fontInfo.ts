// Reads a font's name, family, style, version and glyph count from its own tables (the
// `name` and `maxp` tables), for the font window's details. TTF, OTF and WOFF are read;
// WOFF2 needs Brotli, which browsers don't expose, so it returns only the format.

export interface FontInfo {
  format: string;
  fullName?: string;
  family?: string;
  style?: string;
  version?: string;
  glyphs?: number;
}

interface TableRef {
  offset: number;
  length: number;
  compLength: number;
}

function tag(view: DataView, at: number): string {
  return String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes.slice().buffer as ArrayBuffer]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The bytes of one table, inflated for WOFF. */
async function tableBytes(bytes: Uint8Array, table: TableRef | undefined): Promise<DataView | null> {
  if (!table || table.offset + table.compLength > bytes.length) return null;
  let data = bytes.subarray(table.offset, table.offset + table.compLength);
  if (table.compLength < table.length) data = await inflate(data);
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function readNames(view: DataView): Map<number, string> {
  const names = new Map<number, string>();
  const ranked = new Map<number, number>();
  const count = view.getUint16(2);
  const strings = view.getUint16(4);
  for (let i = 0; i < count; i += 1) {
    const at = 6 + i * 12;
    if (at + 12 > view.byteLength) break;
    const platform = view.getUint16(at);
    const language = view.getUint16(at + 4);
    const id = view.getUint16(at + 6);
    const length = view.getUint16(at + 8);
    const offset = strings + view.getUint16(at + 10);
    if (offset + length > view.byteLength) continue;
    // Prefer Windows English (UTF-16), then any Windows/Unicode, then Mac Roman.
    const rank = platform === 3 && language === 0x409 ? 3 : platform === 3 || platform === 0 ? 2 : platform === 1 ? 1 : 0;
    if (!rank || rank <= (ranked.get(id) ?? 0)) continue;
    let value = "";
    if (platform === 1) {
      for (let j = 0; j < length; j += 1) value += String.fromCharCode(view.getUint8(offset + j));
    } else {
      for (let j = 0; j + 1 < length; j += 2) value += String.fromCharCode(view.getUint16(offset + j));
    }
    names.set(id, value.trim());
    ranked.set(id, rank);
  }
  return names;
}

export async function readFontInfo(bytes: Uint8Array, ext: string): Promise<FontInfo> {
  const info: FontInfo = { format: ext.toUpperCase() };
  if (bytes.length < 12) return info;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = tag(view, 0);
  const tables = new Map<string, TableRef>();
  if (signature === "wOFF") {
    info.format = "WOFF";
    const count = view.getUint16(12);
    for (let i = 0; i < count; i += 1) {
      const at = 44 + i * 20;
      if (at + 20 > bytes.length) break;
      tables.set(tag(view, at), {
        offset: view.getUint32(at + 4),
        compLength: view.getUint32(at + 8),
        length: view.getUint32(at + 12),
      });
    }
  } else if (signature === "wOF2") {
    info.format = "WOFF2";
    return info;
  } else if (signature === "\0\u0001\0\0" || signature === "OTTO" || signature === "true") {
    info.format = signature === "OTTO" ? "OTF" : ext.toLowerCase() === "otf" ? "OTF" : "TTF";
    const count = view.getUint16(4);
    for (let i = 0; i < count; i += 1) {
      const at = 12 + i * 16;
      if (at + 16 > bytes.length) break;
      const length = view.getUint32(at + 12);
      tables.set(tag(view, at), { offset: view.getUint32(at + 8), length, compLength: length });
    }
  } else {
    return info;
  }
  try {
    const name = await tableBytes(bytes, tables.get("name"));
    if (name) {
      const names = readNames(name);
      info.family = names.get(16) || names.get(1);
      info.style = names.get(17) || names.get(2);
      info.fullName = names.get(4);
      info.version = names.get(5)?.replace(/^Version\s+/i, "");
    }
    const maxp = await tableBytes(bytes, tables.get("maxp"));
    if (maxp && maxp.byteLength >= 6) info.glyphs = maxp.getUint16(4);
  } catch {
    // A damaged table leaves the details it could read.
  }
  return info;
}
