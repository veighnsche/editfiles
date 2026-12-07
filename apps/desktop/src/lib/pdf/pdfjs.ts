import type {
  PDFDataRangeTransport,
  PDFDocumentProxy,
  PDFPageProxy,
  PageViewport,
  TextLayer,
} from "pdfjs-dist";
import { formatCount } from "../format";
import { checkJob, reportProgress, type JobOptions } from "../workspaces/jobs";

export type PdfJs = typeof import("pdfjs-dist");

export interface PdfTextHit {
  page: number;
  item: number;
  offset: number;
}

/** Where a host hands the viewer a document without sending its bytes (docs/LARGE_FILES_PLAN.md 2.2). */
export type PdfLoadSource = { url: string } | { blob: Blob };

/** Range requests read 1 MiB at a time. */
export const RANGE_CHUNK_SIZE = 1024 * 1024;

/** Browsers refuse a canvas with a side past this (WebKit and Chromium). */
export const MAX_CANVAS_SIDE = 32_767;

/** A tiled page is drawn in strips of this many device pixels. */
const TILE_SIDE = 8_192;

export interface RenderedPdfPage {
  /** The whole page when `canvases` holds one canvas; otherwise the first tile. */
  canvas: HTMLCanvasElement;
  /** One canvas, or the tiles of a page too large for a single canvas. */
  canvases: HTMLCanvasElement[];
  /** How the tiles sit: down a tall page, across a wide one, or not at all. */
  layout: "single" | "vertical" | "horizontal";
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

/** Open a URL with range requests, or a Blob through a range transport, never as whole bytes. */
export function loadPdfSource(
  pdfjs: PdfJs,
  source: PdfLoadSource,
): ReturnType<PdfJs["getDocument"]> {
  if ("url" in source) {
    return pdfjs.getDocument({
      url: source.url,
      disableAutoFetch: true,
      disableStream: false,
      rangeChunkSize: RANGE_CHUNK_SIZE,
    });
  }
  return pdfjs.getDocument({
    range: createBlobRangeTransport(pdfjs, source.blob),
    disableAutoFetch: true,
    rangeChunkSize: RANGE_CHUNK_SIZE,
  });
}

/**
 * `PDFDataRangeTransport` fed by `blob.slice()`: pdf.js reads only the pieces it needs,
 * so a stored 2 GB PDF never sits whole in memory (docs/LARGE_FILES_PLAN.md 3.4).
 */
export function createBlobRangeTransport(pdfjs: PdfJs, blob: Blob): PDFDataRangeTransport {
  let aborted = false;
  return new (class extends pdfjs.PDFDataRangeTransport {
    constructor() {
      super(blob.size, null);
    }

    override requestDataRange(begin: number, end: number): void {
      if (aborted) return;
      void blob
        .slice(begin, end)
        .arrayBuffer()
        .then((buffer) => {
          if (!aborted) this.onDataRange(begin, new Uint8Array(buffer));
        })
        .catch(() => {
          if (!aborted) this.onDataRange(begin, null);
        });
    }

    override abort(): void {
      aborted = true;
    }
  })();
}

function devicePixelRatio(cap = 2): number {
  return Math.min(window.devicePixelRatio || 1, cap);
}

async function drawRegion(
  page: PDFPageProxy,
  viewport: PageViewport,
  width: number,
  height: number,
  offsetX: number,
  offsetY: number,
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width));
  canvas.height = Math.max(1, Math.ceil(height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser couldn't draw the page.");
  const transform = offsetX || offsetY ? [1, 0, 0, 1, -offsetX, -offsetY] : undefined;
  await page.render({ canvas, canvasContext: context, viewport, transform }).promise;
  return canvas;
}

/**
 * One canvas for the page on screen. Past 32,767 px on a side the page is drawn as tiles,
 * which the caller lays out in a wrapper (docs/LARGE_FILES_PLAN.md 2C, PDF-44).
 */
export async function renderPdfPageCanvas(
  page: PDFPageProxy,
  cssWidth: number,
  dprCap = 2,
): Promise<RenderedPdfPage> {
  const base = page.getViewport({ scale: 1 });
  const dpr = devicePixelRatio(dprCap);
  const cssScale = cssWidth / base.width;
  const viewport = page.getViewport({ scale: cssScale * dpr });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));
  if (width <= MAX_CANVAS_SIDE && height <= MAX_CANVAS_SIDE) {
    const canvas = await drawRegion(page, viewport, width, height, 0, 0);
    canvas.style.width = "100%";
    return { canvas, canvases: [canvas], layout: "single", base, viewport, cssWidth, cssScale, dpr };
  }
  const layout: "vertical" | "horizontal" = height >= width ? "vertical" : "horizontal";
  const along = layout === "vertical" ? height : width;
  const canvases: HTMLCanvasElement[] = [];
  for (let offset = 0; offset < along; offset += TILE_SIDE) {
    const size = Math.min(TILE_SIDE, along - offset);
    const tileWidth = layout === "vertical" ? width : size;
    const tileHeight = layout === "vertical" ? size : height;
    const canvas = await drawRegion(
      page,
      viewport,
      tileWidth,
      tileHeight,
      layout === "horizontal" ? offset : 0,
      layout === "vertical" ? offset : 0,
    );
    canvas.style.width = layout === "vertical" ? "100%" : `${(tileWidth / width) * 100}%`;
    canvases.push(canvas);
  }
  return { canvas: canvases[0], canvases, layout, base, viewport, cssWidth, cssScale, dpr };
}

/**
 * The whole page in one canvas, scaled down when a side would pass the browser limit.
 * Export and print need a single image, not the tiles the viewer draws.
 */
export async function renderPdfPageImage(
  page: PDFPageProxy,
  cssWidth: number,
  dprCap = 2,
): Promise<HTMLCanvasElement> {
  const base = page.getViewport({ scale: 1 });
  const dpr = devicePixelRatio(dprCap);
  let scale = (cssWidth / base.width) * dpr;
  const rawWidth = base.width * scale;
  const rawHeight = base.height * scale;
  const fit = Math.min(1, (MAX_CANVAS_SIDE - 16) / Math.max(rawWidth, rawHeight));
  scale *= fit;
  const viewport = page.getViewport({ scale });
  return drawRegion(page, viewport, viewport.width, viewport.height, 0, 0);
}

export async function renderPdfPageDataUrl(
  page: PDFPageProxy,
  cssWidth: number,
  mime = "image/png",
  quality?: number,
  dprCap = 2,
): Promise<string> {
  const canvas = await renderPdfPageImage(page, cssWidth, dprCap);
  return canvas.toDataURL(mime, quality);
}

export async function renderPdfThumbnail(
  page: PDFPageProxy,
  cssWidth: number,
  quality = 0.72,
  maxHeight = 180,
): Promise<string> {
  const base = page.getViewport({ scale: 1 });
  // An extreme page is a thin sliver at thumbnail size; cap its height so the rail stays sane.
  const width = Math.max(1, Math.min(cssWidth, (base.width * maxHeight) / base.height));
  return renderPdfPageDataUrl(page, width, "image/jpeg", quality, 1);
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

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Copy All Text and All Text as TXT: every page's text, as a job. It yields and reports
 * every 10 pages and stops when the caller cancels (docs/LARGE_FILES_PLAN.md 3.6).
 */
export async function extractPdfText(
  document: PDFDocumentProxy,
  options: JobOptions = {},
): Promise<string> {
  const total = document.numPages;
  const pages = new Array<string>(total);
  for (let number = 1; number <= total; number += 1) {
    checkJob(options.signal);
    const page = await document.getPage(number);
    const content = await page.getTextContent();
    pages[number - 1] = content.items.map((item) => ("str" in item ? item.str : "")).join(" ");
    if (number % 10 === 0 || number === total) {
      reportProgress(options, {
        done: number,
        total,
        label: `Reading text… page ${formatCount(number)} of ${formatCount(total)}`,
      });
      await yieldToUi();
    }
  }
  checkJob(options.signal);
  return pages.join("\n\n");
}

export interface PdfSearchOptions extends JobOptions {
  maxHits?: number;
  shouldContinue?: () => boolean;
}

export async function searchPdfText(
  document: PDFDocumentProxy,
  query: string,
  options: PdfSearchOptions = {},
): Promise<PdfTextHit[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const maxHits = options.maxHits ?? 500;
  const hits: PdfTextHit[] = [];
  const total = document.numPages;
  for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
    if (options.shouldContinue && !options.shouldContinue()) return [];
    checkJob(options.signal);
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    if (options.shouldContinue && !options.shouldContinue()) return [];
    checkJob(options.signal);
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
    if (pageNumber % 10 === 0 || pageNumber === total) {
      reportProgress(options, {
        done: pageNumber,
        total,
        label: `Searching… page ${formatCount(pageNumber)} of ${formatCount(total)}`,
      });
      await yieldToUi();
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
