import { openMenu } from "../../desk/menu";
import type { Doc } from "../../desk/types";
import { readDocBlob } from "../../desk/storage";
import { readDocumentText } from "../../desk/officeCore";
import { downloadOriginal } from "../../desk/files";
import { addGeneratedDoc } from "../../desk/state";
import { openFile } from "../../desk/fileActions";
import { showToast } from "../../desk/ui";
import { ACTIONS, exportName } from "../../vocabulary";
import { checkJob, JobCancelledError, reportProgress, type JobOptions } from "../../workspaces/jobs";
import { trackEvent, wrapHostErrors } from "../../desk/telemetry";
import type { DocumentHost } from "../../workspaces/contracts";

/** The text cap shared with the native reader (docs/LARGE_FILES_PLAN.md 4D). */
const MAX_TEXT_BYTES = 256 * 1024 * 1024;
/** A package bigger than this cannot hold a smaller text part worth opening. */
const MAX_DOCUMENT_BYTES = 256 * 1024 * 1024;
const MAX_RTF_BYTES = 4 * 1024 * 1024;

type PackageKind = "docx" | "pptx" | "odt" | "odp" | "epub";

const PACKAGE_EXTENSIONS = new Set<string>(["docx", "pptx", "odt", "odp", "epub"]);

/** The text parts, in reading order. Duck-typed so the zip.js import stays lazy. */
interface ZipPart {
  filename: string;
  directory: boolean;
  uncompressedSize: number;
  getData(
    writer: unknown,
    options?: { signal?: AbortSignal; onprogress?: (progress: number, total: number) => void },
  ): Promise<unknown>;
}

function textParts(entries: ZipPart[], kind: PackageKind): ZipPart[] {
  if (kind === "docx") return entries.filter((entry) => entry.filename === "word/document.xml");
  if (kind === "odt" || kind === "odp") {
    return entries.filter((entry) => entry.filename === "content.xml");
  }
  if (kind === "pptx") {
    return entries
      .filter((entry) => /^ppt\/slides\/slide[^/]*\.xml$/.test(entry.filename))
      .sort((left, right) => slideNumber(left.filename) - slideNumber(right.filename));
  }
  return entries
    .filter((entry) => {
      const lower = entry.filename.toLowerCase();
      if (!lower.endsWith(".xhtml") && !lower.endsWith(".html")) return false;
      const base = lower.slice(lower.lastIndexOf("/") + 1);
      return !["nav.xhtml", "nav.html", "toc.xhtml", "toc.html", "ncx.xhtml"].includes(base);
    })
    .sort((left, right) => left.filename.localeCompare(right.filename));
}

function slideNumber(name: string): number {
  const digits = name.replace(/\D+/g, "");
  return digits ? Number.parseInt(digits, 10) : 0;
}

function breakTags(kind: PackageKind): string[] {
  if (kind === "docx" || kind === "pptx") return ["p"];
  if (kind === "odt" || kind === "odp") return ["p", "h", "li"];
  return ["p", "div", "h1", "h2", "h3", "h4", "li"];
}

function skipTags(kind: PackageKind): string[] {
  return kind === "epub" ? ["head", "style", "script"] : [];
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
};

function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return code >= 0 && code <= 0x10ffff ? safeCodePoint(code, match) : match;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return code >= 0 && code <= 0x10ffff ? safeCodePoint(code, match) : match;
    }
    return ENTITIES[entity] ?? match;
  });
}

function safeCodePoint(code: number, fallback: string): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}

/**
 * Extracts the visible text from a document's XML as it streams in, so a 256 MB part is
 * never held in memory twice. The result matches the native reader: one trimmed line per
 * paragraph, blank stretches collapsed to a single blank line.
 */
class XmlTextReader {
  private readonly breaks: Set<string>;
  private readonly skips: Set<string>;
  private output: string[] = [];
  private pieces: string[] = [];
  private size = 0;
  private flushed = 0;
  private tail = "";
  private empty = true;
  private line = "";
  private inTag = false;
  private cdata = false;
  private tag = "";
  private skipDepth = 0;

  constructor(kind: PackageKind) {
    this.breaks = new Set(breakTags(kind));
    this.skips = new Set(skipTags(kind));
  }

  push(text: string): void {
    let index = 0;
    while (index < text.length) {
      if (this.cdata) {
        const end = text.indexOf("]]>", index);
        if (end < 0) {
          this.addText(text.slice(index));
          return;
        }
        this.addText(text.slice(index, end));
        this.cdata = false;
        index = end + 3;
        continue;
      }
      if (this.inTag) {
        const end = text.indexOf(">", index);
        if (end < 0) {
          this.tag += text.slice(index);
          return;
        }
        this.tag += text.slice(index, end);
        this.inTag = false;
        this.finishTag(this.tag);
        this.tag = "";
        index = end + 1;
        continue;
      }
      const start = text.indexOf("<", index);
      if (start < 0) {
        this.addText(text.slice(index));
        return;
      }
      if (start > index) this.addText(text.slice(index, start));
      this.inTag = true;
      index = start + 1;
    }
  }

  private finishTag(raw: string): void {
    if (raw.startsWith("![CDATA[")) {
      this.cdata = true;
      return;
    }
    if (raw.startsWith("!--") || raw.startsWith("?") || raw.startsWith("!")) {
      return;
    }
    const closing = raw.startsWith("/");
    const body = closing ? raw.slice(1) : raw;
    const name = body.split(/[\s/>]/, 1)[0] ?? "";
    const local = (name.includes(":") ? name.slice(name.lastIndexOf(":") + 1) : name).toLowerCase();
    if (!local) return;
    if (this.skips.has(local)) {
      if (closing) this.skipDepth = Math.max(0, this.skipDepth - 1);
      else if (!raw.endsWith("/")) this.skipDepth += 1;
      return;
    }
    if (this.skipDepth > 0) return;
    if (closing) {
      if (this.breaks.has(local)) this.endLine();
    } else if (raw.endsWith("/")) {
      if (local === "br") this.endLine();
      else if (local === "tab") this.addText("\t");
    }
  }

  private addText(raw: string): void {
    if (this.skipDepth > 0 || !raw) return;
    const text = decodeEntities(raw);
    const lines = text.split(/\r\n|\r|\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (index > 0) this.endLine();
      if (lines[index]) this.line += lines[index];
    }
    if (this.flushed + this.size + this.line.length > MAX_TEXT_BYTES) {
      throw new Error("This document has more text than the 256 MB limit.");
    }
  }

  private endLine(): void {
    const trimmed = this.line.trim();
    if (trimmed) {
      if (!this.empty && !this.tail.endsWith("\n")) this.emit("\n");
      this.emit(trimmed);
      this.emit("\n");
    } else if (!this.empty && this.tail !== "\n\n") {
      this.emit("\n");
    }
    this.line = "";
    if (this.size >= 1024 * 1024) this.flush();
    if (this.flushed + this.size > MAX_TEXT_BYTES) {
      throw new Error("This document has more text than the 256 MB limit.");
    }
  }

  /** Append without reading the growing buffer back (that would copy it every line). */
  private emit(text: string): void {
    if (!text) return;
    this.pieces.push(text);
    this.size += text.length;
    this.tail = (this.tail + text).slice(-2);
    this.empty = false;
  }

  private flush(): void {
    if (!this.pieces.length) return;
    this.output.push(this.pieces.join(""));
    this.flushed += this.size;
    this.pieces = [];
    this.size = 0;
  }

  finish(): string {
    this.endLine();
    this.flush();
    const text = this.output.join("");
    this.output = [];
    return text.trim();
  }
}

async function readPackageText(blob: Blob, kind: PackageKind, options: JobOptions): Promise<string> {
  if (blob.size > MAX_DOCUMENT_BYTES) {
    throw new Error("This document is larger than the 256 MB limit.");
  }
  const { BlobReader, Writer, ZipReader } = await import("@zip.js/zip.js");
  const reader = new ZipReader(new BlobReader(blob));
  try {
    const entries = (await reader.getEntries()) as unknown as ZipPart[];
    const parts = textParts(entries, kind).filter((entry) => !entry.directory);
    if (!parts.length) throw new Error("No readable text was found in this document.");
    const total = parts.reduce((sum, entry) => sum + Math.max(entry.uncompressedSize, 0), 0);
    const extractor = new XmlTextReader(kind);
    class XmlWriter extends Writer<string> {
      private decoder = new TextDecoder();
      override writeUint8Array(array: Uint8Array): void {
        extractor.push(this.decoder.decode(array, { stream: true }));
      }
      override getData(): string {
        extractor.push(this.decoder.decode());
        return "";
      }
    }
    let done = 0;
    // One part at a time: only the text part is decompressed, never the package's media.
    for (const part of parts) {
      checkJob(options.signal);
      const before = done;
      await part.getData(new XmlWriter(), {
        signal: options.signal,
        onprogress: (progress) => {
          const size = part.uncompressedSize || progress;
          reportProgress(options, {
            done: before + Math.min(progress, size),
            total,
            label: `Reading ${part.filename.split("/").pop() ?? "the document"}…`,
          });
        },
      });
      done = before + (part.uncompressedSize || 0);
      reportProgress(options, {
        done: Math.min(done, total),
        total,
        label: "Reading the document…",
      });
    }
    const text = extractor.finish();
    if (!text) throw new Error("No readable text was found in this document.");
    return text;
  } finally {
    await reader.close();
  }
}

async function readText(doc: Doc, options: JobOptions): Promise<string> {
  try {
    const blob = await readDocBlob(doc);
    if (!blob) throw new Error("This file could not be read.");
    checkJob(options.signal);
    const extension = doc.ext.toLowerCase();
    if (PACKAGE_EXTENSIONS.has(extension)) {
      return await readPackageText(blob, extension as PackageKind, options);
    }
    if (extension === "rtf" && blob.size > MAX_RTF_BYTES) {
      throw new Error("This RTF document is larger than the preview limit.");
    }
    if (extension === "doc" || extension === "ppt") {
      throw new Error("This legacy binary format needs a conversion engine. The file is unchanged.");
    }
    if (extension !== "rtf") {
      throw new Error("This document format does not have a text preview yet.");
    }
    // RTF is small; the shared wasm reader has the same rules.
    return await readDocumentText(new Uint8Array(await blob.arrayBuffer()), extension);
  } catch (error) {
    // zip.js reports a cancel as its own abort error; the window only knows the shared one.
    if (options.signal?.aborted) throw new JobCancelledError();
    throw error;
  }
}

export function createWebDocumentHost(doc: Doc): DocumentHost {
  return wrapHostErrors("document", {
    async readText(options = {}) {
      return readText(doc, options);
    },
    async exportText(text) {
      const added = await addGeneratedDoc(
        exportName(doc.name, "txt"),
        new Blob([text], { type: "text/plain;charset=utf-8" }),
        "text",
        "txt",
      );
      trackEvent("file_convert", `${doc.ext}-to-txt`);
      showToast(`Added ${added.name} to Files.`, [{ label: ACTIONS.openFile, run: () => openFile(added) }]);
    },
    async download() {
      await downloadOriginal(doc);
    },
    notify(message) {
      showToast(message);
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
  }, { kind: doc.kind, ext: doc.ext });
}
