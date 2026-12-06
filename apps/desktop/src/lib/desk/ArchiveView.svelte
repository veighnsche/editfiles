<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import { readDocBytes } from "./storage";
  import { downloadOriginal } from "./files";
  import { formatBytes } from "./labels";
  import { showToast } from "./ui";
  import { createArchive, extractArchive, listArchive } from "./archiveCore";
  import { extractRar, listRar } from "./rarCore";
  import type { ArchiveEntry, ArchiveInput, ExtractedFile } from "./archiveCoreWasm";

  export let doc: Doc;

  const IS_RAR = doc.ext === "rar";
  const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
  const MAX_EXTRACT_FILES = 10_000;
  const MAX_EXTRACT_BYTES = 1024 * 1024 * 1024;

  let entries: ArchiveEntry[] = [];
  let format = doc.ext.toUpperCase();
  let truncated = false;
  let loading = true;
  let error = "";
  let busy = "";
  let status = "";
  let createFormat: "zip" | "7z" | "tar" | "tgz" | "gz" = "zip";

  const CREATE_FORMATS = [
    { id: "zip", label: "ZIP", extension: "zip" },
    { id: "7z", label: "7Z", extension: "7z" },
    { id: "tar", label: "TAR", extension: "tar" },
    { id: "tgz", label: "TAR.GZ", extension: "tar.gz" },
    { id: "gz", label: "GZ", extension: "gz" },
  ] as const;

  onMount(async () => {
    try {
      if (doc.size > MAX_ARCHIVE_BYTES) {
        throw new Error("This archive is larger than the 512 MB browser limit.");
      }
      const bytes = await readDocBytes(doc);
      const data = IS_RAR ? await listRar(bytes, doc.name) : await listArchive(bytes, doc.name);
      entries = data.entries;
      format = data.format;
      truncated = data.truncated;
    } catch (err) {
      error = err instanceof Error ? err.message : "This archive could not be read.";
    } finally {
      loading = false;
    }
  });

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

  async function writeDirectory(
    root: FileSystemDirectoryHandle,
    files: ExtractedFile[],
  ): Promise<void> {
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

  async function saveExtracted(files: ExtractedFile[]): Promise<string> {
    const picker = (
      window as unknown as {
        showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
      }
    ).showDirectoryPicker;
    if (picker) {
      try {
        const root = await picker();
        await writeDirectory(root, files);
        return `Extracted ${files.length} file${files.length === 1 ? "" : "s"} into ${root.name}.`;
      } catch (err) {
        if ((err as { name?: string } | null)?.name === "AbortError") throw err;
        // Permission denied or an unsupported picker: use the ZIP fallback.
      }
    }
    const bytes = await createArchive(
      "zip",
      files.map((file) => ({ name: file.name, bytes: file.bytes, dir: file.dir })),
    );
    const stem = doc.name.replace(/\.[^.]+$/, "");
    downloadBytes(bytes, `${stem}-extracted.zip`, "application/zip");
    return `This browser has no folder picker. Saved ${files.length} extracted file${files.length === 1 ? "" : "s"} as a ZIP.`;
  }

  async function extractAll() {
    if (busy) return;
    busy = "extract";
    status = "";
    try {
      if (doc.size > MAX_ARCHIVE_BYTES) {
        throw new Error("This archive is larger than the 512 MB browser limit.");
      }
      const bytes = await readDocBytes(doc);
      const result = IS_RAR
        ? await extractRar(bytes, doc.name, MAX_EXTRACT_FILES, MAX_EXTRACT_BYTES)
        : await extractArchive(bytes, doc.name, MAX_EXTRACT_FILES, MAX_EXTRACT_BYTES);
      if (!result.files.length) {
        status = result.summary.skipped
          ? "No safe files could be extracted from this archive."
          : "This archive has no files to extract.";
        return;
      }
      status = await saveExtracted(result.files);
      if (result.summary.skipped) {
        status += ` ${result.summary.skipped} unsafe entr${result.summary.skipped === 1 ? "y was" : "ies were"} skipped.`;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "The archive could not be extracted.";
      if ((err as { name?: string } | null)?.name === "AbortError") {
        status = "Extraction cancelled.";
      } else {
        error = message;
      }
    } finally {
      busy = "";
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

  async function createFrom(files: File[]) {
    if (busy || !files.length) return;
    const chosen = CREATE_FORMATS.find((item) => item.id === createFormat) ?? CREATE_FORMATS[0];
    if (chosen.id === "gz" && files.length !== 1) {
      error = "GZ compresses one file. Choose TAR.GZ for several files.";
      return;
    }
    busy = "create";
    status = "";
    try {
      const inputs: ArchiveInput[] = [];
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
      const bytes = await createArchive(chosen.id, inputs);
      const stem = doc.name.replace(/\.[^.]+$/, "") || "archive";
      downloadBytes(bytes, `${stem}-${chosen.id}.${chosen.extension}`, "application/octet-stream");
      status = `Created ${chosen.label} with ${files.length} file${files.length === 1 ? "" : "s"}.`;
    } catch (err) {
      error = err instanceof Error ? err.message : "The archive could not be created.";
    } finally {
      busy = "";
    }
  }

  async function chooseFiles(directory: boolean) {
    const files = await pickFiles(directory);
    await createFrom(files);
  }
</script>

<div class="desk-archive">
  <div class="desk-workspace-tools archive-tools">
    <span>{format}</span>
    <span>{entries.length}{truncated ? "+" : ""} entries</span>
    <span class="archive-actions">
      <button type="button" class="btn-outline" onclick={extractAll} disabled={!!busy || loading}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-download"></use></svg>
        {busy === "extract" ? "Extracting…" : "Extract all"}
      </button>
      <button type="button" class="btn-outline" onclick={() => void downloadOriginal(doc)}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-save"></use></svg>Save a copy
      </button>
    </span>
  </div>

  {#if loading}
    <p class="desk-empty">Reading the archive…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="archive-scroll" role="region" aria-label="Archive contents" tabindex="0">
      {#if entries.length}
        <ul class="archive-list">
          {#each entries as entry}
            <li>
              <svg aria-hidden="true" class="ico" viewBox="0 0 256 256">
                <use href={entry.is_dir ? "#i-folder" : "#i-file-archive"}></use>
              </svg>
              <span class="entry-name">{entry.name}</span>
              {#if !entry.is_dir}<span class="entry-size">{formatBytes(entry.size)}</span>{/if}
            </li>
          {/each}
        </ul>
      {:else}
        <p class="desk-empty">This archive is empty.</p>
      {/if}
    </div>

    {#if truncated}
      <p class="archive-note">Showing the first 1,000 entries.</p>
    {/if}

    <div class="archive-create">
      <label>
        Create archive
        <select bind:value={createFormat}>
          {#each CREATE_FORMATS as item}<option value={item.id}>{item.label}</option>{/each}
        </select>
      </label>
      <button type="button" class="btn-outline" onclick={() => void chooseFiles(false)} disabled={!!busy}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-plus"></use></svg>Choose files…
      </button>
      <button type="button" class="btn-outline" onclick={() => void chooseFiles(true)} disabled={!!busy}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg>Choose folder…
      </button>
      <span class="archive-note">Files stay on this device.</span>
    </div>

    <p class="archive-status" role="status" aria-live="polite">
      {status || (IS_RAR ? "RAR is read and extracted here; create ZIP, 7Z, TAR, TAR.GZ or GZ copies." : "")}
    </p>
  {/if}
</div>

<footer class="desk-window-footer">
  <span>{format}</span>
  <span>{entries.length}{truncated ? "+" : ""} entries</span>
  <span>Local only</span>
  <span class="desk-footer-right">{busy ? "Working…" : "Ready"}</span>
</footer>

<style>
  .desk-archive {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px 0;
    background: var(--bg-canvas);
  }
  .archive-tools { flex-wrap: wrap; }
  .archive-actions { display: flex; gap: 6px; margin-left: auto; }
  .archive-actions .btn-outline,
  .archive-create .btn-outline {
    height: 30px;
    font-size: 12px;
  }
  .archive-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-surface);
  }
  .archive-scroll:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .archive-list { list-style: none; margin: 0; padding: 4px; }
  .archive-list li {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 6px 8px;
    border-radius: 4px;
    font-size: 12px;
  }
  .archive-list li:hover { background: var(--bg-subtle); }
  .archive-list .ico { width: 16px; height: 16px; color: var(--text-secondary); }
  .entry-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .entry-size { flex: none; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
  .archive-note { margin: 6px 0 0; color: var(--text-secondary); font-size: 11px; }
  .archive-create {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin: 10px 0 0;
    padding: 8px 0 0;
    border-top: 1px solid var(--border-subtle);
    font-size: 12px;
    color: var(--text-secondary);
  }
  .archive-create label { display: flex; align-items: center; gap: 6px; }
  .archive-create select {
    height: 30px;
    padding: 0 7px;
    border: 1px solid var(--control-border);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
  }
  .archive-status { margin: 8px 0 12px; min-height: 16px; font-size: 12px; color: var(--text-secondary); }
</style>
