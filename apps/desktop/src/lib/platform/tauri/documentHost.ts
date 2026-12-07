import { formatBytes } from "../../format";
import { openMenu } from "../../menu";
import { exportName, revealLabel } from "../../vocabulary";
import type { DocumentHost } from "../../workspaces/contracts";
import { besideSource, describeWrite, openWithDefaultApp, revealPath } from "./paths";
import { utf8Base64, writtenActions, type HostContext } from "./hostSupport";

export function createDocumentHost(context: HostContext): DocumentHost {
  const revealText = revealLabel(document.documentElement.dataset.os ?? "macos");

  return {
    async readText(options?: import("../../workspaces/jobs").JobOptions) {
      const { runTauriJob } = await import("./jobs");
      return runTauriJob<string>("read_document_text", { path: context.doc.path }, options);
    },
    async openExternally() {
      await openWithDefaultApp(context.doc.path, (message) => context.onNotify(message));
    },
    async reveal() {
      await revealPath(context.doc.path, (message) => context.onNotify(message));
    },
    revealLabel: revealText,
    async exportText(text) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(context.doc.path, exportName(context.doc.name, "txt")),
        filters: [{ name: "Plain text", extensions: ["txt"] }],
      });
      if (typeof destination !== "string") return;
      const { invoke } = await import("@tauri-apps/api/core");
      const written = await invoke<number>("write_base64_file", { destination, data: utf8Base64(text), source: context.doc.path });
      context.onNotify(`Exported ${describeWrite(destination)} (${formatBytes(written)}).`, writtenActions(context, destination));
    },
    notify(message) {
      context.onNotify(message);
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
  };
}
