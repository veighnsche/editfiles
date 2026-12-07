import { formatBytes } from "../../format";
import { openMenu } from "../../menu";
import { revealLabel } from "../../vocabulary";
import type { ToastAction } from "../../workspaces/capabilities";
import type { ArchiveHost } from "../../workspaces/contracts";
import { describeWrite, folderOf, openInEditFiles, revealPath } from "./paths";
import { runTauriJob } from "./jobs";
import { copyFile, type HostContext } from "./hostSupport";

export function createArchiveHost(context: HostContext): ArchiveHost {
  return {
    async list() {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("list_archive", { path: context.doc.path });
    },
    async listPage(offset, count) {
      const { invoke } = await import("@tauri-apps/api/core");
      const data = await invoke<{
        entries: Array<{ name: string; size: number; is_dir: boolean }>;
        total: number;
      }>("archive_list_page", { path: context.doc.path, offset, count });
      return { entries: data.entries, total: data.total };
    },
    async extract(options = {}) {
      let destination: string | null = null;
      if (options.ask) {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const chosen = await open({ directory: true, defaultPath: folderOf(context.doc.path) || undefined });
        if (typeof chosen !== "string") throw new DOMException("Cancelled", "AbortError");
        destination = chosen;
      }
      const result = await runTauriJob<{ destination: string; files: number; folders?: number; bytes: number }>(
        "extract_archive",
        {
          path: context.doc.path,
          destination,
          only: options.only?.length ? options.only : null,
        },
        { signal: options.signal, onProgress: options.onProgress },
      );
      const summary = `Extracted ${result.files} file${result.files === 1 ? "" : "s"} (${formatBytes(result.bytes)}) to ${describeWrite(result.destination)}.`;
      const reveal: ToastAction = {
        label: revealLabel(document.documentElement.dataset.os ?? "macos"),
        run: () => void revealPath(result.destination, (message) => context.onNotify(message)),
      };
      context.onNotify(summary, [reveal]);
      return summary;
    },
    async openEntry(name) {
      const { appCacheDir, join } = await import("@tauri-apps/api/path");
      const destination = await join(await appCacheDir(), "archive-open", `${Date.now()}`);
      await runTauriJob("extract_archive", { path: context.doc.path, destination, only: [name] });
      await openInEditFiles(await join(destination, name), (message) => context.onNotify(message));
    },
    async saveCopy() {
      await copyFile(context);
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
  };
}
