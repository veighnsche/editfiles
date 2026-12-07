import { convertFileSrc } from "@tauri-apps/api/core";
import { openMenu } from "../../menu";
import { revealLabel } from "../../vocabulary";
import type { FontHost } from "../../workspaces/contracts";
import { revealPath } from "./paths";
import type { HostContext } from "./hostSupport";

export function createFontHost(context: HostContext): FontHost {
  const revealText = revealLabel(document.documentElement.dataset.os ?? "macos");

  return {
    async fontUrl() {
      return convertFileSrc(context.doc.path);
    },
    async install() {
      const { ask } = await import("@tauri-apps/plugin-dialog");
      const confirmed = await ask(
        `Install ${context.doc.name} for your user account? Apps can use it after they restart.`,
        { title: "Install Font", kind: "info", okLabel: "Install", cancelLabel: "Cancel" },
      );
      if (!confirmed) return "";
      const { invoke } = await import("@tauri-apps/api/core");
      const installed = await invoke<string>("install_font", { path: context.doc.path });
      const message = `Installed ${context.doc.name} in your Fonts folder.`;
      context.onNotify(message, [{ label: revealText, run: () => void revealPath(installed, (text) => context.onNotify(text)) }]);
      return message;
    },
    async reveal() {
      await revealPath(context.doc.path, (message) => context.onNotify(message));
    },
    revealLabel: revealText,
    notify(message) {
      context.onNotify(message);
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
  };
}
