<script lang="ts">
  import { ACTIONS } from "../../vocabulary.ts";
  import { onMount } from "svelte";
  import type {
    ArchiveCreateFormat,
    ArchiveDoc,
    ArchiveEntry,
    ArchiveHost,
  } from "../contracts";

  export let doc: ArchiveDoc;
  export let host: ArchiveHost;
  export let showFooter = true;

  const IS_RAR = doc.ext === "rar";
  const CREATE_FORMATS = [
    { id: "zip", label: "ZIP" },
    { id: "7z", label: "7Z" },
    { id: "tar", label: "TAR" },
    { id: "tgz", label: "TAR.GZ" },
    { id: "gz", label: "GZ" },
  ] as const;

  let entries: ArchiveEntry[] = [];
  let format = doc.ext.toUpperCase();
  let truncated = false;
  let loading = true;
  let error = "";
  let busy = "";
  let status = "";
  let createFormat: ArchiveCreateFormat = "zip";

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  onMount(async () => {
    try {
      const data = await host.list();
      entries = data.entries;
      format = data.format;
      truncated = data.truncated;
    } catch (err) {
      error = err instanceof Error ? err.message : "This archive could not be read.";
    } finally {
      loading = false;
    }
  });

  async function extractAll() {
    if (busy) return;
    busy = "extract";
    status = "";
    try {
      status = await host.extract();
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

  async function create(folder: boolean) {
    if (busy) return;
    busy = "create";
    status = "";
    try {
      const message = await host.create(createFormat, folder);
      if (message) status = message;
    } catch (err) {
      error = err instanceof Error ? err.message : "The archive could not be created.";
    } finally {
      busy = "";
    }
  }

  async function saveCopy() {
    try {
      await host.saveCopy();
    } catch (err) {
      error = err instanceof Error ? err.message : "The copy could not be saved.";
    }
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
      <button type="button" class="btn-outline" onclick={() => void saveCopy()}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-save"></use></svg>{ACTIONS.saveCopy}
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
      <button type="button" class="btn-outline" onclick={() => void create(false)} disabled={!!busy}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-plus"></use></svg>Choose files…
      </button>
      <button type="button" class="btn-outline" onclick={() => void create(true)} disabled={!!busy}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg>Choose folder…
      </button>
      <span class="archive-note">Files stay on this device.</span>
    </div>

    <p class="archive-status" role="status" aria-live="polite">
      {status || (IS_RAR ? "RAR is read and extracted here; create ZIP, 7Z, TAR, TAR.GZ or GZ copies." : "")}
    </p>
  {/if}
</div>

{#if showFooter}
  <footer class="desk-window-footer">
    <span>{format}</span>
    <span>{entries.length}{truncated ? "+" : ""} entries</span>
    <span>Local only</span>
    <span class="desk-footer-right">{busy ? "Working…" : "Ready"}</span>
  </footer>
{/if}

<style>
  .desk-archive {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px 0;
    background: var(--bg-canvas);
  }
  .desk-workspace-tools {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: none;
    margin-bottom: 8px;
    color: var(--text-secondary);
    font-size: 12px;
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
  .desk-empty { color: var(--text-secondary); font-size: 13px; }
  .desk-footer-right { margin-left: auto; }
</style>
