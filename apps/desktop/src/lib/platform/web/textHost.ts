import type { Doc } from "../../desk/types";
import { loadWorking, readDocBytes, saveWorking } from "../../desk/storage";
import { decodeTextBytes } from "../../desk/textCoreWasm";
import { showToast } from "../../desk/ui";
import { setEdited } from "../../desk/edited";
import { openMenu } from "../../desk/menu";
import type { TextHost, WorkspaceMenuItem } from "../../workspaces/contracts";
import { ACTIONS } from "../../vocabulary.ts";

export function createWebTextHost(doc: Doc): TextHost {
  let original: string | null = null;
  const isEdited = (text: string) => original === null || text !== original;
  const host: TextHost = {
    async readText() {
      const bytes = await readDocBytes(doc);
      if (bytes.length > 8 * 1024 * 1024) throw new Error("This text file is larger than the 8 MB preview limit.");
      original = await decodeTextBytes(bytes);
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
    async saveCopy(text, suggestedName) {
      const blob = new Blob([text], { type: "text/plain" });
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
    showMenu(x: number, y: number, items: WorkspaceMenuItem[]) {
      openMenu(x, y, items);
    },
  };
  return host;
}
