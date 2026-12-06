import type { Doc } from "../../desk/types";
import { readDocBytes } from "../../desk/storage";
import { downloadOriginal } from "../../desk/files";
import { createArchive, extractArchive, listArchive } from "../../desk/archiveCore";
import { extractRar, listRar } from "../../desk/rarCore";
import type { ExtractedFile } from "../../desk/archiveCoreWasm";
import type {
  ArchiveCreateFormat,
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

function pickFiles(directory: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.style.display = "none";
    if (directory) {
      (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    }
    document.body.appendChild(input);
    const finish = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.onchange = () => finish([...(input.files ?? [])]);
    input.addEventListener("cancel", () => finish([]), { once: true });
    input.click();
  });
}

export function createWebArchiveHost(doc: Doc): ArchiveHost {
  const isRar = doc.ext === "rar";

  return {
    async list(): Promise<ArchiveData> {
      if (doc.size > MAX_ARCHIVE_BYTES) throw new Error("This archive is larger than the 512 MB browser limit.");
      const bytes = await readDocBytes(doc);
      const data = isRar ? await listRar(bytes, doc.name) : await listArchive(bytes, doc.name);
      return { format: data.format, entries: data.entries, truncated: data.truncated };
    },

    async extract(): Promise<string> {
      if (doc.size > MAX_ARCHIVE_BYTES) throw new Error("This archive is larger than the 512 MB browser limit.");
      const bytes = await readDocBytes(doc);
      const result = isRar
        ? await extractRar(bytes, doc.name, MAX_EXTRACT_FILES, MAX_EXTRACT_BYTES)
        : await extractArchive(bytes, doc.name, MAX_EXTRACT_FILES, MAX_EXTRACT_BYTES);
      if (!result.files.length) {
        return result.summary.skipped
          ? "No safe files could be extracted from this archive."
          : "This archive has no files to extract.";
      }
      const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
      let message = "";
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
        downloadBytes(zip, `${stem}-extracted.zip`, "application/zip");
        message = `This browser has no folder picker. Saved ${result.files.length} extracted file${result.files.length === 1 ? "" : "s"} as a ZIP.`;
      }
      if (result.summary.skipped) {
        message += ` ${result.summary.skipped} unsafe entr${result.summary.skipped === 1 ? "y was" : "ies were"} skipped.`;
      }
      return message;
    },

    async create(format: ArchiveCreateFormat, folder: boolean): Promise<string | null> {
      const files = await pickFiles(folder);
      if (!files.length) return null;
      if (format === "gz" && files.length !== 1) {
        throw new Error("GZ compresses one file. Choose TAR.GZ for several files.");
      }
      const inputs = [];
      let total = 0;
      for (const file of files) {
        if (file.size > MAX_ARCHIVE_BYTES || total + file.size > MAX_ARCHIVE_BYTES) {
          throw new Error("The selected files are larger than the 512 MB browser limit.");
        }
        total += file.size;
        inputs.push({
          name: (file.webkitRelativePath || file.name).replace(/\\/g, "/"),
          bytes: new Uint8Array(await file.arrayBuffer()),
          dir: false,
        });
      }
      const bytes = await createArchive(format, inputs);
      const label = format === "tgz" ? "tar.gz" : format;
      const stem = doc.name.replace(/\.[^.]+$/, "") || "archive";
      downloadBytes(bytes, `${stem}-${format}.${label}`, "application/octet-stream");
      return `Created ${format.toUpperCase()} with ${files.length} file${files.length === 1 ? "" : "s"}.`;
    },

    async saveCopy(): Promise<void> {
      await downloadOriginal(doc);
    },
  };
}
