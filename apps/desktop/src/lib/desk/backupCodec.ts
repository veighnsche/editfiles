import type { Doc, Prefs, Workspace } from "./types";
import type { WorkingCopy } from "./storage";

export interface BackupDoc {
  meta: Doc;
  data: string;
}

export interface WorkspaceBackupV1 {
  format: "editfiles-workspace";
  version: 1;
  exportedAt: string;
  prefs: Prefs;
  workspace: Workspace;
  docs: BackupDoc[];
  working: WorkingCopy[];
}

export interface BackupManifest {
  format: "editfiles-backup";
  version: 2;
  exportedAt: string;
  prefs: Prefs;
  workspace: Workspace;
  docs: Doc[];
  working: WorkingCopy[];
}

export interface WorkspaceBackupV2 {
  format: "editfiles-backup";
  version: 2;
  file: File;
  manifest: BackupManifest;
  /** Mirrors the v1 fields so the restore dialog can describe both formats. */
  docs: Doc[];
  workspace: Workspace;
}

export type WorkspaceBackup = WorkspaceBackupV1 | WorkspaceBackupV2;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function mimeFor(doc: Doc): string {
  if (doc.kind === "pdf") return "application/pdf";
  if (doc.kind === "table") return doc.ext === "tsv" ? "text/tab-separated-values" : "text/csv";
  if (doc.kind === "text") return "text/plain";
  if (doc.kind === "font") {
    if (doc.ext === "otf") return "font/otf";
    if (doc.ext === "woff") return "font/woff";
    if (doc.ext === "woff2") return "font/woff2";
    return "font/ttf";
  }
  if (doc.kind === "media") {
    if (doc.ext === "mp3") return "audio/mpeg";
    if (doc.ext === "wav") return "audio/wav";
    if (doc.ext === "m4a") return "audio/mp4";
    if (doc.ext === "ogg" || doc.ext === "opus") return "audio/ogg";
    if (doc.ext === "flac") return "audio/flac";
    if (doc.ext === "webm") return "video/webm";
    if (doc.ext === "mov") return "video/quicktime";
    if (doc.ext === "mkv") return "video/x-matroska";
    if (doc.ext === "avi") return "video/x-msvideo";
    return "video/mp4";
  }
  if (doc.kind === "archive") {
    if (doc.ext === "zip") return "application/zip";
    if (doc.ext === "7z") return "application/x-7z-compressed";
    if (doc.ext === "rar") return "application/vnd.rar";
    if (doc.ext === "gz" || doc.ext === "tgz") return "application/gzip";
    if (doc.ext === "tar") return "application/x-tar";
    return "application/octet-stream";
  }
  if (doc.kind === "document") {
    if (doc.ext === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    if (doc.ext === "pptx") return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    if (doc.ext === "odt") return "application/vnd.oasis.opendocument.text";
    if (doc.ext === "odp") return "application/vnd.oasis.opendocument.presentation";
    if (doc.ext === "epub") return "application/epub+zip";
    if (doc.ext === "rtf") return "application/rtf";
    return "application/octet-stream";
  }
  if (doc.ext === "jpg" || doc.ext === "jpeg") return "image/jpeg";
  if (doc.ext === "svg") return "image/svg+xml";
  if (doc.ext === "avif") return "image/avif";
  if (doc.ext === "webp") return "image/webp";
  if (doc.ext === "heic" || doc.ext === "heif") return "image/heic";
  if (doc.ext === "tif" || doc.ext === "tiff") return "image/tiff";
  if (doc.ext === "ico") return "image/x-icon";
  if (doc.ext === "gif") return "image/gif";
  if (doc.ext === "bmp") return "image/bmp";
  return "image/png";
}

export function backupFileName(): string {
  const date = new Date().toISOString().slice(0, 10);
  return `editfiles-workspace-${date}.editfiles-backup`;
}

export function parseWorkspaceBackupData(value: unknown): WorkspaceBackupV1 {
  if (!value || typeof value !== "object") throw new Error("That file is not an EditFiles workspace backup.");
  const backup = value as Partial<WorkspaceBackupV1>;
  if (backup.format !== "editfiles-workspace" || backup.version !== 1) {
    throw new Error("That backup was made by a different EditFiles version.");
  }
  if (
    !Array.isArray(backup.docs)
    || !Array.isArray(backup.working)
    || !backup.workspace
    || !Array.isArray(backup.workspace.windows)
    || typeof backup.workspace.icons !== "object"
    || !backup.prefs
  ) {
    throw new Error("That backup is incomplete.");
  }
  for (const entry of backup.docs) {
    if (!entry || typeof entry.data !== "string" || !entry.meta || typeof entry.meta.id !== "string" || typeof entry.meta.name !== "string") {
      throw new Error("That backup contains an invalid file entry.");
    }
    if (!/^[A-Za-z0-9_-]+$/.test(entry.meta.id)) {
      throw new Error("That backup contains an unsafe file identifier.");
    }
  }
  for (const copy of backup.working) {
    if (!copy || typeof copy.docId !== "string" || (copy.kind !== "text" && copy.kind !== "table" && copy.kind !== "pdf")) {
      throw new Error("That backup contains an invalid edit entry.");
    }
  }
  return backup as WorkspaceBackupV1;
}

/** A v2 backup starts with a stored ZIP's local file header. */
export async function isZipBackup(file: File): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b;
}

export function parseManifestData(value: unknown): BackupManifest {
  if (!value || typeof value !== "object") throw new Error("That file is not an EditFiles backup.");
  const manifest = value as Partial<BackupManifest>;
  if (manifest.format !== "editfiles-backup" || manifest.version !== 2) {
    throw new Error("That backup was made by a different EditFiles version.");
  }
  if (
    !Array.isArray(manifest.docs)
    || !Array.isArray(manifest.working)
    || !manifest.workspace
    || !Array.isArray(manifest.workspace.windows)
    || typeof manifest.workspace.icons !== "object"
    || !manifest.prefs
  ) {
    throw new Error("That backup is incomplete.");
  }
  for (const doc of manifest.docs) {
    if (!doc || typeof doc.id !== "string" || typeof doc.name !== "string" || typeof doc.size !== "number") {
      throw new Error("That backup contains an invalid file entry.");
    }
    if (!/^[A-Za-z0-9_-]+$/.test(doc.id)) {
      throw new Error("That backup contains an unsafe file identifier.");
    }
  }
  for (const copy of manifest.working) {
    if (!copy || typeof copy.docId !== "string" || (copy.kind !== "text" && copy.kind !== "table" && copy.kind !== "pdf")) {
      throw new Error("That backup contains an invalid edit entry.");
    }
  }
  return manifest as BackupManifest;
}

export async function parseWorkspaceBackup(file: File): Promise<WorkspaceBackup> {
  if (await isZipBackup(file)) {
    const { readStoredZip } = await import("./backupZip.ts");
    const entries = await readStoredZip(file, ["manifest.json"]);
    const entry = entries.get("manifest.json");
    if (!entry) throw new Error("That backup has no manifest.");
    let parsed: unknown;
    try {
      parsed = JSON.parse(await entry.blob.text());
    } catch {
      throw new Error("That file is not an EditFiles backup.");
    }
    const manifest = parseManifestData(parsed);
    return {
      format: "editfiles-backup",
      version: 2,
      file,
      manifest,
      docs: manifest.docs,
      workspace: manifest.workspace,
    };
  }
  if (file.size > 512 * 1024 * 1024) throw new Error("That backup is larger than 512 MB.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error("That file is not an EditFiles workspace backup.");
  }
  return parseWorkspaceBackupData(parsed);
}
