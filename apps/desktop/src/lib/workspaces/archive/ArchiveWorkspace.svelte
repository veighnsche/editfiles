<script lang="ts">
  import { ACTIONS } from "../../vocabulary.ts";
  import { onDestroy, onMount, tick } from "svelte";
  import { cancelledMessage } from "../../limits.ts";
  import { formatCount } from "../../format.ts";
  import JobStatus from "../JobStatus.svelte";
  import { isJobCancelled, type JobOptions, type JobProgress } from "../jobs";
  import type { ArchiveData, ArchiveDoc, ArchiveEntry, ArchiveHost, WorkspaceMenuItem } from "../contracts";

  /** The web host additionally accepts a job on `list`, so a TAR/GZ scan can be stopped. */
  type ListHost = ArchiveHost & { list(options?: JobOptions): Promise<ArchiveData> };
  /** Optional host facts: a streamed web archive can stop; an in-memory one cannot. */
  type JobHost = ArchiveHost & { cancellableList?: boolean; cancellableExtract?: boolean; dispose?: () => void };

  export let doc: ArchiveDoc;
  export let host: ListHost;
  export let showFooter = true;

  const PAGE = 500;
  const ROW = 34;
  const OVERSCAN = 6;
  const AUTO_OPEN_MAX = 512 * 1024 * 1024;

  let entries: ArchiveEntry[] = [];
  let total = 0;
  let format = doc.ext.toUpperCase();
  let truncated = false;
  let loading = true;
  let listCancelled = false;
  let error = "";
  let busy = "";
  let status = "";
  let job: AbortController | null = null;
  let progress: JobProgress = { done: 0, label: "Extracting" };
  /** Selected entry names; the last clicked one anchors Shift-click ranges. */
  let selected = new Set<string>();
  let anchor = -1;

  /** Paged mode is on only for long archives; small ones keep the plain list. */
  let paged = false;
  let loaded: ArchiveEntry[] = [];
  let loadedStart = 0;
  let scroller: HTMLElement | null = null;
  let viewHeight = 480;
  let scrollTop = 0;
  let loadToken = 0;

  $: count = selected.size;
  $: extractLabel = count ? `Extract ${count} Selected` : ACTIONS.extract;
  $: canCancelList = (host as JobHost).cancellableList !== false;
  $: canCancelExtract = (host as JobHost).cancellableExtract !== false;
  $: entryCount = paged
    ? `${formatCount(total)} ${total === 1 ? "entry" : "entries"}`
    : `${entries.length}${truncated ? "+" : ""} ${entries.length === 1 ? "entry" : "entries"}`;
  $: vStart = Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN);
  $: vEnd = Math.min(total, Math.ceil((scrollTop + viewHeight) / ROW) + OVERSCAN);
  $: visibleRows = paged
    ? loaded
        .map((entry, index) => ({ entry, index: loadedStart + index }))
        .filter((row) => row.index >= vStart && row.index < vEnd)
    : [];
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
    const controller = new AbortController();
    job = controller;
    busy = "list";
    progress = { done: 0, label: "Reading the archive" };
    try {
      const data = await host.list({
        signal: controller.signal,
        onProgress: (next) => {
          progress = { ...next, label: next.label || "Reading the archive" };
        },
      });
      total = data.total ?? data.entries.length;
      format = data.format;
      truncated = data.truncated;
      if (data.total !== undefined && data.total > data.entries.length && host.listPage) {
        paged = true;
        loaded = data.entries;
        loadedStart = 0;
      } else {
        entries = data.entries;
      }
    } catch (err) {
      if (isJobCancelled(err)) listCancelled = true;
      else error = err instanceof Error ? err.message : "This archive could not be read.";
    } finally {
      loading = false;
      busy = "";
      job = null;
    }
    if (paged) {
      await tick();
      onScroll();
    }
    if (!error && !listCancelled) void openOnlyFile();
  });

  onDestroy(() => {
    job?.abort();
    (host as JobHost).dispose?.();
  });

  /**
   * A single-file .gz, or an archive with one file in it, opens that file directly
   * (once per file: a restored window doesn't open it again). A long listing never
   * auto-opens, and neither does a file too large to extract.
   */
  async function openOnlyFile() {
    if (paged) return;
    const files = entries.filter((entry) => !entry.is_dir);
    if (files.length !== 1 || truncated || !host.openEntry) return;
    if (files[0].size > AUTO_OPEN_MAX) return;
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

  function onScroll() {
    if (!paged || !scroller) return;
    scrollTop = scroller.scrollTop;
    const start = Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN);
    const end = Math.min(total, Math.ceil((scrollTop + viewHeight) / ROW) + OVERSCAN);
    void ensureLoaded(start, end);
  }

  /** Fetch the page(s) that cover [start, end) and keep only that window in memory. */
  async function ensureLoaded(start: number, end: number) {
    if (!host.listPage || end <= start) return;
    if (start >= loadedStart && end <= loadedStart + loaded.length) return;
    const token = ++loadToken;
    const from = Math.floor(start / PAGE) * PAGE;
    const to = Math.min(total, Math.max(end, from + PAGE));
    try {
      const page = await host.listPage(from, Math.max(0, to - from));
      if (token !== loadToken) return;
      if (page.total !== total) total = page.total;
      loadedStart = from;
      loaded = page.entries;
    } catch {
      // Keep the rows that are already loaded; scrolling again retries.
    }
  }

  async function entryAt(index: number): Promise<ArchiveEntry | null> {
    if (!paged) return entries[index] ?? null;
    if (index >= loadedStart && index < loadedStart + loaded.length) return loaded[index - loadedStart];
    if (!host.listPage) return null;
    const page = await host.listPage(index, 1);
    return page.entries[0] ?? null;
  }

  function entryAtName(name: string): ArchiveEntry | undefined {
    return paged ? loaded.find((entry) => entry.name === name) : entries.find((entry) => entry.name === name);
  }

  async function namesBetween(from: number, to: number): Promise<string[]> {
    if (!paged) return entries.slice(from, to + 1).map((entry) => entry.name);
    if (!host.listPage) return [];
    const page = await host.listPage(from, to - from + 1);
    return page.entries.map((entry) => entry.name);
  }

  async function select(event: MouseEvent, index: number) {
    const base = event.metaKey || event.ctrlKey || event.shiftKey ? selected : new Set<string>();
    if (event.shiftKey && anchor >= 0) {
      const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
      const names = await namesBetween(from, to);
      const next = new Set(base);
      for (const name of names) next.add(name);
      selected = next;
      return;
    }
    const entry = await entryAt(index);
    if (!entry) return;
    const next = new Set(base);
    if ((event.metaKey || event.ctrlKey) && next.has(entry.name)) {
      next.delete(entry.name);
    } else {
      next.add(entry.name);
    }
    anchor = index;
    selected = next;
  }

  async function selectAll() {
    if (!paged) {
      selected = new Set(entries.map((entry) => entry.name));
      return;
    }
    if (!host.listPage) return;
    const next = new Set<string>();
    const step = 2000;
    for (let offset = 0; offset < total; offset += step) {
      const page = await host.listPage(offset, Math.min(step, total - offset));
      for (const entry of page.entries) next.add(entry.name);
    }
    selected = next;
  }

  function listKeydown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      void selectAll();
    } else if (event.key === "Escape") {
      selected = new Set();
    } else if (event.key === "Enter" && count === 1) {
      const name = [...selected][0];
      if (name && !name.endsWith("/")) void openByName(name);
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

  function cancelJob() {
    job?.abort();
  }

  async function openEntry(entry: ArchiveEntry) {
    if (busy || entry.is_dir || !host.openEntry) return;
    await openByName(entry.name);
  }

  async function openByName(name: string) {
    if (busy || !host.openEntry) return;
    busy = "open";
    status = `Opening ${name.split("/").pop()}…`;
    try {
      await host.openEntry(name);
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
  async function listMenu(event: MouseEvent) {
    const show = host.showMenu;
    if (!show || loading || error) return;
    event.preventDefault();
    event.stopPropagation();
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-index]") : null;
    const index = row ? Number(row.dataset.index) : -1;
    let rowEntry: ArchiveEntry | null = null;
    if (index >= 0) {
      rowEntry = await entryAt(index);
      if (!rowEntry) return;
      if (!selected.has(rowEntry.name)) {
        selected = new Set([rowEntry.name]);
        anchor = index;
      }
    }
    const names = index >= 0 ? [...selected] : [];
    const items: WorkspaceMenuItem[] = [];
    if (names.length) {
      const single = names.length === 1 ? rowEntry ?? entryAtName(names[0]) : undefined;
      if (single && !single.is_dir && host.openEntry) {
        items.push({ label: ACTIONS.openFile, disabled: !!busy, action: () => void openEntry(single) });
      }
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
    <button type="button" class="btn-tool primary" onclick={() => void extract(false)} disabled={!!busy || loading || !!error || listCancelled} title={extractLabel}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-box-arrow-up"></use></svg>
      <span class="ws-label">{busy === "extract" ? "Extracting…" : extractLabel}</span>
    </button>
    <button type="button" class="btn-tool" onclick={() => void extract(true)} disabled={!!busy || loading || !!error || listCancelled} title={ACTIONS.extractTo}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-folder"></use></svg><span class="ws-label">{ACTIONS.extractTo}</span>
    </button>
    <button type="button" class="btn-tool" onclick={() => void saveCopy()} title={ACTIONS.saveCopy}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-save"></use></svg><span class="ws-label">{ACTIONS.saveCopy}</span>
    </button>
  </div>

  {#if busy === "list" || busy === "extract"}
    <div class="archive-job">
      <JobStatus
        label={progress.label}
        done={progress.done}
        total={progress.total}
        active
        onCancel={busy === "list" ? (canCancelList ? cancelJob : undefined) : canCancelExtract ? cancelJob : undefined}
      />
    </div>
  {/if}

  {#if loading}
    <p class="desk-empty">Reading the archive…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else if listCancelled}
    <p class="desk-empty">Reading was cancelled.</p>
  {:else}
    <div class="archive-scroll" role="presentation" oncontextmenu={listMenu} bind:this={scroller} bind:clientHeight={viewHeight} onscroll={onScroll}>
      {#if paged}
        {#if total}
          <ul
            class="archive-list virtual"
            role="listbox"
            aria-label="Archive contents"
            aria-multiselectable="true"
            tabindex="0"
            onkeydown={listKeydown}
            style:height={`${total * ROW}px`}
          >
            {#each visibleRows as row (row.index)}
              <!-- svelte-ignore a11y_click_events_have_key_events -->
              <li
                role="option"
                aria-selected={selected.has(row.entry.name)}
                aria-posinset={row.index + 1}
                class:selected={selected.has(row.entry.name)}
                title={row.entry.is_dir ? row.entry.name : `${row.entry.name} · double-click to open`}
                data-index={row.index}
                style:top={`${row.index * ROW}px`}
                onclick={(event) => void select(event, row.index)}
                ondblclick={() => void openEntry(row.entry)}
              >
                <svg aria-hidden="true" class="ico" viewBox="0 0 256 256">
                  <use href={iconFor(row.entry)}></use>
                </svg>
                <span class="entry-name">{row.entry.name}</span>
                {#if !row.entry.is_dir}<span class="entry-size">{formatBytes(row.entry.size)}</span>{/if}
              </li>
            {/each}
          </ul>
        {:else}
          <p class="desk-empty">This archive is empty.</p>
        {/if}
      {:else if entries.length}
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
              onclick={(event) => void select(event, index)}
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

    {#if !paged && truncated}
      <p class="archive-note">Showing the first {entries.length} entries.</p>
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
      {busy && !status ? "Working…" : status || (loading || error || listCancelled ? "" : hint)}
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
  .archive-list.virtual { position: relative; padding: 0; }
  .archive-list.virtual li {
    position: absolute;
    left: 4px;
    right: 4px;
    height: 34px;
    padding: 0 8px;
    box-sizing: border-box;
  }
  .archive-note { margin: 6px 0 0; color: var(--text-secondary); font-size: var(--text-2xs); }
  .archive-job { flex: none; margin-bottom: 8px; }
  .archive-status { margin: 8px 0 0; min-height: 16px; font-size: var(--text-xs); color: var(--text-secondary); }
  .desk-empty { color: var(--text-secondary); font-size: var(--text-xs); }
  .archive-live { display: block; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; }
</style>
