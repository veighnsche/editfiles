import type { Doc } from "../../desk/types";
import { loadWorking, readDocBytes, saveWorking } from "../../desk/storage";
import { decodeTextBytes } from "../../desk/textCoreWasm";
import { showToast } from "../../desk/ui";
import { openMenu } from "../../desk/menu";
import type { TextHost, WorkspaceMenuItem } from "../../workspaces/contracts";

export function createWebTextHost(doc: Doc): TextHost {
  return {
    async readText() {
      const bytes = await readDocBytes(doc);
      if (bytes.length > 8 * 1024 * 1024) throw new Error("This text file is larger than the 8 MB preview limit.");
      return decodeTextBytes(bytes);
    },
    async loadWorking() {
      const working = await loadWorking(doc.id);
      return working?.kind === "text" ? working.text ?? null : null;
    },
    async saveWorking(text) {
      await saveWorking({ docId: doc.id, kind: "text", text, updatedAt: Date.now() });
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
    notify(message) {
      showToast(message);
    },
    showMenu(x: number, y: number, items: WorkspaceMenuItem[]) {
      openMenu(x, y, items);
    },
  };
}
