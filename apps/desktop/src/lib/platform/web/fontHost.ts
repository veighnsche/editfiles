import { openMenu } from "../../desk/menu";
import type { Doc } from "../../desk/types";
import { readDocBytes } from "../../desk/storage";
import { downloadOriginal } from "../../desk/files";
import { showToast } from "../../desk/ui";
import type { FontHost } from "../../workspaces/contracts";

function mimeFor(ext: string): string {
  if (ext === "otf") return "font/otf";
  if (ext === "woff") return "font/woff";
  if (ext === "woff2") return "font/woff2";
  return "font/ttf";
}

export function createWebFontHost(doc: Doc): FontHost {
  return {
    async fontUrl() {
      const bytes = await readDocBytes(doc);
      return URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeFor(doc.ext) }));
    },
    releaseUrl(url) {
      URL.revokeObjectURL(url);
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
