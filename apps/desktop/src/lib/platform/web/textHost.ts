import type { Doc } from "../../desk/types";
import { loadWorking, readDocBytes, saveWorking } from "../../desk/storage";
import { decodeTextBytes, transformText } from "../../desk/textCoreWasm";
import { showToast } from "../../desk/ui";
import { setEdited } from "../../desk/edited";
import { openMenu } from "../../desk/menu";
import type { TextHost, WorkspaceMenuItem } from "../../workspaces/contracts";
import type { TextSaveFormat } from "../../workspaces/transforms";
import { ACTIONS } from "../../vocabulary.ts";
import { describeTextBytes, withLineEnding, type TextDescription } from "../../workspaces/text/textFormat";

export function createWebTextHost(doc: Doc): TextHost {
  let original: string | null = null;
  let description: TextDescription | null = null;
  // Line endings chosen with the Transform menu; the browser always writes UTF-8.
  let format: TextSaveFormat = {};
  const isEdited = (text: string) => original === null || text !== original || !!format.lineEnding || !!format.utf8;
  const host: TextHost = {
    async readText() {
      const bytes = await readDocBytes(doc);
      if (bytes.length > 8 * 1024 * 1024) throw new Error("This text file is larger than the 8 MB preview limit.");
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
      return transformText(text, op);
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
    },
    async save(text) {
      // The browser keeps the working copy; Save writes it now and offers the file itself.
      await host.saveWorking(text);
      showToast("Saved in this browser.", [
        { label: ACTIONS.download, run: () => void host.saveCopy(text, doc.name) },
      ]);
      return true;
    },
    notify(message) {
      showToast(message);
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
  return host;
}
