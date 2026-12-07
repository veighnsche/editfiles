<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import type { PdfDoc, PdfHost, PdfPageOp, PdfSource } from "../contracts";
  import { ACTIONS, copyName } from "../../vocabulary.ts";
  import { cancelledMessage, tooLargeAtOpen } from "../../limits.ts";
  import { formatCount } from "../../format.ts";
  import { checkJob, isJobCancelled, type JobProgress } from "../jobs";
  import JobStatus from "../JobStatus.svelte";
  import Thumbnails from "./Thumbnails.svelte";
  import { compressPdf, extractPdfPages, mergePdfs, rotatePdfPages, splitPdf } from "../../pdf/pdfCore";
  import {
    createPdfTextLayer,
    extractPdfText,
    highlightPdfTextLayer,
    loadPdfJs,
    loadPdfSource,
    renderPdfPageCanvas,
    renderPdfPageDataUrl,
    renderPdfPageImage,
    searchPdfText,
    type PdfJs,
    type PdfTextHit,
  } from "../../pdf/pdfjs";

  export let doc: PdfDoc;
  export let host: PdfHost;
  export let showFooter = true;


  let pdfDoc: import("pdfjs-dist").PDFDocumentProxy | null = null;
  let pdfjsModule: PdfJs | null = null;
  let page = host.initialPage ?? 1;
  /**
   * Zoom (docs/VISUAL_AUDIT.md 2.15): fit the page width, fit the whole page, true size
   * (100% = 96 CSS px per inch), or a custom scale from Zoom In and Zoom Out.
   */
  type ZoomMode = "width" | "page" | "actual" | "custom";
  let zoomMode: ZoomMode = "width";
  /** The scale on screen against true size; set by each render. */
  let zoom = 1;
  const CSS_PER_PT = 96 / 72;
  const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
  /** Browsers refuse very large canvases (Safari: about 16.7 million pixels). */
  const MAX_CANVAS_PIXELS = 16_000_000;
  let loading = true;
  let working = false;
  let error = "";
  let canvasArea: HTMLElement | undefined;
  let pageEl: HTMLElement | undefined;
  let renderEl: HTMLDivElement | undefined;
  let textLayerEl: HTMLDivElement | undefined;
  let token = 0;
  /** The page's width on screen, for Export at the size the user sees. */
  let pageCssWidth = 0;
  let findOpen = false;
  let findQuery = "";
  let findInput: HTMLInputElement | undefined;
  let findHits: PdfTextHit[] = [];
  let findIndex = 0;
  let findBusy = false;
  let findProgress = "";
  let findNote = "";
  let findSeq = 0;
  let findController: AbortController | null = null;
  let findTimer: ReturnType<typeof setTimeout> | undefined;
  let activeTextLayer: { cancel: () => void } | null = null;

  // ---- Jobs (Copy All Text, Print): label, bar and Cancel, shared with the rest of the app ----
  let jobActive = false;
  let jobKind: "text" | "print" | "pages" | null = null;
  let jobController: AbortController | null = null;
  let jobCancellable = false;
  let jobLabel = "";
  let jobDone = 0;
  let jobTotal: number | undefined = undefined;
  /** Thumbnails wait until page 1 has painted, so a large document shows its page first. */
  let thumbsReady = false;

  // ---- Page edits: they change the open document, with Undo, until Save writes them ----
  /** The document as it stands now, edits included. Null when the host range-loads it. */
  let current: Uint8Array | null = null;
  type Version = { bytes: Uint8Array | null; label: string; id: number };
  let undoStack: Version[] = [];
  let redoStack: Version[] = [];
  let versionId = 0;
  let currentId = 0;
  let savedId = 0;
  /** The open document is a host version file: Save writes it with saveCurrent. */
  let versioned = false;
  /** What the busy line says while an operation runs, such as "Rotating…". */
  let busyLabel = "";
  /** Narrow windows: the Pages rail is a drawer, open or shut. */
  let pagesOpen = false;
  let railEl: HTMLElement | undefined;
  let thumbnails: { focusCurrent: () => void } | undefined;
  let pagesOpener: HTMLElement | null = null;
  /** Pages selected in the thumbnail rail (1-based). */
  let selection = new Set<number>();
  let anchorPage = 1;
  let dragPages: number[] = [];
  let dropBefore: number | null = null;
  let pageInput = "";

  $: edited = currentId !== savedId;
  $: totalPages = pdfDoc?.numPages ?? doc.pages ?? 1;
  $: pageInput = String(page);

  $: printLimit = host.limits?.printPages ?? host.limits?.maxPages;
  // The busy line lives in the footer; a host without this footer shows it in its own.
  $: host.onStatus?.(busyLabel || (jobActive ? jobLabel : ""));

  function formatBytes(value: number | string): string {
    if (typeof value === "string") return value;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }

  function fileStem(): string {
    return doc.name.replace(/\.pdf$/i, "") || "document";
  }

  /** An edit loads the document into JS on the web; the view limit is larger than that. */
  function tooLarge(): boolean {
    const limit = host.limits?.maxEditBytes ?? host.limits?.maxBytes;
    if (!limit || typeof doc.size !== "number" || doc.size <= limit) return false;
    host.notify(tooLargeAtOpen({ kind: "pdf", size: doc.size as number, host: "web", cap: limit }));
    return true;
  }

  function markView() {
    host.onView?.(page, zoom);
  }

  async function load() {
    loading = true;
    error = "";
    try {
      const pdfjs = await loadPdfJs();
      pdfjsModule = pdfjs;
      const kept = (await host.loadWorking?.().catch(() => null)) ?? null;
      if (kept) {
        // Edits kept from an earlier visit: they win over the range-loaded source.
        current = kept;
        currentId = ++versionId;
        await openDocumentBytes(kept);
      } else if (host.openSource) {
        // Range loading: a URL through the asset protocol, or a stored Blob sliced on demand.
        const source = await host.openSource();
        await openDocumentSource(source);
      } else {
        const bytes = await host.readBytes();
        current = bytes;
        await openDocumentBytes(bytes);
      }
      loading = false;
      await renderPage(page);
      thumbsReady = true;
      emitHistory();
    } catch (err) {
      loading = false;
      error = err instanceof Error ? err.message : "This PDF could not be rendered.";
    }
  }

  async function openDocumentBytes(bytes: Uint8Array) {
    if (!pdfjsModule) pdfjsModule = await loadPdfJs();
    // pdf.js may take over the buffer it is given, so it gets its own copy.
    const loaded = await pdfjsModule.getDocument({ data: bytes.slice() }).promise;
    adoptDocument(loaded);
  }

  async function openDocumentSource(source: { url: string } | { blob: Blob }) {
    if (!pdfjsModule) pdfjsModule = await loadPdfJs();
    const loaded = await loadPdfSource(pdfjsModule, source).promise;
    adoptDocument(loaded);
  }

  function adoptDocument(loaded: import("pdfjs-dist").PDFDocumentProxy) {
    thumbsReady = false;
    const previous = pdfDoc;
    pdfDoc = loaded;
    void previous?.cleanup().catch(() => {});
    page = Math.min(Math.max(1, page), loaded.numPages);
    selection = new Set([...selection].filter((number) => number <= loaded.numPages));
    host.onPages?.(loaded.numPages);
  }

  /** Show `bytes` as the open document after an edit, Undo or Redo. */
  async function showDocument(bytes: Uint8Array, nextPage = page) {
    current = bytes;
    versioned = false;
    page = nextPage;
    await openDocumentBytes(bytes);
    await renderPage(page);
    thumbsReady = true;
  }

  /** Reload after a host page edit, from openSource when the host has it (no bytes sent). */
  async function reloadDocument(nextPage?: (pages: number) => number) {
    const source = host.openSource ? await host.openSource() : null;
    if (source) {
      // The host's version is the document now; any bytes held here are stale.
      current = null;
      await openDocumentSource(source);
    } else {
      const bytes = await host.readBytes();
      current = bytes;
      await openDocumentBytes(bytes);
    }
    const pages = pdfDoc?.numPages ?? doc.pages ?? 1;
    if (nextPage) page = Math.min(Math.max(1, nextPage(pages)), pages);
    await renderPage(page);
    thumbsReady = true;
  }

  function emitHistory() {
    host.onHistory?.({
      edited,
      undo: undoStack.at(-1)?.label ?? null,
      redo: redoStack.at(-1)?.label ?? null,
    });
  }

  function keepWorking() {
    void host.saveWorking?.(currentId !== savedId && current ? current.slice() : null).catch(() => {});
  }

  async function documentBytes(): Promise<Uint8Array> {
    return current ? current.slice() : await host.readBytes();
  }

  /** Run one page edit: `make` turns the current bytes into the edited document. */
  async function applyEdit(label: string, busy: string, make: (bytes: Uint8Array) => Promise<Uint8Array>, nextPage?: (pages: number) => number): Promise<boolean> {
    if (working || tooLarge()) return false;
    working = true;
    busyLabel = busy;
    try {
      const before = await documentBytes();
      const output = await make(before.slice());
      undoStack = [...undoStack, { bytes: before, label, id: currentId }];
      redoStack = [];
      currentId = ++versionId;
      await showDocument(output, page);
      if (nextPage && pdfDoc) setPage(nextPage(pdfDoc.numPages));
      keepWorking();
      emitHistory();
      return true;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The pages could not be changed.");
      return false;
    } finally {
      working = false;
      busyLabel = "";
    }
  }

  /**
   * Run page edits inside the host (native version files, docs/LARGE_FILES_PLAN.md 3.2) and
   * reload through openSource, so no document bytes cross the boundary.
   */
  async function applyHostOps(label: string, busy: string, ops: PdfPageOp[], nextPage?: (pages: number) => number): Promise<boolean> {
    if (!host.applyOp || working || tooLarge()) return false;
    const controller = startJob("pages", busy);
    working = true;
    busyLabel = busy;
    let applied = 0;
    try {
      // Every host op is one version file, so it is one Undo step.
      for (const op of ops) {
        await host.applyOp(op, { signal: controller.signal, onProgress: updateJob });
        applied += 1;
        undoStack = [...undoStack, { bytes: null, label, id: currentId }];
        redoStack = [];
        currentId = ++versionId;
      }
      versioned = true;
      await reloadDocument(nextPage);
      keepWorking();
      emitHistory();
      return true;
    } catch (err) {
      if (isJobCancelled(err)) {
        host.notify(cancelledMessage("No version was written."));
        return false;
      }
      if (applied) {
        // Some versions are already written: show them rather than a stale page.
        versioned = true;
        try {
          await reloadDocument(nextPage);
        } catch {
          // The message below says what still went wrong.
        }
        emitHistory();
      }
      host.notify(err instanceof Error ? err.message : "The pages could not be changed.");
      return false;
    } finally {
      working = false;
      busyLabel = "";
      finishJob();
    }
  }

  async function stepHistory(from: "undo" | "redo") {
    if (working) return;
    const stack = from === "undo" ? undoStack : redoStack;
    const entry = stack.at(-1);
    if (!entry) return;
    if (host.applyOp) {
      const controller = startJob("pages", from === "undo" ? "Undoing…" : "Redoing…");
      working = true;
      busyLabel = from === "undo" ? "Undoing…" : "Redoing…";
      try {
        await host.applyOp({ kind: from }, { signal: controller.signal, onProgress: updateJob });
        const here: Version = { bytes: null, label: entry.label, id: currentId };
        if (from === "undo") {
          undoStack = undoStack.slice(0, -1);
          redoStack = [...redoStack, here];
        } else {
          redoStack = redoStack.slice(0, -1);
          undoStack = [...undoStack, here];
        }
        currentId = entry.id;
        versioned = true;
        await reloadDocument();
        keepWorking();
        emitHistory();
      } catch (err) {
        if (isJobCancelled(err)) host.notify(cancelledMessage("No version was written."));
        else host.notify(err instanceof Error ? err.message : "That step could not be undone.");
      } finally {
        working = false;
        busyLabel = "";
        finishJob();
      }
      return;
    }
    if (!current || !entry.bytes) return;
    working = true;
    busyLabel = from === "undo" ? "Undoing…" : "Redoing…";
    try {
      const here: Version = { bytes: current, label: entry.label, id: currentId };
      if (from === "undo") {
        undoStack = undoStack.slice(0, -1);
        redoStack = [...redoStack, here];
      } else {
        redoStack = redoStack.slice(0, -1);
        undoStack = [...undoStack, here];
      }
      currentId = entry.id;
      await showDocument(entry.bytes);
      keepWorking();
      emitHistory();
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "That step could not be undone.");
    } finally {
      working = false;
      busyLabel = "";
    }
  }

  /** The pages a page command acts on: the rail selection, or the page on screen. */
  function selectedPages(): number[] {
    return selection.size ? [...selection].sort((a, b) => a - b) : [page];
  }

  function pageList(pages: number[]): string {
    if (pages.length === 1) return `page ${pages[0]}`;
    return `${pages.length} pages`;
  }

  function rotatePages(pages: number[], degrees: number) {
    if (host.applyOp) {
      void applyHostOps("Rotate", "Rotating…", [{ kind: "rotate", pages, degrees }]);
      return;
    }
    void applyEdit("Rotate", "Rotating…", (bytes) => rotatePdfPages(bytes, pages, degrees));
  }

  function deletePages(pages: number[]) {
    const total = pdfDoc?.numPages ?? 0;
    if (!total) return;
    if (pages.length >= total) {
      host.notify("A PDF needs at least one page, so the last one stays.");
      return;
    }
    const remove = new Set(pages);
    const keep = Array.from({ length: total }, (_, index) => index + 1).filter((number) => !remove.has(number));
    const first = Math.min(...pages);
    selection = new Set();
    if (host.applyOp) {
      // The contract's `pages` are the pages the edit applies to: the ones to delete.
      void applyHostOps("Delete Pages", "Deleting…", [{ kind: "delete", pages }], (count) => Math.min(first, count));
      return;
    }
    void applyEdit("Delete Pages", "Deleting…", (bytes) => extractPdfPages(bytes, keep), (count) => Math.min(first, count));
  }

  /** Move `pages` so they sit before page `before` (or at the end when null). */
  function movePages(pages: number[], before: number | null) {
    const total = pdfDoc?.numPages ?? 0;
    if (!total || !pages.length) return;
    const moving = new Set(pages);
    const rest = Array.from({ length: total }, (_, index) => index + 1).filter((number) => !moving.has(number));
    let at = before === null ? rest.length : rest.findIndex((number) => number >= before);
    if (at < 0) at = rest.length;
    const order = [...rest.slice(0, at), ...pages, ...rest.slice(at)];
    if (order.every((number, index) => number === index + 1)) return;
    const landing = at + 1;
    selection = new Set(pages.map((_, index) => landing + index));
    if (host.applyOp) {
      // Walk the target order and move each page into place; earlier moves settle the rest.
      const list = Array.from({ length: total }, (_, index) => index + 1);
      const moves: PdfPageOp[] = [];
      for (let index = 0; index < total; index += 1) {
        const number = order[index];
        const from = list.indexOf(number);
        if (from === index) continue;
        moves.push({ kind: "move", from: from + 1, to: index + 1 });
        list.splice(from, 1);
        list.splice(index, 0, number);
      }
      void applyHostOps("Move Pages", "Moving pages…", moves, () => landing);
      return;
    }
    void applyEdit("Move Pages", "Moving pages…", (bytes) => extractPdfPages(bytes, order), () => landing);
  }

  async function insertPages() {
    if (working) return;
    const sources = await host.pickSources();
    if (!sources.length) return;
    const total = pdfDoc?.numPages ?? 0;
    const after = Math.max(...selectedPages());
    const added = sources.length;
    if (host.applyOp) {
      // Insert last source first at the same spot, so the sources keep their order.
      const ops: PdfPageOp[] = sources
        .slice()
        .reverse()
        .map((source) => ({ kind: "insert", source, to: after + 1 }));
      const inserted = await applyHostOps("Insert Pages", "Inserting pages…", ops, () => after + 1);
      if (inserted) host.notify(`Inserted ${added === 1 ? sources[0].name : `${added} PDFs`} after page ${after}. Save keeps the change.`);
      return;
    }
    const inserted = await applyEdit("Insert Pages", "Inserting pages…", async (bytes) => {
      const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
      const parts: Uint8Array[] = [];
      if (after >= 1) parts.push(await extractPdfPages(bytes.slice(), range(1, after)));
      parts.push(...sources.map((source) => source.bytes));
      if (after < total) parts.push(await extractPdfPages(bytes.slice(), range(after + 1, total)));
      return mergePdfs(parts);
    }, () => after + 1);
    if (inserted) host.notify(`Inserted ${added === 1 ? sources[0].name : `${added} PDFs`} after page ${after}. Save keeps the change.`);
  }

  // ---- Thumbnail rail: select, delete, drag to reorder, page menu ----

  function onThumbClick(event: MouseEvent, number: number) {
    if (event.shiftKey) {
      const [lo, hi] = anchorPage < number ? [anchorPage, number] : [number, anchorPage];
      selection = new Set(Array.from({ length: hi - lo + 1 }, (_, index) => lo + index));
    } else if (event.metaKey || event.ctrlKey) {
      const next = new Set(selection);
      if (next.has(number)) next.delete(number);
      else next.add(number);
      selection = next;
      anchorPage = number;
    } else {
      selection = new Set([number]);
      anchorPage = number;
    }
    setPage(number);
  }

  function onRailKeydown(event: KeyboardEvent) {
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea")) return;
    if ((event.key === "Delete" || event.key === "Backspace") && selection.size) {
      event.preventDefault();
      deletePages(selectedPages());
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selection = new Set(Array.from({ length: totalPages }, (_, index) => index + 1));
    }
  }

  function onThumbDragStart(event: DragEvent, number: number) {
    dragPages = selection.has(number) ? selectedPages() : [number];
    event.dataTransfer?.setData("text/plain", dragPages.join(","));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  }

  function onThumbDragOver(event: DragEvent, number: number) {
    if (!dragPages.length) return;
    event.preventDefault();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const after = event.clientX > rect.left + rect.width / 2;
    dropBefore = after ? (number < totalPages ? number + 1 : null) : number;
    if (dropBefore === null) dropBefore = -1;
  }

  function onThumbDrop(event: DragEvent) {
    event.preventDefault();
    const target = dropBefore === -1 ? null : dropBefore;
    const pages = dragPages;
    dragPages = [];
    dropBefore = null;
    movePages(pages, target);
  }

  function onThumbDragEnd() {
    dragPages = [];
    dropBefore = null;
  }

  function thumbMenu(event: MouseEvent, number: number) {
    if (!host.showMenu) return;
    event.preventDefault();
    event.stopPropagation();
    if (!selection.has(number)) {
      selection = new Set([number]);
      anchorPage = number;
    }
    const pages = selectedPages();
    host.showMenu(event.clientX, event.clientY, [
      { label: "Rotate Left", icon: "arrow-counter-clockwise", disabled: working, action: () => rotatePages(pages, 270) },
      { label: "Rotate Right", icon: "rotate", disabled: working, action: () => rotatePages(pages, 90) },
      { separator: true },
      { label: "Extract Pages…", disabled: working, action: () => void extractPages(pages) },
      { label: "Insert Pages from File…", icon: "file-plus", disabled: working, action: () => void insertPages() },
      { separator: true },
      { label: pages.length === 1 ? "Delete Page" : `Delete ${pages.length} Pages`, icon: "trash", danger: true, disabled: working || pages.length >= totalPages, action: () => deletePages(pages) },
    ]);
  }

  function commitPageInput() {
    const number = Number.parseInt(pageInput, 10);
    if (Number.isFinite(number)) setPage(number);
    else pageInput = String(page);
  }

  async function renderPage(number: number) {
    if (!pdfDoc || !canvasArea) return;
    const seq = ++token;
    try {
      const pdfPage = await pdfDoc.getPage(number);
      if (seq !== token) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const trueWidth = base.width * CSS_PER_PT;
      const style = getComputedStyle(canvasArea);
      const findBar = findOpen ? canvasArea.querySelector<HTMLElement>(".desk-pdf-find") : null;
      // The page has a 1px border on each side.
      const availableWidth = Math.max(80, canvasArea.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2);
      const availableHeight = Math.max(80, canvasArea.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - (findBar ? findBar.offsetHeight + 10 : 0) - 2);
      let display =
        zoomMode === "width" ? availableWidth
        : zoomMode === "page" ? Math.min(availableWidth, availableHeight * (base.width / base.height))
        : trueWidth * (zoomMode === "actual" ? 1 : zoom);
      display = Math.max(80, Math.round(display));
      const displayHeight = display * (base.height / base.width);
      const dprCap = Math.max(0.5, Math.min(2, Math.sqrt(MAX_CANVAS_PIXELS / (display * displayHeight))));
      const rendered = await renderPdfPageCanvas(pdfPage, display, dprCap);
      if (seq !== token) return;
      page = number;
      zoom = display / trueWidth;
      pageCssWidth = display;
      if (renderEl && textLayerEl) {
        renderEl.style.width = `${display}px`;
        renderEl.style.height = `${Math.round(display * (rendered.base.height / rendered.base.width))}px`;
        const tiles = renderEl.querySelector<HTMLElement>(".desk-pdf-tiles");
        if (tiles) {
          tiles.replaceChildren(...rendered.canvases);
          tiles.classList.toggle("vertical", rendered.layout === "vertical");
          tiles.classList.toggle("horizontal", rendered.layout === "horizontal");
        }
        activeTextLayer?.cancel();
        activeTextLayer = null;
        try {
          if (!pdfjsModule) throw new Error("PDF engine unavailable");
          const cssViewport = pdfPage.getViewport({ scale: rendered.cssScale });
          await createPdfTextLayer(pdfjsModule, pdfPage, textLayerEl, cssViewport, {
            onLayer: (layer) => {
              activeTextLayer = layer;
              if (seq !== token) layer.cancel();
            },
          });
        } catch {
          // Text selection is an enhancement; the page itself is still readable.
        }
        if (seq !== token) return;
        highlightCurrentPage();
      }
      markView();
    } catch (err) {
      if (seq === token) error = err instanceof Error ? err.message : "This page could not be rendered.";
    }
  }

  function setPage(number: number) {
    page = Math.min(Math.max(1, number), pdfDoc?.numPages ?? 1);
    void renderPage(page);
  }

  function setZoomMode(mode: ZoomMode, scale?: number) {
    zoomMode = mode;
    if (mode === "actual") zoom = 1;
    else if (mode === "custom" && scale !== undefined) zoom = Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1], Math.max(ZOOM_STEPS[0], scale));
    void renderPage(page);
  }

  /** Zoom In / Zoom Out: the next step up or down from the scale on screen. */
  function stepZoom(direction: 1 | -1) {
    const next = direction > 0
      ? ZOOM_STEPS.find((step) => step > zoom + 0.005) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
      : [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.005) ?? ZOOM_STEPS[0];
    setZoomMode("custom", next);
  }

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

  // ---- Jobs: one at a time, with an honest Cancel (docs/LARGE_FILES_PLAN.md 3.7, 4.2) ----

  function startJob(kind: "text" | "print" | "pages", label: string, cancellable = true): AbortController {
    const controller = new AbortController();
    jobController = controller;
    jobKind = kind;
    jobActive = true;
    jobCancellable = cancellable;
    jobLabel = label;
    jobDone = 0;
    jobTotal = undefined;
    return controller;
  }

  function updateJob(progress: JobProgress) {
    jobDone = progress.done;
    jobTotal = progress.total;
    jobLabel = progress.label;
  }

  function finishJob() {
    jobActive = false;
    jobKind = null;
    jobController = null;
    jobCancellable = false;
    jobLabel = "";
    jobDone = 0;
    jobTotal = undefined;
  }

  function cancelJob() {
    jobController?.abort();
  }

  /** Ask where the file goes before the expensive work (PDF-M2); cancelling is silent. */
  async function pickDestination(suggestedName: string): Promise<boolean> {
    if (!host.chooseDestination) return true;
    const destination = await host.chooseDestination(suggestedName);
    return destination !== null;
  }

  async function exportPage(format: "png" | "jpeg" = "png") {
    if (!pdfDoc) {
      host.notify("The page is still being prepared.");
      return;
    }
    const ext = format === "png" ? "png" : "jpg";
    const name = `${fileStem()} page ${page}.${ext}`;
    if (!(await pickDestination(name))) return;
    try {
      const pdfPage = await pdfDoc.getPage(page);
      const canvas = await renderPdfPageImage(pdfPage, pageCssWidth || 1100, 2);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, format === "png" ? "image/png" : "image/jpeg", 0.92),
      );
      if (!blob) {
        host.notify("This page could not be exported.");
        return;
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (format === "png" && host.savePageImage) {
        const saved = await host.savePageImage(name, bytes);
        if (saved === false) return;
        host.notify(`Saved page ${page} as an image.`);
      } else if (format === "jpeg") {
        const saved = await host.saveFile(name, bytes);
        if (!saved) return;
        host.notify(`Saved ${saved}.`);
      } else {
        downloadBytes(bytes, name, "image/png");
        host.notify(`Saved page ${page} as an image.`);
      }
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "This page could not be exported.");
    }
  }

  async function copyPageImage() {
    if (!pdfDoc) {
      host.notify("The page is still being prepared.");
      return;
    }
    try {
      const pdfPage = await pdfDoc.getPage(page);
      const canvas = await renderPdfPageImage(pdfPage, pageCssWidth || 1100, 2);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("no image");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      host.notify("Page image copied.");
    } catch {
      host.notify("The page image could not be copied. Use Export… instead.");
    }
  }

  async function copyAllText() {
    if (!pdfDoc || jobActive) return;
    const controller = startJob("text", "Reading text…");
    try {
      const text = await extractPdfText(pdfDoc, { signal: controller.signal, onProgress: updateJob });
      if (!text.trim()) {
        host.notify("This PDF has no selectable text.");
        return;
      }
      await navigator.clipboard.writeText(text);
      host.notify("Copied the text of this PDF.");
    } catch (err) {
      if (isJobCancelled(err)) host.notify(cancelledMessage());
      else host.notify("The text could not be copied.");
    } finally {
      finishJob();
    }
  }

  async function saveTextCopy() {
    if (!pdfDoc || jobActive) return;
    const suggested = `${fileStem()}.txt`;
    if (!(await pickDestination(suggested))) return;
    const controller = startJob("text", "Reading text…");
    try {
      const text = await extractPdfText(pdfDoc, { signal: controller.signal, onProgress: updateJob });
      // The walk is done; the save panel should not still offer Cancel.
      finishJob();
      if (!text.trim()) {
        host.notify("This PDF has no selectable text.");
        return;
      }
      const name = await host.saveFile(suggested, new TextEncoder().encode(text));
      if (!name) return;
      host.notify(`Saved ${name}. The original is unchanged.`);
    } catch (err) {
      if (isJobCancelled(err)) host.notify(cancelledMessage());
      else host.notify(err instanceof Error ? err.message : "The text copy could not be saved.");
    } finally {
      finishJob();
    }
  }

  async function savePdfCopy(output: Uint8Array, suffix: string): Promise<string> {
    return host.saveFile(`${fileStem()} ${suffix}.pdf`, output);
  }

  /** Extract Pages…: the selected pages as a new PDF. The open document is unchanged. */
  async function extractPages(pages = selectedPages()) {
    if (working || tooLarge()) return;
    const label = pages.length === 1 ? `page ${pages[0]}` : `pages ${pages[0]}-${pages[pages.length - 1]}`;
    const suffix = pages.length > 1 && pages.some((value, index) => index && value !== pages[index - 1] + 1) ? `${pages.length} pages` : label;
    // Ask where it goes before extracting a large document (PDF-M2).
    if (!(await pickDestination(`${fileStem()} ${suffix}.pdf`))) return;
    working = true;
    busyLabel = "Extracting pages…";
    try {
      const output = await extractPdfPages(await documentBytes(), pages);
      const name = await savePdfCopy(output, suffix);
      if (!name) return;
      host.notify(`Saved ${name} with ${pageList(pages)}.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "These pages could not be extracted.");
    } finally {
      working = false;
      busyLabel = "";
    }
  }

  async function splitEveryPage() {
    if (working || tooLarge()) return;
    const total = pdfDoc?.numPages ?? doc.pages ?? 0;
    if (host.limits?.maxPages && total > host.limits.maxPages) {
      host.notify("This PDF is larger than the browser split limit.");
      return;
    }
    // Ask where the pages go before splitting (PDF-M2). A name with no dot means a folder.
    const folderName = `${fileStem().replace(/\./g, " ").trim()} pages`;
    if (!(await pickDestination(folderName))) return;
    working = true;
    busyLabel = "Splitting into pages…";
    try {
      const pages = await splitPdf(await documentBytes());
      if (host.limits?.maxPages && pages.length > host.limits.maxPages) {
        host.notify("This PDF is larger than the browser split limit.");
        return;
      }
      const files: PdfSource[] = pages.map((pageBytes, index) => ({
        name: `${fileStem()} page ${index + 1}.pdf`,
        bytes: pageBytes,
      }));
      const summary = await host.saveFiles(files);
      if (!summary) return;
      host.notify(`Saved ${pages.length} single-page PDFs${summary ? `, starting with ${summary}` : ""}.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "This PDF could not be split.");
    } finally {
      working = false;
      busyLabel = "";
    }
  }

  function printImages(images: string[], title: string): Promise<void> {
    const safeTitle = title.replace(/</g, "&lt;");
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${safeTitle}</title>
      <style>@page{margin:0}html,body{margin:0;padding:0}img{display:block;width:100%;break-after:page}img:last-child{break-after:auto}</style>
      </head><body>${images.map((src) => `<img src="${src}" alt="">`).join("")}</body></html>`;
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;left:-10000px;top:0;width:816px;height:1056px;border:0;";
    document.body.appendChild(frame);
    let removed = false;
    const cleanup = () => {
      if (removed) return;
      removed = true;
      frame.remove();
    };
    return new Promise<void>((resolve, reject) => {
      frame.onload = () => resolve();
      frame.onerror = () => reject(new Error("The print view could not be prepared."));
      frame.srcdoc = html;
    }).then(() => {
      frame.contentWindow?.addEventListener("afterprint", cleanup, { once: true });
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      window.setTimeout(cleanup, 60_000);
    });
  }

  async function printPdf() {
    if (!pdfDoc || working || jobActive) return;
    const total = pdfDoc.numPages;
    // Native prints the real file with the system panel: vector output, no page cap.
    if (host.printFile) {
      // The system panel prints the real file; there is nothing here to stop mid-way.
      startJob("print", "Preparing to print…", false);
      try {
        await host.printFile(doc.name, { onProgress: updateJob });
      } catch (err) {
        host.notify(err instanceof Error ? err.message : "The print view could not be prepared.");
      } finally {
        finishJob();
      }
      return;
    }
    if (printLimit && total > printLimit) {
      host.notify(`Printing is limited to ${printLimit} pages per copy.`);
      return;
    }
    const controller = startJob("print", `Preparing ${total} page${total === 1 ? "" : "s"}…`);
    host.notify(`Preparing ${total} page${total === 1 ? "" : "s"} for printing…`);
    try {
      const images: string[] = [];
      for (let number = 1; number <= total; number += 1) {
        checkJob(controller.signal);
        const pdfPage = await pdfDoc.getPage(number);
        images.push(await renderPdfPageDataUrl(pdfPage, 1100, "image/png", undefined, 1));
        if (number % 5 === 0 || number === total) {
          updateJob({
            done: number,
            total,
            label: `Preparing page ${formatCount(number)} of ${formatCount(total)}`,
          });
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
      checkJob(controller.signal);
      if (host.print) await host.print(images, doc.name);
      else await printImages(images, doc.name);
    } catch (err) {
      if (isJobCancelled(err)) host.notify(cancelledMessage("Nothing was printed."));
      else host.notify(err instanceof Error ? err.message : "The print view could not be prepared.");
    } finally {
      finishJob();
    }
  }

  async function compress() {
    if (working || tooLarge()) return;
    // Ask where the compressed copy goes before compressing (PDF-M2).
    if (!(await pickDestination(`${fileStem()} compressed.pdf`))) return;
    working = true;
    busyLabel = "Compressing…";
    try {
      const bytes = await documentBytes();
      const before = bytes.byteLength;
      const output = await compressPdf(bytes);
      const name = await savePdfCopy(output, "compressed");
      if (!name) return;
      host.notify(`Saved ${name} · ${Math.round(before / 1024)} KB → ${Math.round(output.byteLength / 1024)} KB.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "This PDF could not be compressed.");
    } finally {
      working = false;
      busyLabel = "";
    }
  }

  function pageMenu(event: MouseEvent) {
    if (!host.showMenu) return;
    event.preventDefault();
    event.stopPropagation();
    const selected = window.getSelection()?.toString() ?? "";
    host.showMenu(event.clientX, event.clientY, [
      { label: "Copy", icon: "copy", shortcut: "⌘C", disabled: !selected, action: () => void navigator.clipboard.writeText(selected).then(() => host.notify("Copied.")).catch(() => host.notify("The clipboard is not available.")) },
      { label: "Select All Text", disabled: !textLayerEl, action: () => { const range = document.createRange(); if (!textLayerEl) return; range.selectNodeContents(textLayerEl); const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range); } },
      { label: "Copy All Text", disabled: !pdfDoc || jobActive, action: () => void copyAllText() },
      { separator: true },
      { label: "Rotate Page Left", icon: "arrow-counter-clockwise", disabled: working, action: () => rotatePages([page], 270) },
      { label: "Rotate Page Right", icon: "rotate", disabled: working, action: () => rotatePages([page], 90) },
      { label: ACTIONS.print, icon: "print", shortcut: "⌘P", action: () => void printPdf() },
      { separator: true },
      { label: "Fit Page", icon: "fit", action: () => setZoomMode("page") },
      { label: "Zoom In", icon: "zoom", action: () => stepZoom(1) },
      { label: "Zoom Out", icon: "magnifying-glass-minus", action: () => stepZoom(-1) },
    ]);
  }

  function highlightCurrentPage() {
    if (!textLayerEl) return;
    if (!findQuery.trim()) {
      highlightPdfTextLayer(textLayerEl, "", -1);
      return;
    }
    const active = findHits[findIndex];
    const pageHits = active ? findHits.filter((hit) => hit.page === page) : [];
    const occurrence = active ? pageHits.indexOf(active) : -1;
    highlightPdfTextLayer(textLayerEl, findQuery, occurrence);
  }

  async function openFind() {
    if (!pdfDoc) return;
    findOpen = true;
    await tick();
    findInput?.focus();
    findInput?.select();
  }

  function closeFind() {
    findSeq += 1;
    clearTimeout(findTimer);
    findController?.abort();
    findController = null;
    findOpen = false;
    findBusy = false;
    findProgress = "";
    findNote = "";
    findQuery = "";
    findHits = [];
    findIndex = 0;
    highlightPdfTextLayer(textLayerEl, "", -1);
  }

  /** Esc while a search runs: stop it and keep the bar, so the query can be changed. */
  function cancelFind() {
    findSeq += 1;
    clearTimeout(findTimer);
    findController?.abort();
    findController = null;
    findBusy = false;
    findProgress = "";
    findNote = "Search cancelled";
    findHits = [];
    findIndex = 0;
    highlightPdfTextLayer(textLayerEl, "", -1);
  }

  function queueFind() {
    findSeq += 1;
    findController?.abort();
    findController = null;
    findBusy = Boolean(findQuery.trim());
    findNote = "";
    clearTimeout(findTimer);
    findTimer = setTimeout(() => void runFind(), 220);
  }

  async function runFind() {
    const sequence = ++findSeq;
    const query = findQuery.trim();
    findController?.abort();
    findController = null;
    if (!pdfDoc || !query) {
      findHits = [];
      findIndex = 0;
      findBusy = false;
      findProgress = "";
      findNote = "";
      highlightPdfTextLayer(textLayerEl, "", -1);
      return;
    }
    // Find every occurrence as a job: page progress in the bar, Esc stops it.
    const controller = new AbortController();
    findController = controller;
    findBusy = true;
    findProgress = "";
    findNote = "";
    let hits: PdfTextHit[] = [];
    try {
      hits = await searchPdfText(pdfDoc, query, {
        shouldContinue: () => sequence === findSeq,
        signal: controller.signal,
        onProgress: (progress) => {
          if (sequence === findSeq) findProgress = progress.label;
        },
      });
    } catch (err) {
      if (sequence !== findSeq) return;
      findBusy = false;
      findProgress = "";
      findHits = [];
      if (isJobCancelled(err)) findNote = "Search cancelled";
      else host.notify("This PDF could not be searched.");
      return;
    }
    if (sequence !== findSeq) return;
    findController = null;
    findHits = hits;
    findBusy = false;
    findProgress = "";
    findIndex = 0;
    if (hits.length) await goToHit(0);
    else highlightPdfTextLayer(textLayerEl, query, -1);
  }

  async function goToHit(index: number) {
    if (!findHits.length) return;
    const next = (index + findHits.length) % findHits.length;
    const hit = findHits[next];
    findIndex = next;
    if (page !== hit.page) {
      page = hit.page;
      await renderPage(hit.page);
    } else {
      highlightCurrentPage();
    }
  }

  function stepFind(delta: number) {
    if (!findHits.length || findBusy) return;
    void goToHit(findIndex + delta);
  }

  function onFindKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (findBusy) cancelFind();
      else closeFind();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (findHits.length) stepFind(event.shiftKey ? -1 : 1);
      else void runFind();
    }
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      // Esc cancels a running job; with nothing running it keeps its old meaning.
      if (findBusy) {
        event.preventDefault();
        cancelFind();
        return;
      }
      if (jobActive) {
        event.preventDefault();
        if (jobCancellable) cancelJob();
        return;
      }
      if (findOpen) {
        event.preventDefault();
        closeFind();
        return;
      }
      if (pagesOpen && railEl?.contains(document.activeElement)) {
        event.preventDefault();
        closePages();
        return;
      }
    }
    if (!host.isActive || !host.isActive()) return;
    const mod = event.metaKey || event.ctrlKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    const typing = event.target instanceof HTMLElement && !!event.target.closest("input, textarea, [contenteditable='true']");
    if (key === "z" && !typing) {
      event.preventDefault();
      void stepHistory(event.shiftKey ? "redo" : "undo");
    } else if (key === "f") {
      event.preventDefault();
      void openFind();
    } else if (key === "p") {
      event.preventDefault();
      void printPdf();
    }
  }

  /** Save a Copy…: the document as it stands, edits included, as a new file. */
  async function download() {
    try {
      const suggested = copyName(doc.name, "pdf");
      if (!(await pickDestination(suggested))) return;
      if (!edited || !current) {
        await host.saveCopy();
        return;
      }
      const name = await host.saveFile(suggested, current.slice());
      if (name) host.notify(`Saved ${name}. This window keeps editing ${doc.name}.`);
    } catch {
      host.notify("The copy could not be saved.");
    }
  }

  export async function find() {
    await openFind();
  }
  export function zoomIn() {
    stepZoom(1);
  }
  export function zoomOut() {
    stepZoom(-1);
  }
  /** Zoom to Fit: the whole page in the window. */
  export function fit() {
    setZoomMode("page");
  }
  export function fitWidth() {
    setZoomMode("width");
  }
  /** Actual Size: the page at its printed size. */
  export function actualSize() {
    setZoomMode("actual");
  }
  /** View > Pages: open the Pages drawer (narrow windows) and move to the thumbnails. */
  export async function showPages(opener?: HTMLElement | null) {
    pagesOpener = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    pagesOpen = true;
    await tick();
    if (thumbnails) thumbnails.focusCurrent();
    else railEl?.focus();
  }

  function closePages() {
    if (!pagesOpen) return;
    pagesOpen = false;
    const back = pagesOpener?.isConnected ? pagesOpener : canvasArea;
    pagesOpener = null;
    back?.focus();
  }
  export async function print() {
    await printPdf();
  }
  export function nextPage() {
    if (page < (pdfDoc?.numPages ?? page)) setPage(page + 1);
  }
  export function prevPage() {
    if (page > 1) setPage(page - 1);
  }
  export async function saveCopy() {
    await download();
  }
  /** Find Next / Find Previous (⌘G, ⇧⌘G): opens Find when there is no search yet. */
  export async function findStep(delta: 1 | -1) {
    if (!findOpen || !findQuery.trim()) {
      await openFind();
      return;
    }
    if (findHits.length) stepFind(delta);
    else await runFind();
  }
  export function goToPage(number: number) {
    setPage(number);
  }
  export function pageInfo(): { page: number; pages: number } {
    return { page, pages: pdfDoc?.numPages ?? doc.pages ?? 1 };
  }
  /** Save: write the page edits into the file (native) or into this browser (web). */
  export async function save(): Promise<boolean> {
    if (!edited) {
      host.notify(`${doc.name} has no unsaved changes.`);
      return true;
    }
    if (!host.save && !host.saveCurrent) {
      await download();
      return false;
    }
    const saving = currentId;
    try {
      let saved = false;
      // Host page edits are version files: save the current one without sending bytes.
      if (versioned && host.saveCurrent) {
        saved = await host.saveCurrent();
      } else if (current && host.save) {
        saved = await host.save(current.slice());
      } else if (host.saveCurrent) {
        saved = await host.saveCurrent();
      } else if (host.save) {
        saved = await host.save(await documentBytes());
      }
      if (!saved) return false;
      savedId = saving;
      keepWorking();
      emitHistory();
      return true;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The PDF could not be saved.");
      return false;
    }
  }
  /** Revert to Original: back to the file as it was opened. Undo brings the edits back. */
  export async function revert() {
    if (working) return;
    if (!edited && !undoStack.length) {
      host.notify(`${doc.name} has no edits to revert.`);
      return;
    }
    working = true;
    busyLabel = "Reverting…";
    try {
      const before = current;
      await host.revert?.();
      if (host.applyOp) {
        // Host versions: reload the original without sending bytes, and drop the history
        // the host just cleared.
        await reloadDocument();
        undoStack = [];
        redoStack = [];
      } else {
        // Bytes are the document here, so Undo can bring the edits back.
        const original = await host.readBytes();
        await showDocument(original);
        undoStack = [...undoStack, { bytes: before, label: "Revert", id: currentId }];
        redoStack = [];
      }
      currentId = ++versionId;
      savedId = currentId;
      versioned = false;
      keepWorking();
      emitHistory();
      host.notify(`Reverted ${doc.name} to the version you opened.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The original could not be restored.");
    } finally {
      working = false;
      busyLabel = "";
    }
  }
  export function undo() {
    void stepHistory("undo");
  }
  export function redo() {
    void stepHistory("redo");
  }
  /** The next Undo and Redo steps, for the desk's Edit menu. */
  export function historyLabels(): { undo: string | null; redo: string | null } {
    return { undo: undoStack.at(-1)?.label ?? null, redo: redoStack.at(-1)?.label ?? null };
  }
  /** The document with its edits, for Download on the web. */
  export function currentBytes(): Uint8Array | null {
    return current ? current.slice() : null;
  }
  export function isEdited(): boolean {
    return edited;
  }
  /** Export…: another format, chosen from a short menu at (x, y). */
  export function exportMenu(x: number, y: number) {
    if (!host.showMenu) {
      void exportPage();
      return;
    }
    host.showMenu(x, y, [
      { label: "PDF…", action: () => void download() },
      { label: `Page ${page} as PNG…`, disabled: !pdfDoc, action: () => void exportPage("png") },
      { label: `Page ${page} as JPEG…`, disabled: !pdfDoc, action: () => void exportPage("jpeg") },
      { label: "All Text as TXT…", disabled: !pdfDoc || jobActive, action: () => void saveTextCopy() },
      { separator: true },
      { label: "Copy Page Image", disabled: !pdfDoc, action: () => void copyPageImage() },
      { label: "Copy All Text", disabled: !pdfDoc || jobActive, action: () => void copyAllText() },
    ]);
  }
  /** Runs a Tools menu command; TOOL_IDS.pdf in capabilities.ts lists them. */
  export function runTool(id: string) {
    if (id === "rotate-left") rotatePages(selectedPages(), 270);
    else if (id === "rotate-right") rotatePages(selectedPages(), 90);
    else if (id === "delete-pages") deletePages(selectedPages());
    else if (id === "insert-pages") void insertPages();
    else if (id === "extract-page") void extractPages();
    else if (id === "split") void splitEveryPage();
    else if (id === "compress") void compress();
  }

  let observer: ResizeObserver | undefined;

  onMount(() => {
    void load();
    if (canvasArea) {
      observer = new ResizeObserver(() => {
        if (pdfDoc && !loading) void renderPage(page);
      });
      observer.observe(canvasArea);
    }
  });

  onDestroy(() => {
    // The window no longer shows this document, so it has nothing unsaved.
    host.onHistory?.({ edited: false, undo: null, redo: null });
    host.onStatus?.("");
    observer?.disconnect();
    findController?.abort();
    jobController?.abort();
    clearTimeout(findTimer);
    activeTextLayer?.cancel();
    void pdfDoc?.cleanup().catch(() => {});
  });
</script>

<svelte:window on:keydown={onWindowKeydown} />

<div class="desk-pdf">
  {#if pagesOpen}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="ws-scrim ws-scrim-narrow" role="presentation" onclick={closePages}></div>
  {/if}
  <aside class="desk-pdf-rail side-rail ws-rail" class:open={pagesOpen} data-narrow="drawer" aria-label="Pages" bind:this={railEl}>
    <div class="pdf-drawer-head ws-narrow-only">
      <span class="side-rail-heading">Pages</span>
      <button type="button" class="btn-tool icon-only pdf-drawer-close" aria-label="Close" title="Close" onclick={closePages}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-close"></use></svg>
      </button>
    </div>
    {#if loading}
      <p class="desk-rail-note">Reading…</p>
    {:else if pdfDoc}
      <Thumbnails
        bind:this={thumbnails}
        pdfDoc={thumbsReady ? pdfDoc : null}
        totalPages={pdfDoc.numPages}
        currentPage={page}
        {selection}
        {dropBefore}
        onSelect={onThumbClick}
        onMenu={thumbMenu}
        onDragStart={onThumbDragStart}
        onDragOver={onThumbDragOver}
        onDrop={onThumbDrop}
        onDragEnd={onThumbDragEnd}
        onKeydown={onRailKeydown}
      />
    {/if}

    <p class="side-rail-heading">Selected pages</p>
    <button type="button" class="side-rail-row" onclick={() => rotatePages(selectedPages(), 270)} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-arrow-counter-clockwise"></use></svg>Rotate Left
    </button>
    <button type="button" class="side-rail-row" onclick={() => rotatePages(selectedPages(), 90)} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-rotate"></use></svg>Rotate Right
    </button>
    <button type="button" class="side-rail-row" onclick={() => deletePages(selectedPages())} disabled={working || totalPages < 2}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-trash"></use></svg>Delete Pages
    </button>
    <button type="button" class="side-rail-row" onclick={insertPages} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-file-plus"></use></svg>Insert Pages from File…
    </button>
    <p class="side-rail-heading">New file</p>
    <button type="button" class="side-rail-row" onclick={() => void extractPages()} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg>Extract Pages…
    </button>
    <button type="button" class="side-rail-row" onclick={splitEveryPage} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-split"></use></svg>Split into Pages…
    </button>
    <button type="button" class="side-rail-row" onclick={compress} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-compress"></use></svg>Compress…
    </button>
  </aside>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <section class="desk-pdf-stage" bind:this={canvasArea} aria-label="PDF page view" tabindex="0">
    {#if findOpen}
      <div class="desk-pdf-find">
        <svg class="ico" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-search"></use></svg>
        <input
          bind:this={findInput}
          bind:value={findQuery}
          type="search"
          placeholder="Find in this PDF"
          aria-label="Find in this PDF"
          spellcheck="false"
          oninput={queueFind}
          onkeydown={onFindKeydown}
        />
        <span class="desk-pdf-find-count" aria-live="polite">
          {findBusy ? findProgress || "Searching…" : findNote || (findHits.length ? `${findIndex + 1} of ${findHits.length}` : findQuery.trim() ? "No matches" : "")}
        </span>
        <button type="button" aria-label="Previous match" disabled={!findHits.length} onclick={() => stepFind(-1)}><svg aria-hidden="true" class="ico up" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg></button>
        <button type="button" aria-label="Next match" disabled={!findHits.length} onclick={() => stepFind(1)}><svg aria-hidden="true" class="ico down" viewBox="0 0 256 256"><use href="#i-chevron"></use></svg></button>
        <button type="button" class="close" aria-label="Close find" onclick={closeFind}><svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-close"></use></svg></button>
      </div>
    {/if}
    {#if error && !pdfDoc && !loading}
      <p class="desk-pdf-error" role="alert">{error}</p>
    {/if}
    <div class="desk-pdf-page-wrap">
      <div class="desk-pdf-page" class:loading bind:this={pageEl} role="region" aria-label={`Page ${page}`} oncontextmenu={pageMenu}>
        {#if loading}
          <div class="desk-pdf-skeleton">
            <span></span><span></span><span></span><span></span>
            <p>Reading the page from this browser…</p>
          </div>
        {/if}
        <div class="desk-pdf-render" bind:this={renderEl}>
          <div class="desk-pdf-tiles"></div>
          <div class="desk-pdf-textLayer" bind:this={textLayerEl}></div>
        </div>
      </div>
    </div>
  </section>

  {#if !showFooter && jobActive}
    <div class="desk-pdf-job">
      <JobStatus label={jobLabel} done={jobDone} total={jobTotal} active onCancel={jobCancellable ? cancelJob : undefined} />
    </div>
  {/if}
</div>

{#if showFooter}
<footer class="statusbar desk-pdf-footer">
  <button type="button" class="btn-tool icon-only ws-narrow-only" aria-label="Pages" title="Pages" aria-expanded={pagesOpen} onclick={(event) => void showPages(event.currentTarget)}>
    <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-list"></use></svg>
  </button>
  <span class="statusbar-cell desk-page-field">
    <span class="ws-foot-opt">Page</span>
    <input
      type="text"
      inputmode="numeric"
      aria-label="Page number"
      bind:value={pageInput}
      onchange={commitPageInput}
      onkeydown={(event) => { if (event.key === "Enter") commitPageInput(); }}
    />
    of {totalPages}
  </span>
  {#if selection.size > 1}<span class="statusbar-cell">{selection.size} selected</span>{/if}
  <span class="statusbar-cell ws-foot-opt">{formatBytes(current?.byteLength ?? doc.size)}</span>
  <span class="statusbar-end">
    {#if error && pdfDoc}
      <span class="statusbar-cell danger" role="alert">{error}</span>
    {/if}
    {#if jobActive}
      <JobStatus label={jobLabel} done={jobDone} total={jobTotal} active onCancel={jobCancellable ? cancelJob : undefined} />
    {:else}
      <span class="statusbar-cell" aria-live="polite">{busyLabel}</span>
    {/if}
    <span class="statusbar-cell desk-pdf-zoom">
      <button type="button" class="btn-tool icon-only ws-foot-opt" onclick={() => stepZoom(-1)} aria-label="Zoom Out" title="Zoom Out"><svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-magnifying-glass-minus"></use></svg></button>
      <span class="desk-pdf-zoom-value">{Math.round(zoom * 100)}%</span>
      <button type="button" class="btn-tool icon-only ws-foot-opt" onclick={() => stepZoom(1)} aria-label="Zoom In" title="Zoom In"><svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-zoom"></use></svg></button>
    </span>
    <span class="seg-group" role="group" aria-label="Zoom">
      <button type="button" aria-pressed={zoomMode === "width"} onclick={() => setZoomMode("width")}>Fit width</button>
      <button type="button" aria-pressed={zoomMode === "page"} onclick={() => setZoomMode("page")}>Fit page</button>
      <button type="button" aria-pressed={zoomMode === "actual"} onclick={() => setZoomMode("actual")} title="Actual size">100%</button>
    </span>
  </span>
</footer>
{/if}

<style>

  .desk-pdf {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    background: var(--bg-canvas);
  }
  .pdf-drawer-head { width: 100%; align-items: center; justify-content: space-between; margin: 0 0 8px; }
  .pdf-drawer-head .side-rail-heading { margin: 0; }
  /* Borderless, like the × on the Transform and Inspect panels. */
  .pdf-drawer-close { border-color: transparent; background: transparent; }
  .pdf-drawer-close:hover { background: var(--bg-hover); }
  .desk-rail-note { margin: 0 8px 8px; color: var(--text-secondary); font-size: var(--text-xs); }
  .desk-pdf-footer { padding-right: 24px; }
  .desk-page-field { gap: 4px; overflow: visible; }
  .desk-page-field input {
    width: 38px;
    height: 22px;
    padding: 0 4px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    text-align: center;
  }
  .desk-pdf-zoom { gap: 2px; overflow: visible; }
  .desk-pdf-zoom-value { min-width: 38px; text-align: center; }
  /* Same height as the footer's zoom buttons (app.css .statusbar .btn-tool): 2px of border plus this. */
  .desk-pdf-footer .seg-group > button { height: calc(var(--footer-height) - 10px); }
  .desk-pdf-stage {
    flex: 1;
    min-width: 0;
    overflow: auto;
    scrollbar-gutter: stable;
    padding: 16px 20px 24px;
  }
  .desk-pdf-stage:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .desk-pdf-error { margin: 0 0 12px; color: var(--status-danger); font-size: var(--text-xs); }
  .desk-pdf-page-wrap {
    display: flex;
    justify-content: safe center;
    align-items: flex-start;
  }
  .desk-pdf-page {
    flex: none;
    max-width: none;
    background: var(--paper);
    border: 1px solid var(--border-strong);
    line-height: 0;
  }
  .desk-pdf-page :global(canvas) { display: block; width: 100%; height: auto; }
  .desk-pdf-skeleton {
    min-height: 500px;
    padding: 36px 40px;
    line-height: 1.5;
  }
  .desk-pdf-skeleton span {
    display: block;
    height: 5px;
    margin-bottom: 8px;
    background: var(--paper-line);
  }
  .desk-pdf-skeleton span:nth-child(1) { width: 46%; height: 10px; margin-bottom: 20px; background: var(--border-strong); }
  .desk-pdf-skeleton span:nth-child(2) { width: 70%; }
  .desk-pdf-skeleton span:nth-child(3) { width: 52%; }
  .desk-pdf-skeleton span:nth-child(4) { width: 64%; margin-bottom: 22px; }
  .desk-pdf-skeleton p { margin: 22px 0 0; font-size: var(--text-xs); color: var(--paper-muted); }
  .desk-pdf-page { position: relative; }
  .desk-pdf-page.loading { min-height: 400px; max-width: 100%; }
  .desk-pdf-render {
    position: relative;
    max-width: none;
  }
  /* A page past 32,767 px on a side is drawn as tiles (pdf/pdfjs.ts): down a tall page,
     across a wide one. Each canvas keeps its own share of the width. */
  .desk-pdf-tiles { display: block; line-height: 0; }
  .desk-pdf-tiles:global(.horizontal) { display: flex; align-items: flex-start; }
  .desk-pdf-tiles :global(canvas) { display: block; height: auto; }
  .desk-pdf-job {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 12px;
    z-index: 3;
    display: flex;
    justify-content: center;
    pointer-events: none;
  }
  .desk-pdf-job :global(.job-status) { pointer-events: auto; }
  .desk-pdf-textLayer {
    position: absolute;
    inset: 0;
    overflow: clip;
    line-height: 1;
    text-align: initial;
    letter-spacing: normal;
    word-spacing: normal;
    -webkit-text-size-adjust: none;
    text-size-adjust: none;
    forced-color-adjust: none;
    transform-origin: 0 0;
    z-index: 1;
    --min-font-size: 1;
    --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
    --min-font-size-inv: calc(1 / var(--min-font-size));
  }
  .desk-pdf-textLayer :global(span),
  .desk-pdf-textLayer :global(br) {
    position: absolute;
    color: transparent;
    white-space: pre;
    cursor: text;
    transform-origin: 0% 0%;
    -webkit-user-select: text;
    user-select: text;
  }
  .desk-pdf-textLayer :global(> :not(.markedContent)),
  .desk-pdf-textLayer :global(.markedContent span:not(.markedContent)) {
    z-index: 1;
    --font-height: 0;
    font-size: calc(var(--text-scale-factor) * var(--font-height));
    --scale-x: 1;
    --rotate: 0deg;
    transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
  }
  .desk-pdf-textLayer :global(.markedContent) {
    display: contents;
  }
  .desk-pdf-textLayer :global(::selection) {
    background: color-mix(in srgb, var(--action-primary) 40%, transparent);
    color: transparent;
  }
  .desk-pdf-find {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin: 0 0 10px;
    padding: 5px 6px 5px 9px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-secondary);
  }
  .desk-pdf-find .ico { width: 15px; height: 15px; }
  .desk-pdf-find input {
    flex: 1 1 100px;
    min-width: 60px;
    height: 26px;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-xs);
    outline: none;
  }
  .desk-pdf-find input:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
  .desk-pdf-find-count { font-size: var(--text-2xs); white-space: nowrap; }
  .desk-pdf-find button {
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--text-xs);
    cursor: pointer;
  }
  .desk-pdf-find button:hover:not(:disabled) { background: var(--bg-subtle); color: var(--text-primary); }
  .desk-pdf-find button:disabled { opacity: 0.4; pointer-events: none; }
  .desk-pdf-find button { display: inline-grid; place-items: center; }
  .desk-pdf-find button .ico { width: 14px; height: 14px; }
  .desk-pdf-find .ico.up { transform: rotate(-90deg); }
  .desk-pdf-find .ico.down { transform: rotate(90deg); }
  :global(.pdf-find-hit) {
    background: var(--highlight-match);
    border-radius: var(--radius-inline);
  }
  :global(.pdf-find-active) {
    background: var(--highlight-match-active);
    outline: 1px solid var(--find-highlight);
  }

  /* 2.3 narrow: the rail is a Pages drawer (workspaces/layout.css), the page uses the width */
  @container workspace (max-width: 600px) {
    .desk-pdf-stage { padding: 12px; }
    .desk-pdf-footer { gap: 12px; padding: 0 12px; }
  }
</style>
