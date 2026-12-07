import type { PDFDocumentProxy, PDFPageProxy, PageViewport, TextLayer } from "pdfjs-dist";

export type PdfJs = typeof import("pdfjs-dist");

export interface PdfTextHit {
  page: number;
  item: number;
  offset: number;
}

export interface RenderedPdfPage {
  canvas: HTMLCanvasElement;
  base: PageViewport;
  viewport: PageViewport;
  cssWidth: number;
  cssScale: number;
  dpr: number;
}

let pdfjsPromise: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist");
      const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    })().catch((error) => {
      pdfjsPromise = null;
      throw error;
    });
  }
  return pdfjsPromise;
}

function devicePixelRatio(cap = 2): number {
  return Math.min(window.devicePixelRatio || 1, cap);
}

export async function renderPdfPageCanvas(
  page: PDFPageProxy,
  cssWidth: number,
  dprCap = 2,
): Promise<RenderedPdfPage> {
  const base = page.getViewport({ scale: 1 });
  const dpr = devicePixelRatio(dprCap);
  const cssScale = cssWidth / base.width;
  const viewport = page.getViewport({ scale: cssScale * dpr });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  canvas.style.width = "100%";
  canvas.style.height = "auto";
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser couldn't draw the page.");
  await page.render({ canvas, canvasContext: context, viewport }).promise;
  return { canvas, base, viewport, cssWidth, cssScale, dpr };
}

export async function renderPdfPageDataUrl(
  page: PDFPageProxy,
  cssWidth: number,
  mime = "image/png",
  quality?: number,
  dprCap = 2,
): Promise<string> {
  const { canvas } = await renderPdfPageCanvas(page, cssWidth, dprCap);
  return canvas.toDataURL(mime, quality);
}

export async function renderPdfThumbnail(
  page: PDFPageProxy,
  cssWidth: number,
  quality = 0.72,
): Promise<string> {
  return renderPdfPageDataUrl(page, cssWidth, "image/jpeg", quality);
}

export async function createPdfTextLayer(
  pdfjs: PdfJs,
  page: PDFPageProxy,
  container: HTMLElement,
  viewport: PageViewport,
  options: { onLayer?: (layer: TextLayer) => void } = {},
): Promise<TextLayer> {
  container.replaceChildren();
  container.style.setProperty("--total-scale-factor", String(viewport.scale));
  container.style.setProperty("--scale-round-x", "1px");
  container.style.setProperty("--scale-round-y", "1px");
  const layer = new pdfjs.TextLayer({
    textContentSource: page.streamTextContent({ includeMarkedContent: true }),
    container,
    viewport,
  });
  options.onLayer?.(layer);
  await layer.render();
  return layer;
}

export async function searchPdfText(
  document: PDFDocumentProxy,
  query: string,
  options: { maxHits?: number; shouldContinue?: () => boolean } = {},
): Promise<PdfTextHit[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const maxHits = options.maxHits ?? 500;
  const hits: PdfTextHit[] = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    if (options.shouldContinue && !options.shouldContinue()) return [];
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    if (options.shouldContinue && !options.shouldContinue()) return [];
    for (let itemIndex = 0; itemIndex < content.items.length; itemIndex += 1) {
      const item = content.items[itemIndex];
      if (!("str" in item)) continue;
      const text = item.str.toLowerCase();
      let offset = text.indexOf(needle);
      while (offset >= 0) {
        hits.push({ page: pageNumber, item: itemIndex, offset });
        if (hits.length >= maxHits) return hits;
        offset = text.indexOf(needle, offset + needle.length);
      }
    }
  }
  return hits;
}

export function highlightPdfTextLayer(
  container: HTMLElement | null | undefined,
  query: string,
  activeOccurrence = -1,
): HTMLElement | null {
  if (!container) return null;
  for (const span of container.querySelectorAll("span")) {
    span.classList.remove("pdf-find-hit", "pdf-find-active");
  }
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  let occurrence = 0;
  let active: HTMLElement | null = null;
  for (const span of container.querySelectorAll("span")) {
    const text = (span.textContent ?? "").toLowerCase();
    let count = 0;
    let offset = text.indexOf(needle);
    while (offset >= 0) {
      count += 1;
      offset = text.indexOf(needle, offset + needle.length);
    }
    if (!count) continue;
    span.classList.add("pdf-find-hit");
    if (activeOccurrence >= occurrence && activeOccurrence < occurrence + count) {
      span.classList.add("pdf-find-active");
      active = span;
    }
    occurrence += count;
  }
  active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  return active;
}
