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
  { id: "image.inspect", label: "Inspect image dimensions and format", native: "ready", web: "ready", engine: "core-image (Rust + WASM) + Canvas" },
  { id: "image.edit", label: "Resize, crop, rotate, flip and convert images", native: "ready", web: "ready", engine: "Canvas + core-image (Rust + WASM)" },
  { id: "image.formats", label: "Open HEIC, TIFF, AVIF and SVG", native: "ready", web: "ready", engine: "heic2any + core-image (Rust + WASM) + Canvas" },
  { id: "image.batch", label: "Batch image resize and conversion", native: "ready", web: "ready", engine: "core-image" },
  { id: "font.preview", label: "Preview TTF, OTF, WOFF and WOFF2 fonts", native: "ready", web: "ready", engine: "FontFace API" },
  { id: "office.text", label: "Read DOCX, PPTX, ODT, ODP, EPUB and RTF text", native: "ready", web: "ready", engine: "core-office (Rust + WASM)" },
  { id: "archive.read", label: "List and extract ZIP, 7Z, TAR, GZ and RAR", native: "ready", web: "ready", engine: "core-archive + libarchive" },
  { id: "archive.write", label: "Create ZIP, 7Z, TAR and GZ archives", native: "ready", web: "ready", engine: "core-archive (Rust + WASM)" },
  { id: "media.inspect", label: "Inspect media metadata and play a local preview", native: "ready", web: "ready", engine: "HTML media + ffmpeg.wasm" },
  { id: "media.preview", label: "Generate waveform, filmstrip and proxy previews", native: "ready", web: "ready", engine: "ffmpeg.wasm + Web Audio" },
  { id: "media.edit", label: "Trim, crop, resize, rotate, speed, compress, extract and convert media", native: "ready", web: "ready", engine: "ffmpeg.wasm" },
  { id: "media.batch", label: "Batch media compress, resize, rotate, speed and convert", native: "ready", web: "ready", engine: "ffmpeg.wasm" },
  { id: "typst.generate", label: "Generate invoices, receipts, quotes and resumes", native: "ready", web: "ready", engine: "typst.ts (WASM)" },
  { id: "qr.generate", label: "Generate QR codes as PNG or SVG", native: "ready", web: "ready", engine: "core-qr (Rust + WASM)" },
  { id: "data.batch", label: "Batch text and spreadsheets: UTF-8, line endings, trim, empty lines, pretty JSON, CSV to TSV, JSON and XLSX", native: "ready", web: "ready", engine: "core-text + core-table" },
  { id: "batch.files", label: "Queue files and folders and batch-process images, media, text and spreadsheets", native: "ready", web: "ready", engine: "File System Access API + shared engines" },
];
