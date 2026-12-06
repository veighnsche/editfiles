export type CapabilityState = "ready" | "planned";

export interface Capability {
  id: string;
  label: string;
  native: CapabilityState;
  web: CapabilityState;
  engine: string;
  plan?: string;
}

/**
 * The parity contract. A capability may be ready or planned, but it may never
 * be marked unavailable on one platform. Planned rows are release blockers.
 */
export const CAPABILITIES: Capability[] = [
  { id: "pdf.render", label: "Read, search and print PDFs", native: "ready", web: "ready", engine: "PDF.js" },
  { id: "pdf.manipulate", label: "Rotate, merge, split, extract and compress PDFs", native: "ready", web: "ready", engine: "core-pdf (Rust + WASM)" },
  { id: "table.read", label: "Read CSV, TSV, XLSX, XLS and ODS", native: "ready", web: "ready", engine: "core-table (Rust + WASM)" },
  { id: "table.write", label: "Edit cells and export the active sheet as CSV", native: "ready", web: "ready", engine: "core-table + CSV writer" },
  { id: "text.read", label: "Read text with encoding detection", native: "ready", web: "ready", engine: "encoding_rs/chardetng" },
  { id: "text.write", label: "Edit text and save a copy", native: "ready", web: "ready", engine: "shared text editor" },
  { id: "image.inspect", label: "Inspect image dimensions and format", native: "ready", web: "ready", engine: "Canvas + image metadata" },
  { id: "image.edit", label: "Resize, crop, rotate, flip and convert images", native: "ready", web: "ready", engine: "core-image (planned Rust + WASM)" },
  { id: "image.formats", label: "Open HEIC, TIFF, AVIF and SVG", native: "ready", web: "planned", engine: "libheif + core-image", plan: "Phase 2" },
  { id: "image.batch", label: "Batch image resize and metadata stripping", native: "ready", web: "planned", engine: "core-image", plan: "Phase 2" },
  { id: "office.text", label: "Read DOCX, PPTX, ODT, ODP, EPUB and RTF text", native: "ready", web: "planned", engine: "core-office (planned Rust + WASM)", plan: "Phase 1" },
  { id: "archive.read", label: "List and extract ZIP, 7Z, TAR, GZ and RAR", native: "ready", web: "planned", engine: "core-archive + libarchive", plan: "Phase 1" },
  { id: "archive.write", label: "Create ZIP, 7Z, TAR and GZ archives", native: "ready", web: "planned", engine: "core-archive", plan: "Phase 1" },
  { id: "media.inspect", label: "Inspect media and generate waveform, filmstrip and proxy", native: "ready", web: "planned", engine: "ffmpeg.wasm", plan: "Phase 3" },
  { id: "media.edit", label: "Trim, extract audio, extract frame and convert media", native: "ready", web: "planned", engine: "ffmpeg.wasm", plan: "Phase 3" },
  { id: "media.batch", label: "Batch media conversion", native: "ready", web: "planned", engine: "ffmpeg.wasm", plan: "Phase 3" },
  { id: "typst.generate", label: "Generate invoices, receipts, quotes and resumes", native: "ready", web: "planned", engine: "typst (WASM)", plan: "Phase 4" },
  { id: "qr.generate", label: "Generate QR codes as PNG or SVG", native: "ready", web: "planned", engine: "qrcode (Rust + WASM)", plan: "Phase 4" },
  { id: "batch.files", label: "Scan folders and batch-process files", native: "ready", web: "planned", engine: "File System Access API + shared engines", plan: "Phase 5" },
];
