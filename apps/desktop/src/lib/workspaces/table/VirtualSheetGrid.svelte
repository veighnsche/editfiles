<script lang="ts">
  // The grid for a table that is too large to hold whole (docs/LARGE_FILES_PLAN.md 3.5).
  // Rows come from the host in pages of 500 with a small LRU; both axes are windowed, the
  // header and row numbers stay put, and cell edits live in the workspace's patch map.
  import { onMount, tick } from "svelte";

  export let readRows: (from: number, count: number) => Promise<string[][]> = async () => [];
  /** Every row of the sheet, including the header row when there is one. */
  export let rowCount = 0;
  export let columnCount = 1;
  export let header = true;
  /** The rows the host showed first: drawn at once, then page 0 fills in behind them. */
  export let seedRows: string[][] = [];
  /** Edited cells, "row:column" to its new value. */
  export let patch: Record<string, string> = {};
  export let label = "Table";
  export let matches: Set<string> = new Set();
  export let activeMatch = "";
  export let onCellInput: (rowIndex: number, column: number, value: string) => void = () => {};
  export let onCellCommit: (rowIndex: number, column: number, before: string, after: string) => void = () => {};
  export let onCellContextMenu:
    | ((event: MouseEvent, rowIndex: number, column: number) => void)
    | null = null;
  export let onCellKeydown:
    | ((event: KeyboardEvent, rowIndex: number, column: number) => void)
    | null = null;
  export let onLoadError: ((error: unknown) => void) | null = null;
  /** Sheet tabs hang from the grid's bottom edge: square bottom corners. */
  export let attached = false;

  const PAGE = 500;
  const MAX_PAGES = 20;
  const ROW_H = 28;
  const HEAD_H = 32;
  const ROWNO_W = 52;
  const COL_W = 160;
  const OVERSCAN = 6;
  /** Above this the scrollbar is scaled, so 3,000,000 rows still reach the last one. */
  const SCROLL_LIMIT = 8_000_000;

  let scrollEl: HTMLDivElement | undefined;
  let viewW = 800;
  let viewH = 400;
  let scrollTop = 0;
  let scrollLeft = 0;
  let epoch = 0;
  let editStart = "";

  let pages = new Map<number, string[][]>();
  const inflight = new Map<number, Promise<void>>();
  const failed = new Set<number>();
  let lastSeed: string[][] | null = null;
  /** Bumped when the workspace starts a new session, so old reads cannot land in it. */
  let session = 0;

  const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

  $: columnsTotal = Math.max(1, columnCount);
  $: offset = header ? 1 : 0;
  $: dataRows = Math.max(0, rowCount - offset);
  $: totalWidth = ROWNO_W + columnsTotal * COL_W;
  $: realHeight = HEAD_H + dataRows * ROW_H;
  $: scaled = realHeight > SCROLL_LIMIT;
  $: canvasHeight = Math.max(HEAD_H + ROW_H, scaled ? SCROLL_LIMIT : realHeight);
  $: maxScroll = Math.max(0, canvasHeight - viewH);
  $: bodyHeight = Math.max(ROW_H, viewH - HEAD_H);
  $: visibleCount = Math.ceil(bodyHeight / ROW_H);
  $: firstData = clamp(
    scaled
      ? Math.round((scrollTop / Math.max(1, maxScroll)) * Math.max(0, dataRows - visibleCount))
      : Math.floor(scrollTop / ROW_H) - 2,
    0,
    Math.max(0, dataRows - 1),
  );
  $: lastData = Math.min(dataRows - 1, firstData + visibleCount + OVERSCAN * 2);
  $: renderCount = Math.max(0, lastData - firstData + 1);
  $: shownRows = Array.from({ length: renderCount }, (_, index) => firstData + index);
  $: windowTop = HEAD_H + (scaled ? scrollTop : firstData * ROW_H);

  $: firstColumn = clamp(
    Math.floor(Math.max(0, scrollLeft - ROWNO_W) / COL_W) - 2,
    0,
    Math.max(0, columnsTotal - 1),
  );
  $: lastColumn = Math.min(
    columnsTotal - 1,
    firstColumn + Math.ceil(Math.max(0, viewW - ROWNO_W) / COL_W) + 4,
  );
  $: shownColumns = Array.from({ length: Math.max(0, lastColumn - firstColumn + 1) }, (_, index) => firstColumn + index);

  // A new first page: draw it now and let page 0 fill in if it is shorter than a page.
  $: if (seedRows !== lastSeed) {
    lastSeed = seedRows;
    session += 1;
    inflight.clear();
    failed.clear();
    pages = new Map(seedRows.length ? [[0, seedRows]] : []);
    epoch += 1;
  }

  // Fetch the pages the visible rows need, including a little beyond each edge.
  $: if (renderCount > 0) void ensureRange(offset + firstData, offset + lastData);

  function expected(page: number): number {
    return Math.max(0, Math.min(PAGE, rowCount - page * PAGE));
  }

  function touch(page: number) {
    const data = pages.get(page);
    if (!data) return;
    pages.delete(page);
    pages.set(page, data);
  }

  function remember(page: number, data: string[][]) {
    pages.set(page, data);
    while (pages.size > MAX_PAGES) {
      const oldest = pages.keys().next().value;
      if (oldest === undefined) break;
      pages.delete(oldest);
    }
    epoch += 1;
  }

  async function loadPage(page: number): Promise<void> {
    if (page < 0) return;
    const want = expected(page);
    const cached = pages.get(page);
    if (cached && cached.length >= want) return;
    if (failed.has(page)) return;
    const pending = inflight.get(page);
    if (pending) return pending;
    const token = session;
    const run = (async () => {
      try {
        const from = page * PAGE;
        const count = Math.max(1, Math.min(PAGE, Math.max(0, rowCount - from)));
        const data = await readRows(from, count);
        if (token !== session) return;
        remember(page, Array.isArray(data) ? data : []);
      } catch (error) {
        if (token !== session) return;
        failed.add(page);
        onLoadError?.(error);
      } finally {
        if (token === session) inflight.delete(page);
      }
    })();
    inflight.set(page, run);
    return run;
  }

  async function ensureRange(firstRow: number, lastRow: number) {
    if (!readRows || rowCount <= 0) return;
    const firstPage = Math.max(0, Math.floor(firstRow / PAGE));
    const lastPage = Math.max(0, Math.floor(Math.max(0, lastRow) / PAGE));
    for (let page = firstPage; page <= lastPage; page += 1) {
      touch(page);
      void loadPage(page);
    }
  }

  function pageRow(rowIndex: number): string[] | null {
    if (rowIndex < 0) return null;
    const page = Math.floor(rowIndex / PAGE);
    const data = pages.get(page);
    if (data) return data[rowIndex - page * PAGE] ?? null;
    void loadPage(page);
    return null;
  }

  /**
   * A cell's text: the patch wins, then the loaded page. `_epoch` redraws when a page lands;
   * `_patch` is here so Svelte sees the patch change and redraws the cells it edits.
   */
  function cellValue(rowIndex: number, column: number, _epoch: number, _patch: Record<string, string>): string {
    const edited = _patch[`${rowIndex}:${column}`];
    if (edited !== undefined) return edited;
    return pageRow(rowIndex)?.[column] ?? "";
  }

  function letter(index: number): string {
    let name = "";
    let n = index + 1;
    while (n > 0) {
      const rem = (n - 1) % 26;
      name = String.fromCharCode(65 + rem) + name;
      n = Math.floor((n - 1) / 26);
    }
    return name;
  }

  function measure() {
    if (!scrollEl) return;
    viewW = scrollEl.clientWidth;
    viewH = scrollEl.clientHeight;
  }

  onMount(() => {
    measure();
    if (!scrollEl) return;
    const observer = new ResizeObserver(measure);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  });

  function onScroll() {
    if (!scrollEl) return;
    scrollTop = scrollEl.scrollTop;
    scrollLeft = scrollEl.scrollLeft;
  }

  function scrollToDataIndex(index: number) {
    if (!scrollEl) return;
    const target = clamp(index, 0, Math.max(0, dataRows - 1));
    if (scaled) {
      const span = Math.max(1, dataRows - visibleCount);
      scrollEl.scrollTop = Math.round((target / span) * maxScroll);
    } else {
      scrollEl.scrollTop = target * ROW_H;
    }
    scrollTop = scrollEl.scrollTop;
  }

  /** Focus one cell, fetching and scrolling to it first. Row 0 is the header when there is one. */
  export async function focusCell(rowIndex: number, column: number) {
    if (!scrollEl) return;
    if (rowIndex >= offset) scrollToDataIndex(rowIndex - offset);
    else scrollEl.scrollTop = 0;
    const left = ROWNO_W + column * COL_W;
    if (left < scrollEl.scrollLeft + ROWNO_W) scrollEl.scrollLeft = Math.max(0, left - ROWNO_W);
    else if (left + COL_W > scrollEl.scrollLeft + viewW) scrollEl.scrollLeft = left + COL_W - viewW;
    scrollLeft = scrollEl.scrollLeft;
    await loadPage(Math.floor(Math.max(0, rowIndex) / PAGE));
    await tick();
    await tick();
    const element = scrollEl.querySelector<HTMLElement>(`[data-r="${rowIndex}"][data-c="${column}"]`);
    if (!element) return;
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  /** Go to Row: a 1-based row number, counted from the first data row. */
  export async function goToRow(row: number) {
    const index = Math.max(1, Math.floor(row)) - 1;
    await focusCell(offset + index, 0);
  }

  function caretAt(element: HTMLElement, edge: "start" | "end"): boolean {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return true;
    const range = selection.getRangeAt(0);
    if (!range.collapsed) return false;
    const probe = document.createRange();
    probe.selectNodeContents(element);
    if (edge === "start") probe.setEnd(range.startContainer, range.startOffset);
    else probe.setStart(range.endContainer, range.endOffset);
    return probe.toString().length === 0;
  }

  function input(event: Event, rowIndex: number, column: number) {
    onCellInput(rowIndex, column, (event.currentTarget as HTMLElement).textContent ?? "");
  }

  function focusIn(event: FocusEvent) {
    editStart = (event.currentTarget as HTMLElement).textContent ?? "";
  }

  function focusOut(event: FocusEvent, rowIndex: number, column: number) {
    const after = (event.currentTarget as HTMLElement).textContent ?? "";
    if (after !== editStart) onCellCommit(rowIndex, column, editStart, after);
  }

  function keydown(event: KeyboardEvent, rowIndex: number, column: number) {
    onCellKeydown?.(event, rowIndex, column);
    if (event.defaultPrevented) return;
    const element = event.currentTarget as HTMLElement;
    const lastRow = Math.max(offset, rowCount - 1);
    let target: [number, number] | null = null;
    if (event.key === "Enter" && !event.altKey) {
      event.preventDefault();
      target = [event.shiftKey ? Math.max(offset, rowIndex - 1) : Math.min(lastRow, rowIndex + 1), column];
    } else if (event.key === "Tab") {
      event.preventDefault();
      if (event.shiftKey) target = column > 0 ? [rowIndex, column - 1] : rowIndex > offset ? [rowIndex - 1, columnsTotal - 1] : null;
      else target = column < columnsTotal - 1 ? [rowIndex, column + 1] : rowIndex < lastRow ? [rowIndex + 1, 0] : null;
    } else if (event.key === "Escape") {
      event.preventDefault();
      element.textContent = editStart;
      onCellInput(rowIndex, column, editStart);
      element.blur();
      return;
    } else if (event.key === "ArrowDown" && !event.shiftKey) {
      event.preventDefault();
      target = [Math.min(lastRow, rowIndex + 1), column];
    } else if (event.key === "ArrowUp" && !event.shiftKey) {
      event.preventDefault();
      target = [Math.max(0, rowIndex - 1), column];
    } else if (event.key === "ArrowRight" && !event.shiftKey && caretAt(element, "end") && column < columnsTotal - 1) {
      event.preventDefault();
      target = [rowIndex, column + 1];
    } else if (event.key === "ArrowLeft" && !event.shiftKey && caretAt(element, "start") && column > 0) {
      event.preventDefault();
      target = [rowIndex, column - 1];
    }
    if (target) void focusCell(target[0], target[1]);
  }

  function contextMenu(event: MouseEvent, rowIndex: number, column: number) {
    if (!onCellContextMenu) return;
    event.preventDefault();
    event.stopPropagation();
    onCellContextMenu(event, rowIndex, column);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="vsheet"
  class:attached
  role="grid"
  aria-label={label}
  aria-rowcount={rowCount}
  aria-colcount={columnsTotal}
  tabindex="0"
  bind:this={scrollEl}
  onscroll={onScroll}
>
  <div class="vcanvas" style:width={`${totalWidth}px`} style:height={`${canvasHeight}px`}>
    <div class="vhead" role="row" aria-rowindex={1} style:width={`${totalWidth}px`}>
      <div class="vcorner" role="columnheader" aria-label="Row number"></div>
      {#if header}
        {#each shownColumns as column (column)}
          <div
            class="vheadcell"
            class:match={matches.has(`0:${column}`)}
            class:active-match={activeMatch === `0:${column}`}
            role="columnheader"
            contenteditable="true"
            tabindex="-1"
            spellcheck="false"
            data-r={0}
            data-c={column}
            style:left={`${ROWNO_W + column * COL_W}px`}
            oninput={(event) => input(event, 0, column)}
            onfocusin={focusIn}
            onfocusout={(event) => focusOut(event, 0, column)}
            oncontextmenu={(event) => contextMenu(event, 0, column)}
            onkeydown={(event) => keydown(event, 0, column)}
          >{cellValue(0, column, epoch, patch)}</div>
        {/each}
      {:else}
        {#each shownColumns as column (column)}
          <div
            class="vheadcell letter"
            role="columnheader"
            tabindex="-1"
            data-c={column}
            style:left={`${ROWNO_W + column * COL_W}px`}
            oncontextmenu={(event) => contextMenu(event, -1, column)}
          >{letter(column)}</div>
        {/each}
      {/if}
    </div>
    <div class="vclip" role="rowgroup" style:height={`${canvasHeight}px`} style:width={`${totalWidth}px`}>
      <div class="vwindow" style:top={`${windowTop}px`}>
        {#each shownRows as index (index)}
          {@const rowIndex = offset + index}
          <div
            class="vrow"
            role="row"
            aria-rowindex={rowIndex + 1}
            style:top={`${(index - firstData) * ROW_H}px`}
            style:width={`${totalWidth}px`}
          >
            <div class="vrowno" role="rowheader" style:width={`${ROWNO_W}px`}>{index + 1}</div>
            {#each shownColumns as column (column)}
              <div
                class="vcell"
                class:match={matches.has(`${rowIndex}:${column}`)}
                class:active-match={activeMatch === `${rowIndex}:${column}`}
                role="gridcell"
                contenteditable="true"
                tabindex="-1"
                spellcheck="false"
                data-r={rowIndex}
                data-c={column}
                aria-colindex={column + 1}
                style:left={`${ROWNO_W + column * COL_W}px`}
                oninput={(event) => input(event, rowIndex, column)}
                onfocusin={focusIn}
                onfocusout={(event) => focusOut(event, rowIndex, column)}
                oncontextmenu={(event) => contextMenu(event, rowIndex, column)}
                onkeydown={(event) => keydown(event, rowIndex, column)}
              >{cellValue(rowIndex, column, epoch, patch)}</div>
            {/each}
          </div>
        {/each}
      </div>
    </div>
  </div>
</div>

<style>
  .vsheet {
    flex: 1;
    min-height: 0;
    overflow: auto;
    position: relative;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-panel);
    background: var(--bg-surface);
    font-size: var(--text-sm);
  }
  .vsheet.attached { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
  .vcanvas { position: relative; }
  .vhead {
    position: sticky;
    top: 0;
    z-index: 4;
    height: 32px;
    background: var(--bg-subtle);
    border-bottom: 1px solid var(--border-subtle);
  }
  .vcorner {
    position: sticky;
    left: 0;
    z-index: 6;
    width: 52px;
    height: 32px;
    background: var(--bg-subtle);
    border-right: 1px solid var(--border-subtle);
  }
  .vheadcell {
    position: absolute;
    top: 0;
    width: 160px;
    height: 32px;
    box-sizing: border-box;
    padding: 0 8px;
    overflow: hidden;
    border-right: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    color: var(--text-primary);
    font-weight: 500;
    line-height: 32px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vheadcell.letter { color: var(--text-secondary); text-align: center; }
  .vclip {
    position: absolute;
    top: 0;
    left: 0;
    overflow: hidden;
    overflow: clip;
  }
  .vwindow { position: absolute; left: 0; width: 100%; }
  .vrow {
    position: absolute;
    left: 0;
    display: flex;
    height: 28px;
  }
  .vrowno {
    position: sticky;
    left: 0;
    z-index: 3;
    flex: none;
    height: 28px;
    box-sizing: border-box;
    padding: 0 8px;
    overflow: hidden;
    border-right: 1px solid var(--border-subtle);
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-subtle);
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    line-height: 28px;
    text-align: right;
    white-space: nowrap;
  }
  .vcell {
    position: absolute;
    top: 0;
    width: 160px;
    height: 28px;
    box-sizing: border-box;
    padding: 0 8px;
    overflow: hidden;
    border-right: 1px solid var(--border-subtle);
    border-bottom: 1px solid var(--border-subtle);
    line-height: 28px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vrow:hover .vcell { background: var(--bg-hover); }
  .match { background: var(--highlight-match) !important; }
  .active-match { background: var(--highlight-match-active) !important; }
  .vheadcell:focus-visible,
  .vcell:focus-visible,
  .vheadcell:focus,
  .vcell:focus {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  @media (prefers-reduced-motion: reduce) {
    .vcell, .vrowno, .vheadcell { transition: none; }
  }
</style>
