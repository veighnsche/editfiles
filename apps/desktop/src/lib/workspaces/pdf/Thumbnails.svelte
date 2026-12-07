<script lang="ts">
  import type { PDFDocumentProxy } from "pdfjs-dist";
  import { renderPdfThumbnail } from "../../pdf/pdfjs";

  /**
   * The Pages rail (docs/LARGE_FILES_PLAN.md 3.5): a placeholder row for every page so a
   * 5,000-page document can scroll to page 4,000, but only the visible thumbnails ±10 are
   * rendered. The rail keeps page selection, the current-page highlight and drag-to-reorder.
   */
  export let pdfDoc: PDFDocumentProxy | null = null;
  export let totalPages = 0;
  export let currentPage = 1;
  export let selection: Set<number> = new Set();
  export let dropBefore: number | null = null;
  export let onSelect: (event: MouseEvent, page: number) => void = () => {};
  export let onMenu: (event: MouseEvent, page: number) => void = () => {};
  export let onDragStart: (event: DragEvent, page: number) => void = () => {};
  export let onDragOver: (event: DragEvent, page: number) => void = () => {};
  export let onDrop: (event: DragEvent) => void = () => {};
  export let onDragEnd: () => void = () => {};
  export let onKeydown: (event: KeyboardEvent) => void = () => {};

  const THUMB_WIDTH = 120;
  /** Pages rendered around the visible ones, so a short scroll finds its thumbnails ready. */
  const PREFETCH = 10;
  const CACHE_LIMIT = 160;

  let container: HTMLDivElement | undefined;
  let observer: IntersectionObserver | undefined;
  let visibleRows = new Set<Element>();
  let thumbs: Record<number, string> = {};
  let order: number[] = [];
  let wanted = new Set<number>();
  let pending = new Set<number>();
  let failed = new Set<number>();
  let pumping = false;
  let doc: PDFDocumentProxy | null = null;

  $: rows = buildRows(totalPages);
  $: if (pdfDoc !== doc) {
    doc = pdfDoc;
    reset();
  }

  function buildRows(total: number): { from: number; to: number }[] {
    const next: { from: number; to: number }[] = [];
    for (let number = 1; number <= total; number += 2) {
      next.push({ from: number, to: Math.min(number + 1, total) });
    }
    return next;
  }

  function reset() {
    thumbs = {};
    order = [];
    wanted = new Set();
    pending = new Set();
    failed = new Set();
    recompute();
  }

  function rowsPages(from: number, to: number): number[] {
    const pages: number[] = [];
    for (let number = from; number <= to; number += 1) pages.push(number);
    return pages;
  }

  function ensureObserver(): IntersectionObserver {
    if (observer) return observer;
    observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            if (!visibleRows.has(entry.target)) {
              visibleRows.add(entry.target);
              changed = true;
            }
          } else if (visibleRows.delete(entry.target)) {
            changed = true;
          }
        }
        if (changed) recompute();
      },
      { rootMargin: "480px 0px" },
    );
    return observer;
  }

  /** One observer per row; the rows that are on screen decide which thumbnails to render. */
  function observeRow(node: HTMLElement) {
    const io = ensureObserver();
    io.observe(node);
    return {
      destroy() {
        io.unobserve(node);
        visibleRows.delete(node);
      },
    };
  }

  function recompute() {
    const next = new Set<number>();
    for (const row of visibleRows) {
      const from = Number((row as HTMLElement).dataset.from);
      const to = Number((row as HTMLElement).dataset.to);
      const low = Math.max(1, from - PREFETCH);
      const high = Math.min(totalPages, to + PREFETCH);
      for (let number = low; number <= high; number += 1) next.add(number);
    }
    wanted = next;
    void pump();
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    let stale = false;
    try {
      while (doc) {
        const source = doc;
        const number = [...wanted].find(
          (page) => !thumbs[page] && !pending.has(page) && !failed.has(page),
        );
        if (number === undefined) break;
        pending.add(number);
        try {
          const page = await source.getPage(number);
          const image = await renderPdfThumbnail(page, THUMB_WIDTH, 0.8);
          // A reload replaced the document while this one rendered.
          if (source !== doc) {
            stale = true;
            break;
          }
          remember(number, image);
        } catch {
          failed.add(number);
        } finally {
          pending.delete(number);
        }
        // Hand the main thread back between thumbnails.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      pumping = false;
    }
    // The document changed mid-render: start again against the new one.
    if (stale && doc) {
      setTimeout(() => {
        if (!pumping) void pump();
      }, 0);
    }
  }

  function remember(number: number, image: string) {
    thumbs = { ...thumbs, [number]: image };
    order = [...order.filter((page) => page !== number), number];
    while (order.length > CACHE_LIMIT) {
      // Never drop what is on screen; the oldest off-screen thumbnail goes first.
      const drop = order.find((page) => !wanted.has(page));
      if (drop === undefined) break;
      order = order.filter((page) => page !== drop);
      if (!(drop in thumbs)) continue;
      const next = { ...thumbs };
      delete next[drop];
      thumbs = next;
    }
  }

  export function focusCurrent() {
    const target = container?.querySelector<HTMLElement>("[aria-current='page']");
    (target ?? container)?.focus();
  }
</script>

<!-- svelte-ignore a11y_interactive_supports_focus -->
<div
  class="desk-pdf-thumbs"
  role="listbox"
  aria-multiselectable="true"
  aria-label="Pages"
  tabindex="-1"
  onkeydown={onKeydown}
  bind:this={container}
>
  {#each rows as row (row.from)}
    <div
      class="desk-thumb-row"
      data-from={row.from}
      data-to={row.to}
      use:observeRow
    >
      {#each rowsPages(row.from, row.to) as number (number)}
        <button
          type="button"
          class="desk-thumb"
          class:current={currentPage === number}
          class:selected={selection.has(number)}
          class:drop-before={dropBefore === number}
          class:drop-after={dropBefore === -1 && number === totalPages}
          role="option"
          aria-selected={selection.has(number)}
          draggable="true"
          title="Click to select, Shift- or ⌘-click to select more, drag to reorder"
          onclick={(event) => onSelect(event, number)}
          oncontextmenu={(event) => onMenu(event, number)}
          ondragstart={(event) => onDragStart(event, number)}
          ondragover={(event) => onDragOver(event, number)}
          ondrop={onDrop}
          ondragend={onDragEnd}
          aria-label={`Page ${number}`}
          aria-current={currentPage === number ? "page" : undefined}
        >
          {#if thumbs[number]}<img src={thumbs[number]} alt="" draggable="false" />{/if}
          <span class="desk-thumb-number">{number}</span>
        </button>
      {/each}
    </div>
  {/each}
</div>

<style>
  .desk-pdf-thumbs {
    display: block;
    margin-bottom: 8px;
  }
  .desk-thumb-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 8px;
  }
  .desk-thumb {
    position: relative;
    display: block;
    width: 100%;
    aspect-ratio: 0.75;
    margin: 0;
    padding: 4px;
    overflow: hidden;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-control);
    background: var(--paper);
    cursor: pointer;
    font-size: var(--text-2xs);
    color: var(--paper-muted);
  }
  .desk-thumb:hover { border-color: var(--text-secondary); }
  .desk-thumb.current { border-color: var(--action-primary); }
  .desk-thumb.selected { border-color: var(--action-primary); box-shadow: 0 0 0 1px var(--action-primary); }
  .desk-thumb.drop-before { box-shadow: -3px 0 0 var(--action-primary); }
  .desk-thumb.drop-after { box-shadow: 3px 0 0 var(--action-primary); }
  .desk-thumb.selected::before {
    content: "✓";
    position: absolute;
    top: 3px;
    left: 3px;
    z-index: 1;
    width: 15px;
    height: 15px;
    display: grid;
    place-items: center;
    border-radius: var(--radius-control);
    background: var(--action-primary);
    color: var(--text-on-action);
    font-size: var(--text-2xs);
    line-height: 1;
  }
  .desk-thumb img {
    position: absolute;
    inset: 4px;
    width: calc(100% - 8px);
    height: calc(100% - 8px);
    object-fit: contain;
    display: block;
  }
  .desk-thumb-number {
    position: absolute;
    right: 5px;
    bottom: 3px;
    padding: 0 3px;
    border-radius: var(--radius-inline);
    background: var(--paper);
    color: var(--paper-muted);
    font-size: var(--text-2xs);
  }
</style>
