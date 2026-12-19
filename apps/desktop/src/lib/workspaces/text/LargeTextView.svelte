<script lang="ts">
  // Read-only view for text too large to edit as one string (docs/LARGE_FILES_PLAN.md 3.5).
  // The host keeps a line index; this view asks for the lines it needs, never the whole file.
  // Fixed line height and no wrapping make every line a known height, so the scrollbar covers
  // the whole file and Go to Line works. Very long files map the scrollbar proportionally
  // instead of asking the browser for a 2-billion-pixel element.
  import { onDestroy, onMount, tick } from "svelte";
  import type { TextDoc, TextHost } from "../contracts";
  import { ACTIONS, SIZE } from "../../vocabulary";
  import { formatBytes, formatCount } from "../../format";
  import { cancelledMessage, readOnlyMessage } from "../../limits";
  import { clipLargeLine, type LargeTextInfo, type LargeTextMatch } from "./textFormat";
  import { isJobCancelled, type JobProgress } from "../jobs";
  import JobStatus from "../JobStatus.svelte";
  import FindBar from "../FindBar.svelte";

  export let doc: TextDoc;
  export let host: TextHost;
  export let info: LargeTextInfo;
  export let showFooter = true;
  export let zoom = 1;

  /** Row height in pixels; it must match --large-line-height in the styles below. */
  const BASE_LINE_HEIGHT = 20;
  /** Past this height browsers clamp or misplace scrollbars, so the scrollbar is scaled. */
  const MAX_TRACK = 8_000_000;
  const PAGE = 200;
  const OVERSCAN = 20;
  const MAX_RESULTS = 100;

  let copied = false;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  let scroller: HTMLDivElement | undefined;
  let viewportHeight = 600;
  let firstLine = 0;
  let windowTop = 0;
  let markedLine = -1;
  let rows: Array<{ number: number; text: string; clipped: boolean }> = [];
  let loadError = "";

  /** The pages read so far, by page number, and the order they were last used in. */
  const pages = new Map<number, string[]>();
  let order: number[] = [];
  const pending = new Map<number, Promise<string[]>>();
  let run = 0;
  let frame = 0;

  let goOpen = false;
  let goValue = 1;
  let goInput: HTMLInputElement | undefined;

  let findOpen = false;
  let query = "";
  let results: LargeTextMatch[] = [];
  let searchCurrent = -1;
  let searching = false;
  let searchController: AbortController | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let searchProgress: JobProgress = { done: 0, label: "Searching" };
  let searchError = "";
  let searchNote = "";
  let findBar: { focus: () => Promise<void>; focusQuery: () => void } | undefined;

  let observer: ResizeObserver | undefined;

  $: lineHeight = Math.max(14, Math.round(BASE_LINE_HEIGHT * zoom));
  $: lineTotal = Math.max(1, info.lines);
  $: logicalHeight = lineTotal * lineHeight;
  $: scaled = logicalHeight > MAX_TRACK;
  $: trackHeight = scaled ? MAX_TRACK : logicalHeight;
  $: numberWidth = Math.min(160, Math.max(44, `${lineTotal}`.length * 10 + 16));
  $: notice = info.readOnly ? readOnlyMessage(info.bytes) : "This file opens in a quick read-only view.";
  $: shownResults = results.slice(0, MAX_RESULTS);
  $: if (scroller && lineHeight) scheduleRefresh();

  /** How many whole lines fit in the scroll viewport, plus a little slack. */
  function visibleLines(): number {
    const height = scroller?.clientHeight || viewportHeight;
    return Math.max(1, Math.ceil(height / lineHeight) + 2);
  }

  /** Scroll top, in the scaled mode, to the first line at (or after) `line`. */
  function scrollTopFor(line: number): number {
    const element = scroller;
    if (!element) return 0;
    const maxScroll = Math.max(0, trackHeight - element.clientHeight);
    if (!scaled) return Math.max(0, (line - 1) * lineHeight);
    const maxFirst = Math.max(1, lineTotal - visibleLines());
    return Math.round(((line - 1) / maxFirst) * maxScroll);
  }

  /** The first line shown at `top`. */
  function lineFor(top: number): number {
    const element = scroller;
    if (!element || !scaled) return Math.max(0, Math.floor(top / lineHeight));
    const maxScroll = Math.max(1, trackHeight - element.clientHeight);
    const ratio = Math.min(1, Math.max(0, top / maxScroll));
    return Math.round(ratio * Math.max(0, lineTotal - visibleLines()));
  }

  function touch(page: number) {
    order = order.filter((item) => item !== page);
    order.push(page);
    while (order.length > 12) {
      const oldest = order.shift();
      if (oldest !== undefined) pages.delete(oldest);
    }
  }

  /** One page of lines, shared with a request already in flight. */
  function pageLines(page: number): Promise<string[]> {
    const read = host.lines;
    if (!read) return Promise.reject(new Error("This file could not be read."));
    const existing = pending.get(page);
    if (existing) return existing;
    const from = page * PAGE;
    const count = Math.min(PAGE, lineTotal - from);
    const request = read(from, count).finally(() => pending.delete(page));
    pending.set(page, request);
    return request;
  }

  function scheduleRefresh() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      void refreshNow();
    });
  }

  function onScroll() {
    if (!scroller) return;
    const line = lineFor(scroller.scrollTop);
    if (line === firstLine) return;
    firstLine = line;
    scheduleRefresh();
  }

  /** Read the pages the viewport needs and draw the rows that are known. */
  async function refreshNow() {
    const element = scroller;
    if (!element) return;
    viewportHeight = element.clientHeight || viewportHeight;
    const count = visibleLines() + OVERSCAN * 2;
    const first = Math.max(0, firstLine - OVERSCAN);
    const last = Math.min(lineTotal, first + count);
    const wanted: number[] = [];
    for (let page = Math.floor(first / PAGE); page <= Math.floor((last - 1) / PAGE); page++) {
      if (!pages.has(page)) wanted.push(page);
    }
    const current = (run += 1);
    loadError = "";
    // A page already being read is shared through `pending`, so this run still waits for it.
    await Promise.all(
      wanted.map(async (page) => {
        try {
          const lines = await pageLines(page);
          if (current !== run) return;
          pages.set(page, lines);
          touch(page);
        } catch (err) {
          if (current === run) loadError = err instanceof Error ? err.message : "Some lines could not be read.";
        }
      }),
    );
    if (current !== run) return;
    const built: Array<{ number: number; text: string; clipped: boolean }> = [];
    for (let index = first; index < last; index++) {
      const page = pages.get(Math.floor(index / PAGE));
      const raw = page?.[index % PAGE];
      const clipped = raw === undefined ? null : clipLargeLine(raw);
      built.push({ number: index + 1, text: clipped?.text ?? "", clipped: !!clipped?.clipped });
    }
    rows = built;
    windowTop = scaled ? Math.max(0, element.scrollTop - OVERSCAN * lineHeight) : first * lineHeight;
  }

  function jumpTo(line: number) {
    const element = scroller;
    if (!element) return;
    const target = Math.max(1, Math.min(Math.round(line) || 1, lineTotal));
    element.scrollTop = scrollTopFor(target);
    // At the end of the file, keep a full window of lines rather than blank space below.
    firstLine = Math.min(target - 1, Math.max(0, lineTotal - visibleLines()));
    markedLine = target;
    goOpen = false;
    void refreshNow();
  }

  export async function openGoTo() {
    goOpen = true;
    goValue = markedLine > 0 ? markedLine : firstLine + 1;
    await tick();
    goInput?.focus();
    goInput?.select();
  }

  /** Copy the marked line (or the first visible line) unclipped from the page cache. */
  export async function copyLine() {
    const target = markedLine > 0 ? markedLine : firstLine + 1;
    const zeroBased = Math.max(0, Math.min(target - 1, lineTotal - 1));
    const pageIndex = Math.floor(zeroBased / PAGE);
    try {
      const lines = pages.get(pageIndex) ?? (await pageLines(pageIndex));
      const full = lines[zeroBased % PAGE] ?? "";
      if (host.copyText) await host.copyText(full);
      else await navigator.clipboard.writeText(full);
      copied = true;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copied = false), 1500);
      host.notify(`Copied line ${formatCount(target)}.`);
    } catch {
      host.notify("The clipboard isn't available here.");
    }
  }

  async function copyMatches() {
    if (!results.length) return;
    const text = results.map((match) => `${match.line + 1}: ${match.preview}`).join("\n");
    try {
      if (host.copyText) await host.copyText(text);
      else await navigator.clipboard.writeText(text);
      host.notify(`Copied ${formatCount(results.length)} ${results.length === 1 ? "match" : "matches"}.`);
    } catch {
      host.notify("The clipboard isn't available here.");
    }
  }

  function goKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      jumpTo(goValue);
    } else if (event.key === "Escape") {
      event.preventDefault();
      goOpen = false;
    }
  }

  export async function find() {
    findOpen = true;
    await tick();
    await findBar?.focus();
    if (query && !results.length && !searching) runSearch();
  }

  function cancelSearch(note = false) {
    const wasSearching = searching;
    searchController?.abort();
    searchController = null;
    searching = false;
    if (note && wasSearching) searchNote = cancelledMessage();
  }

  function closeFind() {
    if (searching) {
      cancelSearch(true);
      return;
    }
    findOpen = false;
    results = [];
    searchCurrent = -1;
    searchError = "";
    searchNote = "";
  }

  function queueSearch() {
    clearTimeout(searchTimer);
    if (searching) cancelSearch();
    results = [];
    searchCurrent = -1;
    searchError = "";
    searchNote = "";
    searchTimer = setTimeout(() => runSearch(), 300);
  }

  function runSearch() {
    const search = host.search;
    if (!search) return;
    clearTimeout(searchTimer);
    searchController?.abort();
    const controller = new AbortController();
    searchController = controller;
    searchError = "";
    searchNote = "";
    if (!query) {
      results = [];
      searchCurrent = -1;
      searching = false;
      return;
    }
    searching = true;
    searchProgress = { done: 0, label: "Searching" };
    void search(query, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (!controller.signal.aborted) searchProgress = progress;
      },
    })
      .then((found) => {
        if (controller.signal.aborted) return;
        results = found;
        searchCurrent = found.length ? 0 : -1;
        if (found.length) jumpTo(found[0].line + 1);
      })
      .catch((err) => {
        if (controller.signal.aborted || isJobCancelled(err)) return;
        searchError = err instanceof Error ? err.message : "The search could not run.";
        results = [];
        searchCurrent = -1;
      })
      .finally(() => {
        if (searchController === controller) {
          searchController = null;
          searching = false;
        }
      });
  }

  function stepSearch(delta: 1 | -1) {
    if (!results.length) return;
    searchCurrent =
      searchCurrent < 0
        ? delta > 0
          ? 0
          : results.length - 1
        : (searchCurrent + delta + results.length) % results.length;
    jumpTo(results[searchCurrent].line + 1);
  }

  function showMatch(index: number) {
    searchCurrent = index;
    jumpTo(results[index].line + 1);
  }

  function previewOf(match: LargeTextMatch): string {
    return match.preview.length > 200 ? `${match.preview.slice(0, 200)}…` : match.preview;
  }

  onMount(() => {
    if (scroller) {
      viewportHeight = scroller.clientHeight || viewportHeight;
      observer = new ResizeObserver(() => {
        if (!scroller) return;
        viewportHeight = scroller.clientHeight;
        scheduleRefresh();
      });
      observer.observe(scroller);
    }
    void refreshNow();
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  });

  onDestroy(() => {
    clearTimeout(searchTimer);
    clearTimeout(copiedTimer);
    searchController?.abort();
    cancelAnimationFrame(frame);
  });
</script>

<div class="large-view">
  <div class="large-tools">
    <span class="badge">{SIZE.readOnly}</span>
    <span class="large-facts">{formatBytes(info.bytes)} · {formatCount(lineTotal)} {lineTotal === 1 ? "line" : "lines"}</span>
    <button type="button" class="btn-tool" onclick={() => void copyLine()} title={markedLine > 0 ? `Copy line ${formatCount(markedLine)}` : "Copy the current line"}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={copied ? "#i-check" : "#i-copy"}></use></svg><span class="ws-label">{copied ? "Copied" : "Copy Line"}</span>
    </button>
    <button type="button" class="btn-tool" onclick={() => void openGoTo()}>{ACTIONS.goToLine}</button>
    <button type="button" class="btn-tool" onclick={() => void find()}>Find…</button>
    {#if goOpen}
      <div class="goto">
        <label>
          <span>Line</span>
          <input
            bind:this={goInput}
            bind:value={goValue}
            type="number"
            min="1"
            max={lineTotal}
            aria-label="Line number"
            onkeydown={goKeydown}
          />
        </label>
        <button type="button" class="btn-tool" onclick={() => jumpTo(goValue)}>Go</button>
      </div>
    {/if}
  </div>

  <p class="large-notice">{notice}</p>

  {#if findOpen}
    <FindBar
      bind:this={findBar}
      bind:query
      current={searchCurrent}
      total={results.length}
      busy={searching}
      note={searchNote ? "Cancelled" : ""}
      placeholder="Find in file"
      error={searchError}
      errorDetail={searchError}
      onStep={stepSearch}
      onClose={closeFind}
      onQueryChange={queueSearch}
    />
    {#if searching}
      <div class="large-job">
        <JobStatus label={searchProgress.label} done={searchProgress.done} total={searchProgress.total} active onCancel={() => cancelSearch(true)} />
      </div>
    {:else if searchNote}
      <p class="large-hint">{searchNote}</p>
    {:else if query && !searchError}
      <p class="large-hint">
        {results.length
          ? `${formatCount(results.length)} ${results.length === 1 ? "match" : "matches"}`
          : "No matches"}
        {#if results.length}
          <button type="button" class="btn-tool large-copy-matches" onclick={() => void copyMatches()}>Copy Matches</button>
        {/if}
      </p>
    {/if}
    {#if shownResults.length}
      <ol class="large-results" aria-label="Search results">
        {#each shownResults as result, index}
          <li class:current={index === searchCurrent}>
            <button type="button" onclick={() => showMatch(index)}>
              <span class="line-number">{formatCount(result.line + 1)}</span>
              <span class="line-preview">{previewOf(result)}</span>
            </button>
          </li>
        {/each}
      </ol>
      {#if results.length > shownResults.length}
        <p class="large-hint">Showing the first {formatCount(shownResults.length)} of {formatCount(results.length)} matches.</p>
      {/if}
    {/if}
  {/if}

  {#if loadError}<p class="large-error">{loadError}</p>{/if}

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="large-scroll"
    style:--large-line-height={`${lineHeight}px`}
    style:--large-font-size={`calc(var(--text-sm) * ${zoom})`}
    bind:this={scroller}
    tabindex="0"
    role="region"
    aria-label={`Read ${doc.name}`}
    onscroll={onScroll}
  >
    <div class="large-spacer" style:height={`${trackHeight}px`}></div>
    <div class="large-window" style:top={`${windowTop}px`}>
      {#each rows as row (row.number)}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <div class="large-line" class:marked={row.number === markedLine} onclick={() => (markedLine = row.number)} title={row.clipped ? "This line is longer than 10,000 characters; it is cut here." : undefined}>
          <span class="large-line-number" style:width={`${numberWidth}px`}>{formatCount(row.number)}</span>
          <span class="large-line-text">{row.text}</span>
        </div>
      {/each}
    </div>
  </div>
</div>

{#if showFooter}
  <footer class="desk-window-footer statusbar">
    <span class="statusbar-cell ws-foot-opt">{doc.ext.toUpperCase()}</span>
    <span class="statusbar-cell">{info.encoding} · {info.lineEnding}</span>
    <span class="statusbar-end">
      <span class="statusbar-cell">{formatCount(lineTotal)} {lineTotal === 1 ? "line" : "lines"}</span>
      <span class="statusbar-cell ws-foot-opt">{formatBytes(info.bytes)}</span>
      <span class="statusbar-cell">Line {formatCount(firstLine + 1)}</span>
    </span>
  </footer>
{/if}

<style>
  .large-view { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .large-tools {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 12px;
    flex: none;
    min-width: 0;
    margin-bottom: 8px;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    white-space: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .badge {
    flex: none;
    padding: 2px 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    color: var(--text-primary);
    font-weight: 500;
  }
  .large-facts { flex: none; font-variant-numeric: tabular-nums; }
  .goto { display: flex; align-items: center; gap: 6px; }
  .goto label { display: inline-flex; align-items: center; gap: 6px; }
  .goto input {
    width: 96px;
    height: var(--control-sm);
    padding: 0 6px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-variant-numeric: tabular-nums;
  }
  .large-notice {
    flex: none;
    margin: 0 0 8px;
    padding: 6px 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-size: var(--text-xs);
    line-height: 1.5;
  }
  .large-job { flex: none; margin-bottom: 8px; }
  .large-hint { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; color: var(--text-secondary); font-size: var(--text-xs); }
  .large-copy-matches { margin-left: auto; }
  .large-error { margin: 0 0 8px; color: var(--text-danger); font-size: var(--text-xs); }
  .large-results {
    flex: none;
    max-height: 160px;
    margin: 0 0 8px;
    padding: 0;
    overflow: auto;
    list-style: none;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
  }
  .large-results li { border-bottom: 1px solid var(--border-subtle); }
  .large-results li:last-child { border-bottom: 0; }
  .large-results button {
    display: flex;
    gap: 12px;
    width: 100%;
    padding: 3px 8px;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .large-results li.current button,
  .large-results button:hover { background: var(--bg-hover); }
  .large-results .line-number {
    flex: none;
    min-width: 64px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .large-results .line-preview {
    min-width: 0;
    overflow: hidden;
    white-space: pre;
    text-overflow: ellipsis;
  }
  .large-scroll {
    position: relative;
    flex: 1;
    min-height: 160px;
    overflow: auto;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
    --large-line-height: 20px;
    font-family: var(--font-mono);
    font-size: var(--large-font-size, var(--text-sm));
    font-weight: 400;
    line-height: var(--large-line-height);
  }
  .large-scroll:focus-visible { outline: 1px solid var(--focus-ring); outline-offset: -1px; }
  .large-spacer { width: 1px; }
  .large-window { position: absolute; left: 0; top: 0; min-width: 100%; width: max-content; }
  .large-line {
    display: flex;
    height: var(--large-line-height, 20px);
    line-height: var(--large-line-height, 20px);
    white-space: pre;
  }
  .large-line.marked { background: var(--highlight-match-active); }
  .large-line-number {
    position: sticky;
    left: 0;
    z-index: 1;
    flex: none;
    padding-right: 12px;
    border-right: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    text-align: right;
    user-select: none;
  }
  .large-line-text { padding-left: 12px; }
  @container workspace (max-width: 600px) {
    .large-line-number { padding-right: 8px; }
    .large-line-text { padding-left: 8px; }
    .large-results { max-height: 120px; }
  }
</style>
