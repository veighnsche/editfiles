<script lang="ts">
  import { ACTIONS } from "../../vocabulary.ts";
  import { onMount } from "svelte";
  import { cancelledMessage } from "../../limits.ts";
  import { formatCount } from "../../format.ts";
  import JobStatus from "../JobStatus.svelte";
  import { isJobCancelled, type JobProgress } from "../jobs";
  import type { ArchiveDoc, ArchiveEntry, ArchiveHost, WorkspaceMenuItem } from "../contracts";

  export let doc: ArchiveDoc;
  export let host: ArchiveHost;
  export let showFooter = true;

  let entries: ArchiveEntry[] = [];
  let format = doc.ext.toUpperCase();
  let truncated = false;
  let loading = true;
  let error = "";
  let busy = "";
  let status = "";
  let job: AbortController | null = null;
  let progress: JobProgress = { done: 0, label: "Extracting" };
  /** Selected entry names; the last clicked one anchors Shift-click ranges. */
  let selected = new Set<string>();
  let anchor = -1;

  $: count = selected.size;
  $: extractLabel = count ? `Extract ${count} Selected` : ACTIONS.extract;
  $: entryCount = `${entries.length}${truncated ? "+" : ""} ${entries.length === 1 ? "entry" : "entries"}`;
  /** The footer's live cell: a result or progress message, else how to use the list. */
  const hint = "Double-click a file to open it. Click, Shift-click or ⌘-click to choose what to extract.";

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  const ICONS: Record<string, string> = {
    png: "i-file-image", jpg: "i-file-image", jpeg: "i-file-image", gif: "i-file-image", webp: "i-file-image", svg: "i-file-image",
    csv: "i-file-csv", tsv: "i-file-csv",
    xls: "i-file-xls", xlsx: "i-file-xls",
    pdf: "i-file-pdf",
    md: "i-file-text", txt: "i-file-text",
    mp3: "i-file-audio", wav: "i-file-audio", m4a: "i-file-audio", flac: "i-file-audio", ogg: "i-file-audio",
    mp4: "i-file-video", mov: "i-file-video", webm: "i-file-video", mkv: "i-file-video",
    zip: "i-file-zip", "7z": "i-file-zip", rar: "i-file-zip", gz: "i-file-zip", tar: "i-file-zip",
  };

  /** Sprite icon for an entry: a folder, or the file's kind from its extension. */
  function iconFor(entry: ArchiveEntry): string {
    if (entry.is_dir) return "#i-folder";
    const base = entry.name.split("/").pop() ?? "";
    const dot = base.lastIndexOf(".");
    const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
    return `#${ICONS[ext] ?? "i-file"}`;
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
    if (!error) void openOnlyFile();
  });

  /**
   * A single-file .gz, or an archive with one file in it, opens that file directly
   * (once per file: a restored window doesn't open it again).
   */
  async function openOnlyFile() {
    const files = entries.filter((entry) => !entry.is_dir);
    if (files.length !== 1 || truncated || !host.openEntry) return;
    const key = `editfiles.archive.opened:${doc.id}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {
      // No session storage: open it anyway.
    }
    await openEntry(files[0]);
    if (!status) status = `Opened ${files[0].name.split("/").pop()}, the only file in this archive.`;
  }

  function select(event: MouseEvent, index: number) {
    const name = entries[index].name;
    const next = new Set(event.metaKey || event.ctrlKey || event.shiftKey ? selected : []);
    if (event.shiftKey && anchor >= 0) {
      const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
      for (let i = from; i <= to; i += 1) next.add(entries[i].name);
    } else if ((event.metaKey || event.ctrlKey) && next.has(name)) {
      next.delete(name);
      anchor = index;
    } else {
      next.add(name);
      anchor = index;
    }
    selected = next;
  }

  function listKeydown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selected = new Set(entries.map((entry) => entry.name));
    } else if (event.key === "Escape") {
      selected = new Set();
    } else if (event.key === "Enter" && count === 1) {
      const entry = entries.find((item) => selected.has(item.name));
      if (entry && !entry.is_dir) void openEntry(entry);
    }
  }

  /** Extract `only` these entries (default: the selection, or everything). */
  async function extract(ask: boolean, only: string[] | undefined = count ? [...selected] : undefined) {
    if (busy) return;
    busy = "extract";
    status = "";
    progress = { done: 0, label: "Extracting" };
    const controller = new AbortController();
    job = controller;
    try {
      status = await host.extract({
        only,
        ask,
        signal: controller.signal,
        onProgress: (next) => {
          progress = { ...next, label: next.label || "Extracting" };
        },
      });
    } catch (err) {
      if (isJobCancelled(err)) {
        status = cancelledMessage(
          progress.done > 0 && progress.total
            ? `${formatCount(progress.done)} of ${formatCount(progress.total)} files were extracted.`
            : "Nothing was written.",
        );
      } else {
        status = err instanceof Error ? err.message : "The archive could not be extracted.";
      }
    } finally {
      busy = "";
      job = null;
    }
  }

  function cancelExtract() {
    job?.abort();
  }

  async function openEntry(entry: ArchiveEntry) {
    if (busy || entry.is_dir || !host.openEntry) return;
    busy = "open";
    status = `Opening ${entry.name.split("/").pop()}…`;
    try {
      await host.openEntry(entry.name);
      status = "";
    } catch (err) {
      status = err instanceof Error ? err.message : "That file could not be opened.";
    } finally {
      busy = "";
    }
  }

  /** Tools menu: Extract All (the selection, or everything) and Extract To…. */
  export function runTool(id: string) {
    if (id === "extract") void extract(false);
    else if (id === "extract-to") void extract(true);
  }

  /**
   * The entry list's menu (docs/VISUAL_AUDIT.md 2.11 §6): on a row, Open and Extract for it
   * (or the selection it belongs to); everywhere, Extract All, Extract To… and Save a Copy….
   */
  function listMenu(event: MouseEvent) {
    const show = host.showMenu;
    if (!show || loading || error) return;
    event.preventDefault();
    event.stopPropagation();
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-index]") : null;
    const index = row ? Number(row.dataset.index) : -1;
    if (index >= 0 && !selected.has(entries[index].name)) {
      selected = new Set([entries[index].name]);
      anchor = index;
    }
    const names = index >= 0 ? [...selected] : [];
    const items: WorkspaceMenuItem[] = [];
    if (names.length) {
      const single = names.length === 1 ? entries.find((entry) => entry.name === names[0]) : undefined;
      if (single && !single.is_dir && host.openEntry) items.push({ label: ACTIONS.openFile, disabled: !!busy, action: () => void openEntry(single) });
      const label = names.length > 1 ? `Extract ${names.length} Items` : `Extract “${names[0].split("/").filter(Boolean).pop() ?? names[0]}”`;
      items.push({ label, disabled: !!busy, action: () => void extract(false, names) }, { separator: true });
    }
    items.push(
      { label: ACTIONS.extract, icon: "box-arrow-up", disabled: !!busy, action: () => void extract(false, undefined) },
      { label: ACTIONS.extractTo, disabled: !!busy, action: () => void extract(true) },
      { label: ACTIONS.saveCopy, icon: "save", action: () => void saveCopy() },
    );
    show(event.clientX, event.clientY, items);
  }

  async function saveCopy() {
    try {
      await host.saveCopy();
    } catch (err) {
      status = err instanceof Error ? err.message : "The copy could not be saved.";
    }
  }
</script>

<div class="desk-archive">
  <div class="desk-workspace-tools archive-tools" role="toolbar" aria-label="Archive">
    <button type="button" class="btn-tool primary" onclick={() => void extract(false)} disabled={!!busy || loading || !!error} title={extractLabel}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-box-arrow-up"></use></svg>
      <span class="ws-label">{busy === "extract" ? "Extracting…" : extractLabel}</span>
    </button>
    <button type="button" class="btn-tool" onclick={() => void extract(true)} disabled={!!busy || loading || !!error} title={ACTIONS.extractTo}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg><span class="ws-label">{ACTIONS.extractTo}</span>
    </button>
    <button type="button" class="btn-tool" onclick={() => void saveCopy()} title={ACTIONS.saveCopy}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-save"></use></svg><span class="ws-label">{ACTIONS.saveCopy}</span>
    </button>
  </div>

  {#if loading}
    <p class="desk-empty">Reading the archive…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <div class="archive-scroll" role="presentation" oncontextmenu={listMenu}>
      {#if entries.length}
        <ul
          class="archive-list"
          role="listbox"
          aria-label="Archive contents"
          aria-multiselectable="true"
          tabindex="0"
          onkeydown={listKeydown}
        >
          {#each entries as entry, index}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <li
              role="option"
              aria-selected={selected.has(entry.name)}
              class:selected={selected.has(entry.name)}
              title={entry.is_dir ? entry.name : `${entry.name} · double-click to open`}
              data-index={index}
              onclick={(event) => select(event, index)}
              ondblclick={() => void openEntry(entry)}
            >
              <svg aria-hidden="true" class="ico" viewBox="0 0 256 256">
                <use href={iconFor(entry)}></use>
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

    {#if busy === "extract"}
      <div class="archive-job">
        <JobStatus label={progress.label} done={progress.done} total={progress.total} active onCancel={cancelExtract} />
      </div>
    {/if}

    {#if !showFooter}
      <p class="archive-status" role="status" aria-live="polite">{status || hint}</p>
    {/if}
  {/if}
</div>

{#if showFooter}
  <footer class="desk-window-footer statusbar">
    <span class="statusbar-cell ws-foot-opt">{format}</span>
    <span class="statusbar-cell">{entryCount}</span>
    {#if count}<span class="statusbar-cell">{count} selected</span>{/if}
    <span class="statusbar-cell ws-foot-opt">Local only</span>
    <span class="statusbar-end archive-live" role="status" aria-live="polite" title={status || hint}>
      {busy && !status ? "Working…" : status || (loading || error ? "" : hint)}
    </span>
  </footer>
{/if}

<style>
  .desk-archive {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px;
    background: var(--bg-canvas);
  }
  .desk-workspace-tools {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    flex: none;
    margin-bottom: 8px;
  }
  .archive-scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
  }
  .archive-list:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .archive-list { list-style: none; margin: 0; padding: 4px; }
  .archive-list li {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px;
    border-radius: var(--radius-control);
    font-size: var(--text-xs);
  }
  .archive-list li { cursor: default; user-select: none; }
  .archive-list li:hover { background: var(--bg-subtle); }
  .archive-list li.selected,
  .archive-list li.selected:hover { background: var(--selection-bg); color: var(--selection-text); }
  .archive-list .ico { width: 16px; height: 16px; color: var(--text-secondary); }
  .entry-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .entry-size { flex: none; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
  .archive-note { margin: 6px 0 0; color: var(--text-secondary); font-size: var(--text-2xs); }
  .archive-job { flex: none; margin-top: 8px; }
  .archive-status { margin: 8px 0 0; min-height: 16px; font-size: var(--text-xs); color: var(--text-secondary); }
  .desk-empty { color: var(--text-secondary); font-size: var(--text-xs); }
  .archive-live { display: block; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; }
</style>
