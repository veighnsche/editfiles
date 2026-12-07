<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import type { PdfDoc, PdfHost, PdfSource } from "../contracts";
  import { ACTIONS } from "../../vocabulary.ts";
  import { compressPdf, extractPdfPages, mergePdfs, rotatePdfPages, splitPdf } from "../../pdf/pdfCore";
  import {
    createPdfTextLayer,
    highlightPdfTextLayer,
    loadPdfJs,
    renderPdfPageCanvas,
    renderPdfPageDataUrl,
    renderPdfThumbnail,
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
  let zoom = host.initialZoom ?? 1;
  let loading = true;
  let working = false;
  let error = "";
  let thumbs: Record<number, string> = {};
  let canvasArea: HTMLElement | undefined;
  let pageEl: HTMLElement | undefined;
  let renderEl: HTMLDivElement | undefined;
  let textLayerEl: HTMLDivElement | undefined;
  let token = 0;
  let findOpen = false;
  let findQuery = "";
  let findInput: HTMLInputElement | undefined;
  let findHits: PdfTextHit[] = [];
  let findIndex = 0;
  let findBusy = false;
  let findSeq = 0;
  let findTimer: ReturnType<typeof setTimeout> | undefined;
  let activeTextLayer: { cancel: () => void } | null = null;

  $: printLimit = host.limits?.printPages ?? host.limits?.maxPages;

  function formatBytes(value: number | string): string {
    if (typeof value === "string") return value;
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }

  function fileStem(): string {
    return doc.name.replace(/\.pdf$/i, "") || "document";
  }

  function tooLarge(): boolean {
    const limit = host.limits?.maxBytes;
    if (!limit || typeof doc.size !== "number" || doc.size <= limit) return false;
    host.notify(`This PDF is larger than the ${Math.round(limit / (1024 * 1024))} MB browser limit.`);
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
      const bytes = await host.readBytes();
      const loaded = await pdfjs.getDocument({ data: bytes }).promise;
      pdfDoc = loaded;
      page = Math.min(Math.max(1, page), loaded.numPages);
      host.onPages?.(loaded.numPages);
      loading = false;
      await renderPage(page);
      void renderThumbs();
    } catch (err) {
      loading = false;
      error = err instanceof Error ? err.message : "This PDF could not be rendered.";
    }
  }

  async function renderPage(number: number) {
    if (!pdfDoc || !canvasArea) return;
    const seq = ++token;
    try {
      const pdfPage = await pdfDoc.getPage(number);
      if (seq !== token) return;
      const available = Math.max(280, canvasArea.clientWidth - 40);
      const fitWidth = Math.max(280, Math.min(720, available));
      const display = Math.max(280, Math.round(fitWidth * zoom));
      const rendered = await renderPdfPageCanvas(pdfPage, display);
      if (seq !== token) return;
      page = number;
      if (renderEl && textLayerEl) {
        renderEl.style.width = `${display}px`;
        renderEl.style.height = `${Math.round(display * (rendered.base.height / rendered.base.width))}px`;
        renderEl.querySelector("canvas")?.remove();
        renderEl.insertBefore(rendered.canvas, textLayerEl);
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

  async function renderThumbs() {
    if (!pdfDoc) return;
    const total = Math.min(pdfDoc.numPages, 24);
    for (let number = 1; number <= total; number += 1) {
      try {
        const pdfPage = await pdfDoc.getPage(number);
        thumbs = { ...thumbs, [number]: await renderPdfThumbnail(pdfPage, 120, 0.8) };
      } catch {
        return;
      }
    }
  }

  function setPage(number: number) {
    page = Math.min(Math.max(1, number), pdfDoc?.numPages ?? 1);
    void renderPage(page);
  }

  function setZoom(next: number) {
    zoom = Math.min(2, Math.max(0.5, next));
    void renderPage(page);
  }

  function pageCanvas(): HTMLCanvasElement | null {
    return pageEl?.querySelector("canvas") ?? null;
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

  async function exportPage() {
    const canvas = pageCanvas();
    if (!canvas) {
      host.notify("The page is still being prepared.");
      return;
    }
    canvas.toBlob(async (blob) => {
      if (!blob) {
        host.notify("This page could not be exported.");
        return;
      }
      const name = `${fileStem()}-page-${page}.png`;
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (host.savePageImage) {
          const saved = await host.savePageImage(name, bytes);
          if (saved === false) return;
        } else {
          downloadBytes(bytes, name, "image/png");
        }
        host.notify(`Saved page ${page} as an image.`);
      } catch (err) {
        host.notify(err instanceof Error ? err.message : "This page could not be exported.");
      }
    }, "image/png");
  }

  async function copyPageImage() {
    const canvas = pageCanvas();
    if (!canvas) {
      host.notify("The page is still being prepared.");
      return;
    }
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("no image");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      host.notify("Page image copied.");
    } catch {
      host.notify("The page image could not be copied. Use Export page instead.");
    }
  }

  async function allText(): Promise<string> {
    if (!pdfDoc) return "";
    const pages: string[] = [];
    for (let number = 1; number <= pdfDoc.numPages; number += 1) {
      const pdfPage = await pdfDoc.getPage(number);
      const content = await pdfPage.getTextContent();
      pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
    }
    return pages.join("\n\n");
  }

  async function copyAllText() {
    try {
      const text = await allText();
      if (!text.trim()) {
        host.notify("This PDF has no selectable text.");
        return;
      }
      await navigator.clipboard.writeText(text);
      host.notify("Copied the text of this PDF.");
    } catch {
      host.notify("The text could not be copied.");
    }
  }

  async function saveTextCopy() {
    try {
      const text = await allText();
      if (!text.trim()) {
        host.notify("This PDF has no selectable text.");
        return;
      }
      const name = await host.saveFile(`${fileStem()}-text.txt`, new TextEncoder().encode(text));
      if (!name) return;
      host.notify(`Saved ${name}. The original is unchanged.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The text copy could not be saved.");
    }
  }

  async function savePdfCopy(output: Uint8Array, suffix: string): Promise<string> {
    return host.saveFile(`${fileStem()}-${suffix}.pdf`, output);
  }

  async function extractPage() {
    if (working || tooLarge()) return;
    working = true;
    host.notify(`Extracting page ${page}…`);
    try {
      const bytes = await host.readBytes();
      const output = await extractPdfPages(bytes, [page]);
      const name = await savePdfCopy(output, `page-${page}`);
      if (!name) return;
      host.notify(`Saved ${name}. The original is unchanged.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "This page could not be extracted.");
    } finally {
      working = false;
    }
  }

  async function splitEveryPage() {
    if (working || tooLarge()) return;
    const total = pdfDoc?.numPages ?? doc.pages ?? 0;
    if (host.limits?.maxPages && total > host.limits.maxPages) {
      host.notify("This PDF is larger than the browser split limit.");
      return;
    }
    working = true;
    host.notify("Splitting a copy…");
    try {
      const bytes = await host.readBytes();
      const pages = await splitPdf(bytes);
      if (host.limits?.maxPages && pages.length > host.limits.maxPages) {
        host.notify("This PDF is larger than the browser split limit.");
        return;
      }
      const files: PdfSource[] = pages.map((pageBytes, index) => ({
        name: `${fileStem()}-page-${index + 1}.pdf`,
        bytes: pageBytes,
      }));
      const summary = await host.saveFiles(files);
      if (!summary) return;
      host.notify(`Saved ${pages.length} page copies${summary ? `, starting with ${summary}` : ""}. The original is unchanged.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "This PDF could not be split.");
    } finally {
      working = false;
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
    if (!pdfDoc || working) return;
    if (printLimit && pdfDoc.numPages > printLimit) {
      host.notify(`Printing is limited to ${printLimit} pages per copy.`);
      return;
    }
    working = true;
    host.notify(`Preparing ${pdfDoc.numPages} page${pdfDoc.numPages === 1 ? "" : "s"} for printing…`);
    try {
      const images: string[] = [];
      for (let number = 1; number <= pdfDoc.numPages; number += 1) {
        const pdfPage = await pdfDoc.getPage(number);
        images.push(await renderPdfPageDataUrl(pdfPage, 1100, "image/png", undefined, 1));
      }
      if (host.print) await host.print(images, doc.name);
      else await printImages(images, doc.name);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "The print view could not be prepared.");
    } finally {
      working = false;
    }
  }

  async function compress() {
    if (working || tooLarge()) return;
    working = true;
    host.notify("Compressing a copy…");
    try {
      const bytes = await host.readBytes();
      const before = bytes.byteLength;
      const output = await compressPdf(bytes);
      const name = await savePdfCopy(output, "compressed");
      if (!name) return;
      host.notify(`Saved ${name} · ${Math.round(before / 1024)} KB → ${Math.round(output.byteLength / 1024)} KB.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "This PDF could not be compressed.");
    } finally {
      working = false;
    }
  }

  async function combine() {
    if (working) return;
    const sources = await host.pickSources();
    if (!sources.length) return;
    if (sources.length < 2) {
      host.notify("Choose at least two PDFs to combine.");
      return;
    }
    const total = sources.reduce((sum, source) => sum + source.bytes.byteLength, 0);
    const limit = host.limits?.maxBytes;
    if (limit && total > limit) {
      host.notify("These PDFs are larger than the browser combine limit.");
      return;
    }
    working = true;
    host.notify("Combining PDFs…");
    try {
      const output = await mergePdfs(sources.map((source) => source.bytes));
      const name = await savePdfCopy(output, "combined");
      if (!name) return;
      host.notify(`Saved ${name} from ${sources.length} files. The originals are unchanged.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "These PDFs could not be combined.");
    } finally {
      working = false;
    }
  }

  async function rotate(pages: number[], degrees: number) {
    if (working || tooLarge()) return;
    working = true;
    host.notify(pages.length ? "Rotating this page…" : "Rotating all pages…");
    try {
      const bytes = await host.readBytes();
      const output = await rotatePdfPages(bytes, pages, degrees);
      const name = await savePdfCopy(output, "rotated");
      if (!name) return;
      host.notify(`Saved ${name}. The original is unchanged.`);
    } catch (err) {
      host.notify(err instanceof Error ? err.message : "This PDF could not be rotated.");
    } finally {
      working = false;
    }
  }

  function rotateMenu(event: MouseEvent) {
    if (!host.showMenu) return;
    event.preventDefault();
    event.stopPropagation();
    host.showMenu(event.clientX, event.clientY, [
      { label: "Rotate this page 90°", icon: "rotate", disabled: working, action: () => void rotate([page], 90) },
      { label: "Rotate all pages 90°", icon: "rotate", disabled: working, action: () => void rotate([], 90) },
      { label: "Rotate all pages 180°", icon: "rotate", disabled: working, action: () => void rotate([], 180) },
    ]);
  }

  function pageMenu(event: MouseEvent) {
    if (!host.showMenu) return;
    event.preventDefault();
    event.stopPropagation();
    const selected = window.getSelection()?.toString() ?? "";
    host.showMenu(event.clientX, event.clientY, [
      { label: "Copy selected text", icon: "file", disabled: !selected, action: () => void navigator.clipboard.writeText(selected).then(() => host.notify("Copied.")).catch(() => host.notify("The clipboard is not available.")) },
      { label: "Select all text", icon: "check", disabled: !textLayerEl, action: () => { const range = document.createRange(); if (!textLayerEl) return; range.selectNodeContents(textLayerEl); const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range); } },
      { label: "Copy all text", icon: "file", disabled: !pdfDoc, action: () => void copyAllText() },
      { label: "Export as text…", icon: "save", disabled: !pdfDoc, action: () => void saveTextCopy() },
      { separator: true },
      { label: "Copy page image", icon: "image", action: () => void copyPageImage() },
      { label: "Export page as image…", icon: "export", action: () => void exportPage() },
      { label: ACTIONS.saveCopy, icon: "save", action: () => void download() },
      { label: "Print…", icon: "print", action: () => void printPdf() },
      { separator: true },
      { label: "Fit page", icon: "fit", action: () => setZoom(1) },
      { label: "Zoom in", icon: "zoom", action: () => setZoom(zoom + 0.25) },
      { label: "Zoom out", icon: "zoom", action: () => setZoom(zoom - 0.25) },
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
    findOpen = false;
    findBusy = false;
    findQuery = "";
    findHits = [];
    findIndex = 0;
    highlightPdfTextLayer(textLayerEl, "", -1);
  }

  function queueFind() {
    findSeq += 1;
    findBusy = Boolean(findQuery.trim());
    clearTimeout(findTimer);
    findTimer = setTimeout(() => void runFind(), 220);
  }

  async function runFind() {
    const sequence = ++findSeq;
    const query = findQuery.trim();
    if (!pdfDoc || !query) {
      findHits = [];
      findIndex = 0;
      findBusy = false;
      highlightPdfTextLayer(textLayerEl, "", -1);
      return;
    }
    findBusy = true;
    let hits: PdfTextHit[] = [];
    try {
      hits = await searchPdfText(pdfDoc, query, { shouldContinue: () => sequence === findSeq });
    } catch {
      if (sequence === findSeq) {
        findBusy = false;
        findHits = [];
        host.notify("This PDF could not be searched.");
      }
      return;
    }
    if (sequence !== findSeq) return;
    findHits = hits;
    findBusy = false;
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
      closeFind();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (findHits.length) stepFind(event.shiftKey ? -1 : 1);
      else void runFind();
    }
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && findOpen) {
      event.preventDefault();
      closeFind();
      return;
    }
    if (!host.isActive || !host.isActive()) return;
    const mod = event.metaKey || event.ctrlKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === "f") {
      event.preventDefault();
      void openFind();
    } else if (key === "p") {
      event.preventDefault();
      void printPdf();
    }
  }

  async function download() {
    try {
      await host.saveCopy();
    } catch {
      host.notify("The copy could not be saved.");
    }
  }

  export async function find() {
    await openFind();
  }
  export function zoomIn() {
    setZoom(zoom + 0.25);
  }
  export function zoomOut() {
    setZoom(zoom - 0.25);
  }
  export function fit() {
    setZoom(1);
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
  /** Export… : another format, chosen from a short menu at (x, y). */
  export function exportMenu(x: number, y: number) {
    if (!host.showMenu) {
      void exportPage();
      return;
    }
    host.showMenu(x, y, [
      { label: `Page ${page} as image (PNG)…`, icon: "image", disabled: !pdfDoc, action: () => void exportPage() },
      { label: "All text (TXT)…", icon: "file", disabled: !pdfDoc, action: () => void saveTextCopy() },
      { label: ACTIONS.saveCopy, icon: "save", action: () => void download() },
    ]);
  }
  /** Runs a Tools menu command; TOOL_IDS.pdf in capabilities.ts lists them. */
  export function runTool(id: string) {
    if (id === "rotate-left") void rotate([page], 270);
    else if (id === "rotate-right") void rotate([page], 90);
    else if (id === "extract-page") void extractPage();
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
    observer?.disconnect();
    activeTextLayer?.cancel();
    void pdfDoc?.cleanup().catch(() => {});
  });
</script>

<svelte:window on:keydown={onWindowKeydown} />

<div class="desk-pdf">
  <aside class="desk-pdf-rail">
    <p class="desk-rail-title">Pages</p>
    {#if loading}
      <p class="desk-rail-note">Reading…</p>
    {:else if pdfDoc}
      <div class="desk-pdf-thumbs">
        {#each Array.from({ length: pdfDoc.numPages }, (_, index) => index + 1) as number}
          <button type="button" class="desk-thumb" class:selected={page === number} onclick={() => setPage(number)} aria-label={`Page ${number}`} aria-current={page === number ? "page" : undefined}>
            {#if thumbs[number]}<img src={thumbs[number]} alt="" />{/if}
            <span class="desk-thumb-number">{number}</span>
          </button>
        {/each}
      </div>
    {/if}

    <p class="desk-rail-title tools">Tools</p>
    <button type="button" class="desk-rail-tool" onclick={openFind}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-search"></use></svg>Find in PDF
    </button>
    <button type="button" class="desk-rail-tool" onclick={printPdf} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-print"></use></svg>Print
    </button>
    <button type="button" class="desk-rail-tool" onclick={download}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg>{ACTIONS.saveCopy}
    </button>
    <button type="button" class="desk-rail-tool" onclick={rotateMenu} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-rotate"></use></svg>{working ? "Rotating…" : "Rotate"}
    </button>
    <button type="button" class="desk-rail-tool" onclick={combine} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-combine"></use></svg>Combine
    </button>
    <button type="button" class="desk-rail-tool" onclick={extractPage} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-split"></use></svg>Extract this page
    </button>
    <button type="button" class="desk-rail-tool" onclick={splitEveryPage} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-split"></use></svg>Split every page
    </button>
    <button type="button" class="desk-rail-tool" onclick={compress} disabled={working}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-compress"></use></svg>Compress a copy
    </button>
    <button type="button" class="desk-rail-tool" onclick={() => host.notify("Cryptographic signing is not part of this release. EditFiles does not fake a signature.")}>
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-sign"></use></svg>Sign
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
          {findBusy ? "Searching…" : findHits.length ? `${findIndex + 1} of ${findHits.length}` : findQuery.trim() ? "No matches" : ""}
        </span>
        <button type="button" aria-label="Previous match" disabled={!findHits.length} onclick={() => stepFind(-1)}>↑</button>
        <button type="button" aria-label="Next match" disabled={!findHits.length} onclick={() => stepFind(1)}>↓</button>
        <button type="button" class="close" aria-label="Close find" onclick={closeFind}>×</button>
      </div>
    {/if}
    <div class="desk-docbar">
      <span><b>Opened</b></span>
      {#if error}<span class="desk-error">{error}</span>{/if}
      <span class="desk-docbar-note">Local file · original untouched</span>
    </div>
    <div class="desk-pdf-page-wrap">
      <div class="desk-pdf-page" bind:this={pageEl} role="region" aria-label={`Page ${page}`} oncontextmenu={pageMenu}>
        {#if loading}
          <div class="desk-pdf-skeleton">
            <span></span><span></span><span></span><span></span>
            <p>Reading the page from this browser…</p>
          </div>
        {/if}
        <div class="desk-pdf-render" bind:this={renderEl}>
          <div class="desk-pdf-textLayer" bind:this={textLayerEl}></div>
        </div>
      </div>
    </div>
  </section>
</div>

{#if showFooter}
<footer class="desk-window-footer">
  <span>Page {page} of {pdfDoc?.numPages ?? doc.pages ?? 1}</span>
  <span>{formatBytes(doc.size)}</span>
  <span>Local only</span>
  <span class="desk-footer-right">
    <button type="button" onclick={() => setZoom(zoom - 0.25)} aria-label="Zoom out">−</button>
    <span>{Math.round(zoom * 100)}%</span>
    <button type="button" onclick={() => setZoom(zoom + 0.25)} aria-label="Zoom in">+</button>
    <button type="button" onclick={() => setZoom(1)} aria-label="Fit page">Fit</button>
  </span>
</footer>
{/if}


<style>

  .desk-pdf {
    flex: 1;
    min-height: 0;
    display: flex;
    background: var(--bg-canvas);
  }
  .desk-pdf-rail {
    width: 180px;
    flex: none;
    overflow: auto;
    padding: 10px 9px;
    background: var(--bg-surface);
    border-right: 1px solid var(--border-subtle);
  }
  .desk-rail-title {
    margin: 0 0 8px;
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 500;
  }
  .desk-rail-title.tools { margin-top: 12px; }
  .desk-rail-note { color: var(--text-secondary); font-size: 12px; }
  .desk-pdf-thumbs {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
    margin-bottom: 8px;
  }
  .desk-thumb {
    position: relative;
    display: block;
    width: 100%;
    min-height: 70px;
    margin: 0;
    padding: 4px;
    overflow: hidden;
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    background: var(--paper);
    cursor: pointer;
    font-size: 11px;
    color: var(--text-secondary);
  }
  .desk-thumb:hover { border-color: var(--text-secondary); }
  .desk-thumb.selected { border-color: var(--action-primary); }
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
    border-radius: 3px;
    background: var(--action-primary);
    color: var(--text-on-action);
    font-size: 10px;
    line-height: 1;
  }
  .desk-thumb img { width: 100%; height: auto; object-fit: contain; display: block; }
  .desk-thumb-number {
    position: absolute;
    right: 5px;
    bottom: 3px;
    padding: 0 3px;
    border-radius: 2px;
    background: var(--bg-surface);
    font-size: 11px;
  }
  .desk-rail-tool {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    margin: 0 0 1px;
    padding: 4px 8px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-primary);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .desk-rail-tool:hover { background: var(--bg-subtle); }
  .desk-rail-tool .ico { width: 16px; height: 16px; color: var(--text-secondary); }
  .desk-rail-tool:disabled { opacity: 0.45; cursor: default; }
  .desk-pdf-stage {
    flex: 1;
    min-width: 0;
    overflow: auto;
    padding: 16px 20px 24px;
  }
  .desk-pdf-stage:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
  .desk-docbar {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 0 0 12px;
    padding: 0 0 9px;
    border-bottom: 1px solid var(--border-subtle);
    color: var(--text-secondary);
    font-size: 12px;
  }
  .desk-docbar b { color: var(--text-primary); font-weight: 500; }
  .desk-docbar-note { margin-left: auto; }
  .desk-error { color: var(--color-red-600); }
  .desk-pdf-page-wrap {
    display: flex;
    justify-content: safe center;
    align-items: flex-start;
  }
  .desk-pdf-page {
    flex: none;
    max-width: 100%;
    min-height: 400px;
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
  .desk-pdf-skeleton p { margin: 22px 0 0; font-size: 12px; color: var(--paper-muted); }
  .desk-pdf-page {
    position: relative;
  }
  .desk-pdf-render {
    position: relative;
    max-width: none;
  }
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
    border-radius: 6px;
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
    font-size: 12px;
    outline: none;
  }
  .desk-pdf-find input:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -1px;
  }
  .desk-pdf-find-count { font-size: 11px; white-space: nowrap; }
  .desk-pdf-find button {
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary);
    font-size: 13px;
    cursor: pointer;
  }
  .desk-pdf-find button:hover:not(:disabled) { background: var(--bg-subtle); color: var(--text-primary); }
  .desk-pdf-find button:disabled { opacity: 0.4; pointer-events: none; }
  .desk-pdf-find button.close { font-size: 17px; }
  :global(.pdf-find-hit) {
    background: color-mix(in srgb, #f1b33d 34%, transparent);
    border-radius: 2px;
  }
  :global(.pdf-find-active) {
    background: color-mix(in srgb, #f1b33d 70%, transparent);
    outline: 1px solid #f1b33d;
  }
</style>
