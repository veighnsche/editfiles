// Strip metadata, shared by the Mac app and the browser: which files it works on, and how the
// window says what it removed. The kinds come from core-image's strip_metadata_report.

/** Formats whose metadata comes off without re-encoding the picture. */
export const METADATA_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "gif"];

export function canStripMetadata(extension: string): boolean {
  return METADATA_EXTENSIONS.includes(extension.toLowerCase());
}

const KIND_LABELS: Record<string, string> = {
  exif: "camera details, dates and location (EXIF)",
  xmp: "editing history (XMP)",
  iptc: "captions and credits (IPTC)",
  comment: "comments",
  text: "text notes",
  date: "the saved date",
  application: "app data",
};

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** "Removed camera details, dates and location (EXIF) and comments." */
export function describeRemovedMetadata(kinds: string[]): string {
  const labels = kinds.map((kind) => KIND_LABELS[kind] ?? kind).filter(Boolean);
  if (!labels.length) return "No metadata was found. The picture is unchanged.";
  return `Removed ${joinList(labels)}. The picture, its orientation and the color profile are unchanged.`;
}

export const STRIP_UNSUPPORTED = "Metadata can be removed from JPEG, PNG, WebP and GIF files.";
