import type { Doc } from "../../desk/types";
import { loadWorking, readDocBlob, saveWorking } from "../../desk/storage";
import {
  closeLargeTextSession,
  convertStructured,
  decodeTextBytes,
  largeTextLines,
  markdownHtml,
  markdownTypst,
  openLargeTextSession,
  searchLargeText,
  transformText,
  validateText,
  type LargeTextInfo,
} from "../../desk/textCoreWasm";
import { addGeneratedDoc } from "../../desk/state";
import { openFile } from "../../desk/fileActions";
import type { DocKind } from "../../desk/types";
import { showToast } from "../../desk/ui";
import { setEdited } from "../../desk/edited";
import { openMenu } from "../../desk/menu";
import { trackEvent, wrapHostErrors } from "../../desk/telemetry";
import type { TextHost, WorkspaceMenuItem } from "../../workspaces/contracts";
import type { TextSaveFormat, TextTarget } from "../../workspaces/transforms";

/** What each converted file becomes in Files, and its type. */
const CONVERTED: Record<TextTarget, { kind: DocKind; ext: string; type: string }> = {
  csv: { kind: "table", ext: "csv", type: "text/csv" },
  json: { kind: "text", ext: "json", type: "application/json" },
  ndjson: { kind: "text", ext: "ndjson", type: "application/x-ndjson" },
  yaml: { kind: "text", ext: "yaml", type: "application/yaml" },
  xml: { kind: "text", ext: "xml", type: "application/xml" },
  markdown: { kind: "text", ext: "md", type: "text/markdown" },
  html: { kind: "text", ext: "html", type: "text/html" },
  pdf: { kind: "pdf", ext: "pdf", type: "application/pdf" },
};

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
import { ACTIONS } from "../../vocabulary.ts";
import { describeTextBytes, withLineEnding, type TextDescription } from "../../workspaces/text/textFormat";

export function createWebTextHost(doc: Doc): TextHost {
  let original: string | null = null;
  let description: TextDescription | null = null;
  // A read-only large-text session in the text worker, when the file is too big to edit.
  let large: LargeTextInfo | null = null;
  // Line endings chosen with the Transform menu; the browser always writes UTF-8.
  let format: TextSaveFormat = {};
  const isEdited = (text: string) => original === null || text !== original || !!format.lineEnding || !!format.utf8;
  const host: TextHost = {
    async readText() {
      const blob = await readDocBlob(doc);
      if (!blob) throw new Error("This file could not be read.");
      const { editLimit, readOnlyMessage } = await import("../../limits");
      const cap = editLimit("text") ?? 64 * 1024 * 1024;
      // Check the size before reading a byte: above the edit cap the file opens read-only.
      if (blob.size > cap) throw new Error(readOnlyMessage(blob.size, cap));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      description = describeTextBytes(bytes);
      original = (await decodeTextBytes(bytes)).replace(/\r\n?/g, "\n");
      return original;
    },
    async loadWorking() {
      const working = await loadWorking(doc.id);
      return working?.kind === "text" ? working.text ?? null : null;
    },
    async saveWorking(text) {
      const edited = isEdited(text);
      await saveWorking({ docId: doc.id, kind: "text", text, edited, updatedAt: Date.now() });
      setEdited(doc.id, edited);
    },
    noteChange(text) {
      setEdited(doc.id, isEdited(text));
    },
    transformText(text, op) {
      trackEvent("file_edit", `text:${op.kind}`);
      return transformText(text, op);
    },
    validateText(text, format) {
      return validateText(text, format);
    },
    convertTextPreview(text, from, to, title) {
      return convertStructured(text, from, to as typeof from, title);
    },
    async convertText({ text, from, to, name, title }) {
      const target = CONVERTED[to];
      let blob: Blob;
      if (to === "pdf") {
        const { typesetMarkdown } = await import("../../desk/typstCore");
        const bytes = await typesetMarkdown(JSON.stringify({ title, body: await markdownTypst(text) }));
        blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: target.type });
      } else {
        blob = new Blob([await convertStructured(text, from, to, title)], { type: target.type });
      }
      const added = await addGeneratedDoc(name, blob, target.kind, target.ext);
      trackEvent("file_convert", `${from}-to-${to}`);
      showToast(`Added ${added.name} to Files.`, [
        { label: ACTIONS.openFile, run: () => openFile(added) },
        { label: ACTIONS.download, run: () => download(blob, added.name) },
      ]);
      return true;
    },
    markdownHtml(text) {
      return markdownHtml(text);
    },
    async openUrl(url) {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
        window.open(parsed.href, "_blank", "noopener,noreferrer");
      }
    },
    setSaveFormat(next) {
      format = { ...next };
      if (original !== null) setEdited(doc.id, true);
    },
    async saveCopy(text, suggestedName) {
      const blob = new Blob([withLineEnding(text, format.lineEnding ?? description?.lineEnding)], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = suggestedName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      trackEvent("file_export", `text:${doc.ext}`);
    },
    async save(text) {
      // The browser keeps the working copy; Save writes it now and offers the file itself.
      await host.saveWorking(text);
      trackEvent("file_edit", "text:save");
      showToast("Saved in this browser.", [
        { label: ACTIONS.download, run: () => void host.saveCopy(text, doc.name) },
      ]);
      return true;
    },
    notify(message) {
      showToast(message);
    },
    async openLarge(options) {
      const blob = await readDocBlob(doc);
      if (!blob) throw new Error("This file could not be read.");
      large = await openLargeTextSession(blob, options);
      return large;
    },
    async closeLarge() {
      large = null;
      await closeLargeTextSession().catch(() => undefined);
    },
    async lines(from, count) {
      if (!large) throw new Error("Open the file before reading its lines.");
      return largeTextLines(from, count);
    },
    async search(query, options) {
      if (!large) throw new Error("Open the file before searching it.");
      return searchLargeText(query, 5000, options);
    },
    async describeText() {
      if (!description) await host.readText();
      if (!description) throw new Error("This file could not be read.");
      // The browser writes UTF-8; say so when the original used something else.
      return description.encoding.startsWith("UTF-8")
        ? description
        : { ...description, encoding: `${description.encoding} (downloads as UTF-8)` };
    },
    showMenu(x: number, y: number, items: WorkspaceMenuItem[]) {
      openMenu(x, y, items);
    },
  };
  return wrapHostErrors("text", host, { kind: doc.kind, ext: doc.ext });
}
