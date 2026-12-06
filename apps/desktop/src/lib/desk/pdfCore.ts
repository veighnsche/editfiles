import init, {
  compressPdf as wasmCompressPdf,
  extractPdfPages as wasmExtractPdfPages,
  mergePdfs as wasmMergePdfs,
  pdfPageCount,
  rotatePdfPages as wasmRotatePdfPages,
  splitPdf as wasmSplitPdf,
} from "./pdf-core/core_pdf.js";

let loading: Promise<void> | null = null;

async function load(): Promise<void> {
  if (!loading) {
    const url = `${import.meta.env.BASE_URL}desk-assets/pdf-core/core_pdf_bg.wasm`;
    loading = init({ module_or_path: url }).then(() => undefined).catch((error) => {
      loading = null;
      throw error;
    });
  }
  await loading;
}

export async function countPdfPages(bytes: Uint8Array): Promise<number> {
  await load();
  return pdfPageCount(bytes);
}

export async function extractPdfPages(bytes: Uint8Array, pages: number[]): Promise<Uint8Array> {
  await load();
  return wasmExtractPdfPages(bytes, Uint32Array.from(pages));
}

export async function mergePdfs(sources: Uint8Array[]): Promise<Uint8Array> {
  await load();
  return wasmMergePdfs(sources);
}

export async function rotatePdfPages(bytes: Uint8Array, pages: number[], degrees: number): Promise<Uint8Array> {
  await load();
  return wasmRotatePdfPages(bytes, Uint32Array.from(pages), BigInt(degrees));
}

export async function splitPdf(bytes: Uint8Array): Promise<Uint8Array[]> {
  await load();
  return (wasmSplitPdf(bytes) as Uint8Array[]).map((page) => page);
}

export async function compressPdf(bytes: Uint8Array): Promise<Uint8Array> {
  await load();
  return wasmCompressPdf(bytes);
}
