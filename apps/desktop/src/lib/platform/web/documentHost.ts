import { openMenu } from "../../desk/menu";
import type { Doc } from "../../desk/types";
import { readDocBytes } from "../../desk/storage";
import { readDocumentText } from "../../desk/officeCore";
import { downloadOriginal } from "../../desk/files";
import { addGeneratedDoc } from "../../desk/state";
import { openFile } from "../../desk/fileActions";
import { showToast } from "../../desk/ui";
import { ACTIONS, exportName } from "../../vocabulary";
import type { DocumentHost } from "../../workspaces/contracts";

export function createWebDocumentHost(doc: Doc): DocumentHost {
  return {
    async readText() {
      return readDocumentText(await readDocBytes(doc), doc.ext);
    },
    async exportText(text) {
      const added = await addGeneratedDoc(
        exportName(doc.name, "txt"),
        new Blob([text], { type: "text/plain;charset=utf-8" }),
        "text",
        "txt",
      );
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
  };
}
