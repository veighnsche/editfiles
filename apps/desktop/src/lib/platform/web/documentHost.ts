import type { Doc } from "../../desk/types";
import { readDocBytes } from "../../desk/storage";
import { readDocumentText } from "../../desk/officeCore";
import { downloadOriginal } from "../../desk/files";
import { showToast } from "../../desk/ui";
import type { DocumentHost } from "../../workspaces/contracts";

export function createWebDocumentHost(doc: Doc): DocumentHost {
  return {
    async readText() {
      return readDocumentText(await readDocBytes(doc), doc.ext);
    },
    async saveCopy() {
      await downloadOriginal(doc);
    },
    notify(message) {
      showToast(message);
    },
  };
}
