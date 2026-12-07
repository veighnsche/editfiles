// Image edit caps for Phase 4C (docs/LARGE_FILES_PLAN.md 2.2 and 4C). The numbers are also
// recorded in src/lib/limits.json by the limits lane; keep the two in step.
//
// Native edits up to 300 MP (a 300 MP RGBA image is 1.2 GB, which Rust decodes off the main
// thread). The web edits up to 100 MP through the WASM core, where three working buffers of
// 400 MB still fit in the 4 GB linear memory.

export type ImageHostKind = "native" | "web";

export const NATIVE_MAX_PIXELS = 300_000_000;
export const WEB_MAX_PIXELS = 100_100_000;
/** A preview shown in the window never exceeds this on its longest side. */
export const PREVIEW_MAX_SIDE = 4096;
/** The per-side limit the shared core accepts (the PNG/JPEG format limit). */
export const MAX_EDIT_SIDE = 65_535;

export function maxPixels(host: ImageHostKind): number {
  return host === "web" ? WEB_MAX_PIXELS : NATIVE_MAX_PIXELS;
}

export function megapixelLabel(width: number, height: number): string {
  const megapixels = (width * height) / 1_000_000;
  return megapixels >= 100 ? `${Math.round(megapixels)} MP` : `${megapixels.toFixed(1)} MP`;
}

function place(host: ImageHostKind): string {
  return host === "web" ? " in the browser" : "";
}

/** "Edit works on images up to 100 MP in the browser." */
export function overCapMessage(
  host: ImageHostKind,
  width: number,
  height: number,
): string {
  return `This image is ${megapixelLabel(width, height)}. Edit works on images up to ${maxPixels(host) / 1_000_000} MP${place(host)}.`;
}

/**
 * The note a snapshot carries when the file is too large to edit: "Read-only. This image is
 * 320 MP, so it opens read-only. Editing works on images up to 100 MP in the browser."
 */
export function readOnlyNote(
  host: ImageHostKind,
  width: number,
  height: number,
): string {
  return `Read-only. This image is ${megapixelLabel(width, height)}, so it opens read-only. Editing works on images up to ${maxPixels(host) / 1_000_000} MP${place(host)}.`;
}

/** The workspace hides and disables edit tools for a read-only snapshot. */
export function isReadOnly(snapshot: { note?: string } | null | undefined): boolean {
  return snapshot?.note?.startsWith("Read-only.") ?? false;
}

export function overCap(width: number, height: number, host: ImageHostKind): boolean {
  return width * height > maxPixels(host) || width > MAX_EDIT_SIDE || height > MAX_EDIT_SIDE;
}
