<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { get } from "svelte/store";
  import type { DeskWin, Doc } from "./types";
  import { readDocBytes } from "./storage";
  import { activeId, addGeneratedDoc, deskMetrics, openDoc, updateDocMeta, updateWindowView } from "./state";
  import { formatBytes } from "./labels";
  import { showToast } from "./ui";
  import { openMenu } from "./menu";
  import { selectFiles } from "./files";
  import { compressPdf, extractPdfPages, mergePdfs, rotatePdfPages, splitPdf } from "./pdfCore";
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
  } from "../pdf/pdfjs";

  export let win: DeskWin;
  export let doc: Doc;

  let pdfDoc: import("pdfjs-dist").PDFDocumentProxy | null = null;
  let pdfjsModule: PdfJs | null = null;
  let page = win.pdfPage ?? 1;
  let zoom = win.pdfZoom ?? 1;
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

  function markView() {
    updateWindowView(win.id, { pdfPage: page, pdfZoom: zoom });
  }

  async function load() {
    loading = true;
    error = "";
    try {
      const pdfjs = await loadPdfJs();
      pdfjsModule = pdfjs;
      const bytes = await readDocBytes(doc);
      const loaded = await pdfjs.getDocument({ data: bytes }).promise;
      pdfDoc = loaded;
      page = Math.min(Math.max(1, page), loaded.numPages);
      updateDocMeta(doc.id, { pages: loaded.numPages });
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

  function exportPage() {
    const canvas = pageCanvas();
    if (!canvas) {
      showToast("The page is still being prepared.");
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        showToast("This page could not be exported.");
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${doc.name.replace(/\.pdf$/i, "")}-page-${page}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      showToast(`Saved page ${page} as an image.`);
    }, "image/png");
  }

  async function copyPageImage() {
    const canvas = pageCanvas();
    if (!canvas) {
      showToast("The page is still being prepared.");
      return;
    }
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("no image");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      showToast("Page image copied.");
    } catch {
      showToast("The page image could not be copied. Use Export page instead.");
    }
  }

  const BROWSER_LIMIT = 256 * 1024 * 1024;

  function tooLarge(): boolean {
    if (doc.size <= BROWSER_LIMIT) return false;
    showToast("This PDF is too large for the browser. Use the desktop app for files over 256 MB.");
    return true;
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
        showToast("This PDF has no selectable text.");
        return;
      }
      await navigator.clipboard.writeText(text);
      showToast("Copied the text of this PDF.");
    } catch {
      showToast("The text could not be copied.");
    }
  }

  async function saveTextCopy() {
    try {
      const text = await allText();
      if (!text.trim()) {
        showToast("This PDF has no selectable text.");
        return;
      }
      const next = await addGeneratedDoc(`${doc.name.replace(/\.pdf$/i, "")}-text.txt`, new Blob([text], { type: "text/plain" }), "text", "txt");
      const { w, h } = get(deskMetrics);
      openDoc(next.id, w, h);
      showToast(`Saved ${next.name}. The original is unchanged.`);
    } catch {
      showToast("The text copy could not be saved.");
    }
  }

  async function saveCopy(output: Uint8Array, suffix: string): Promise<string> {
    const blob = new Blob([output as unknown as BlobPart], { type: "application/pdf" });
    const next = await addGeneratedDoc(`${doc.name.replace(/\.pdf$/i, "")}-${suffix}.pdf`, blob, "pdf", "pdf");
    const { w, h } = get(deskMetrics);
    openDoc(next.id, w, h);
    return next.name;
  }

  async function extractPage() {
    if (working || tooLarge()) return;
    working = true;
    showToast(`Extracting page ${page}…`);
    try {
      const bytes = await readDocBytes(doc);
      const output = await extractPdfPages(bytes, [page]);
      const name = await saveCopy(output, `page-${page}`);
      showToast(`Saved ${name}. The original is unchanged.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "This page could not be extracted.");
    } finally {
      working = false;
    }
  }

  async function splitEveryPage() {
    if (working || tooLarge()) return;
    if ((pdfDoc?.numPages ?? doc.pages ?? 0) > 50) {
      showToast("This PDF has too many pages to split in the browser. Use the desktop app.");
      return;
    }
    working = true;
    showToast("Splitting a copy…");
    try {
      const bytes = await readDocBytes(doc);
      const pages = await splitPdf(bytes);
      if (pages.length > 50) {
        showToast("This PDF has too many pages to split in the browser. Use the desktop app.");
        return;
      }
      const { w, h } = get(deskMetrics);
      let firstName = "";
      for (let index = 0; index < pages.length; index += 1) {
        const blob = new Blob([pages[index] as unknown as BlobPart], { type: "application/pdf" });
        const next = await addGeneratedDoc(`${doc.name.replace(/\.pdf$/i, "")}-page-${index + 1}.pdf`, blob, "pdf", "pdf");
        if (index === 0) {
          firstName = next.name;
          openDoc(next.id, w, h);
        }
      }
      showToast(`Saved ${pages.length} page copies${firstName ? `, starting with ${firstName}` : ""}. The original is unchanged.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "This PDF could not be split.");
    } finally {
      working = false;
    }
  }

  async function printPdf() {
    if (!pdfDoc || working) return;
    if (pdfDoc.numPages > 50) {
      showToast("Printing from the browser is limited to 50 pages. Use the desktop app for longer documents.");
      return;
    }
    working = true;
    showToast(`Preparing ${pdfDoc.numPages} page${pdfDoc.numPages === 1 ? "" : "s"} for printing…`);
    try {
      const images: string[] = [];
      for (let number = 1; number <= pdfDoc.numPages; number += 1) {
        const pdfPage = await pdfDoc.getPage(number);
        images.push(await renderPdfPageDataUrl(pdfPage, 1100, "image/png", undefined, 1));
      }
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>${doc.name.replace(/</g, "&lt;")}</title>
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
      await new Promise<void>((resolve) => {
        frame.onload = () => resolve();
        frame.srcdoc = html;
      });
      frame.contentWindow?.addEventListener("afterprint", cleanup, { once: true });
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      window.setTimeout(cleanup, 60_000);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "The print view could not be prepared.");
    } finally {
      working = false;
    }
  }

  async function compress() {
    if (working || tooLarge()) return;
    working = true;
    showToast("Compressing a copy…");
    try {
      const bytes = await readDocBytes(doc);
      const before = bytes.byteLength;
      const output = await compressPdf(bytes);
      const name = await saveCopy(output, "compressed");
      showToast(`Saved ${name} · ${Math.round(before / 1024)} KB → ${Math.round(output.byteLength / 1024)} KB.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "This PDF could not be compressed.");
    } finally {
      working = false;
    }
  }

  async function combine() {
    if (working) return;
    const files = await selectFiles(".pdf", true);
    if (!files.length) return;
    if (files.length < 2) {
      showToast("Choose at least two PDFs to combine.");
      return;
    }
    if (files.reduce((total, file) => total + file.size, 0) > BROWSER_LIMIT) {
      showToast("These PDFs are too large to combine in the browser. Use the desktop app.");
      return;
    }
    working = true;
    showToast("Combining PDFs…");
    try {
      const sources = await Promise.all(files.map(async (file) => new Uint8Array(await file.arrayBuffer())));
      const output = await mergePdfs(sources);
      const name = await saveCopy(output, "combined");
      showToast(`Saved ${name} from ${files.length} files. The originals are unchanged.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "These PDFs could not be combined.");
    } finally {
      working = false;
    }
  }

  async function rotate(pages: number[], degrees: number) {
    if (working || tooLarge()) return;
    working = true;
    showToast(pages.length ? "Rotating this page…" : "Rotating all pages…");
    try {
      const bytes = await readDocBytes(doc);
      const output = await rotatePdfPages(bytes, pages, degrees);
      const copy = new Blob([output as unknown as BlobPart], { type: "application/pdf" });
      const next = await addGeneratedDoc(`${doc.name.replace(/\.pdf$/i, "")}-rotated.pdf`, copy, "pdf", "pdf");
      const { w, h } = get(deskMetrics);
      openDoc(next.id, w, h);
      showToast(`Saved ${next.name}. The original is unchanged.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "This PDF could not be rotated.");
    } finally {
      working = false;
    }
  }

  function rotateMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    openMenu(event.clientX, event.clientY, [
      { label: "Rotate this page 90°", icon: "rotate", disabled: working, action: () => void rotate([page], 90) },
      { label: "Rotate all pages 90°", icon: "rotate", disabled: working, action: () => void rotate([], 90) },
      { label: "Rotate all pages 180°", icon: "rotate", disabled: working, action: () => void rotate([], 180) },
    ]);
  }

  function pageMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const selected = window.getSelection()?.toString() ?? "";
    openMenu(event.clientX, event.clientY, [
      { label: "Copy selected text", icon: "file", disabled: !selected, action: () => void navigator.clipboard.writeText(selected).then(() => showToast("Copied.")).catch(() => showToast("The clipboard is not available.")) },
      { label: "Select all text", icon: "check", disabled: !textLayerEl, action: () => { const range = document.createRange(); if (!textLayerEl) return; range.selectNodeContents(textLayerEl); const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range); } },
      { label: "Copy all text", icon: "file", disabled: !pdfDoc, action: () => void copyAllText() },
      { label: "Save text copy", icon: "save", disabled: !pdfDoc, action: () => void saveTextCopy() },
      { separator: true },
      { label: "Copy page image", icon: "image", action: () => void copyPageImage() },
      { label: "Export page as image", icon: "export", action: exportPage },
      { label: "Save a copy", icon: "save", action: download },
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
        showToast("This PDF could not be searched.");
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
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      if (get(activeId) !== win.id) return;
      if (event.target instanceof Element && event.target.closest(".desk-command-scrim, .desk-dialog")) return;
      event.preventDefault();
      void openFind();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
      if (get(activeId) !== win.id) return;
      if (event.target instanceof Element && event.target.closest(".desk-command-scrim, .desk-dialog")) return;
      event.preventDefault();
      void printPdf();
      return;
    }
    if (event.key === "Escape" && findOpen) {
      event.preventDefault();
      closeFind();
    }
  }

  function download() {
    readDocBytes(doc).then((bytes) => {
      const blob = new Blob([bytes as unknown as BlobPart], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = doc.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      showToast("Saved a copy. The original stays untouched.");
    }).catch(() => showToast("The copy could not be saved."));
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

  onMount(() => {
    const onView = (event: Event) => {
      const detail = (event as CustomEvent<{ winId: string; action: string }>).detail;
      if (detail?.winId !== win.id) return;
      if (detail.action === "fit") setZoom(1);
      else if (detail.action === "in") setZoom(zoom + 0.25);
      else if (detail.action === "out") setZoom(zoom - 0.25);
    };
    window.addEventListener("desk:view", onView);
    return () => window.removeEventListener("desk:view", onView);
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
      <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg>Export a copy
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
    <button type="button" class="desk-rail-tool" onclick={() => showToast("Cryptographic signing is not part of this release. EditFiles does not fake a signature.")}>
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


<style>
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
