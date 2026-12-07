import { get } from "svelte/store";
import type { Doc } from "../../desk/types";
import { addGeneratedDoc, deskMetrics, openDoc, openPage } from "../../desk/state";
import { kindForExtension } from "../../desk/fileTypes";
import { showToast } from "../../desk/ui";
import { openMenu } from "../../desk/menu";
import { readDocBytes } from "../../desk/storage";
import { downloadOriginal } from "../../desk/files";
import { createArchive, extractArchive, listArchive } from "../../desk/archiveCore";
import { tooLargeAtOpen } from "../../limits";
import { extractRar, listRar } from "../../desk/rarCore";
import type { ExtractedFile } from "../../desk/archiveCoreWasm";
import type {
  ArchiveData,
  ArchiveHost,
} from "../../workspaces/contracts";

const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_EXTRACT_FILES = 10_000;
const MAX_EXTRACT_BYTES = 1024 * 1024 * 1024;

function downloadBytes(bytes: Uint8Array, name: string, mime: string) {
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

async function writeDirectory(root: FileSystemDirectoryHandle, files: ExtractedFile[]) {
  for (const file of files) {
    const parts = file.name.split("/").filter(Boolean);
    if (!parts.length) continue;
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      directory = await directory.getDirectoryHandle(part, { create: true });
    }
    if (file.dir) {
      await directory.getDirectoryHandle(parts[parts.length - 1], { create: true });
      continue;
    }
    const handle = await directory.getFileHandle(parts[parts.length - 1], { create: true });
    const writable = await handle.createWritable();
    await writable.write(new Blob([file.bytes.slice().buffer as ArrayBuffer]));
    await writable.close();
  }
}

export function createWebArchiveHost(doc: Doc): ArchiveHost {
  const isRar = doc.ext === "rar";

  /** Extract, keeping only `only` (and what's inside selected folders). */
  async function extractSelected(only?: string[]) {
    if (doc.size > MAX_ARCHIVE_BYTES) throw new Error(tooLargeAtOpen({ kind: "archive", size: doc.size, host: "web" }));
    const bytes = await readDocBytes(doc);
    const result = isRar
      ? await extractRar(bytes, doc.name, MAX_EXTRACT_FILES, MAX_EXTRACT_BYTES)
      : await extractArchive(bytes, doc.name, MAX_EXTRACT_FILES, MAX_EXTRACT_BYTES);
    if (!only?.length) return result;
    const chosen = only.map((name) => name.replace(/\/+$/, ""));
    const keep = (name: string) => {
      const clean = name.replace(/\/+$/, "");
      return chosen.some((selected) => clean === selected || clean.startsWith(`${selected}/`));
    };
    return { ...result, files: result.files.filter((file) => keep(file.name)) };
  }

  return {
    async list(): Promise<ArchiveData> {
      if (doc.size > MAX_ARCHIVE_BYTES) throw new Error(tooLargeAtOpen({ kind: "archive", size: doc.size, host: "web" }));
      const bytes = await readDocBytes(doc);
      const data = isRar ? await listRar(bytes, doc.name) : await listArchive(bytes, doc.name);
      return { format: data.format, entries: data.entries, truncated: data.truncated };
    },

    async extract(options = {}): Promise<string> {
      const result = await extractSelected(options.only);
      if (!result.files.length) {
        return result.summary.skipped
          ? "No safe files could be extracted from this archive."
          : "This archive has no files to extract.";
      }
      let message = "";
      if (!options.ask) {
        // The browser's place for files is Files: each extracted file joins it.
        let added = 0;
        let skippedKinds = 0;
        for (const file of result.files) {
          if (file.dir) continue;
          const name = file.name.split("/").pop() || file.name;
          const ext = name.split(".").pop()?.toLowerCase() ?? "";
          const kind = kindForExtension(ext);
          if (!kind) {
            skippedKinds += 1;
            continue;
          }
          await addGeneratedDoc(name, new Blob([file.bytes.slice().buffer as ArrayBuffer]), kind, ext);
          added += 1;
        }
        message = `Added ${added} file${added === 1 ? "" : "s"} from ${doc.name} to Files.`;
        if (skippedKinds) message += ` ${skippedKinds} file${skippedKinds === 1 ? " is a type" : "s are types"} EditFiles can't open; use Extract To… for everything.`;
        showToast(message, [{ label: "Show in Files", run: () => { const { w, h } = get(deskMetrics); openPage("files", w, h); } }]);
      } else {
        const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
        if (picker) {
          try {
            const root = await picker();
            await writeDirectory(root, result.files);
            message = `Extracted ${result.files.length} file${result.files.length === 1 ? "" : "s"} into ${root.name}.`;
          } catch (err) {
            if ((err as { name?: string } | null)?.name === "AbortError") throw err;
          }
        }
        if (!message) {
          const zip = await createArchive("zip", result.files.map((file) => ({
            name: file.name,
            bytes: file.bytes,
            dir: file.dir,
          })));
          const stem = doc.name.replace(/\.[^.]+$/, "");
          downloadBytes(zip, `${stem}.zip`, "application/zip");
          message = `This browser has no folder picker. Saved ${result.files.length} extracted file${result.files.length === 1 ? "" : "s"} as ${stem}.zip.`;
        }
      }
      if (result.summary.skipped) {
        message += ` ${result.summary.skipped} unsafe entr${result.summary.skipped === 1 ? "y was" : "ies were"} skipped.`;
      }
      return message;
    },

    async openEntry(name: string): Promise<void> {
      const result = await extractSelected([name]);
      const file = result.files.find((item) => !item.dir);
      if (!file) throw new Error("That entry could not be extracted.");
      const base = file.name.split("/").pop() || file.name;
      const ext = base.split(".").pop()?.toLowerCase() ?? "";
      const kind = kindForExtension(ext);
      if (!kind) throw new Error(`EditFiles can't open .${ext} files. Use Extract All to save it.`);
      const added = await addGeneratedDoc(base, new Blob([file.bytes.slice().buffer as ArrayBuffer]), kind, ext);
      const { w, h } = get(deskMetrics);
      openDoc(added.id, w, h);
    },

    async saveCopy(): Promise<void> {
      await downloadOriginal(doc);
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
  };
}
