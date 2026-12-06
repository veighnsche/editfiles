import { get } from "svelte/store";
import type { Doc, Prefs, Workspace } from "./types";
import { activeId, docs, icons, prefs, setPrefs, windows } from "./state";
import {
  clearWorkspace,
  clearWorking,
  listDocs,
  listWorking,
  readDocBlob,
  removeDoc,
  saveDoc,
  saveDocBlob,
  saveWorking,
  saveWorkspace,
  type WorkingCopy,
} from "./storage";

export interface BackupDoc {
  meta: Doc;
  data: string;
}

export interface WorkspaceBackup {
  format: "editfiles-workspace";
  version: 1;
  exportedAt: string;
  prefs: Prefs;
  workspace: Workspace;
  docs: BackupDoc[];
  working: WorkingCopy[];
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function mimeFor(doc: Doc): string {
  if (doc.kind === "pdf") return "application/pdf";
  if (doc.kind === "table") return doc.ext === "tsv" ? "text/tab-separated-values" : "text/csv";
  if (doc.kind === "text") return "text/plain";
  if (doc.ext === "jpg" || doc.ext === "jpeg") return "image/jpeg";
  if (doc.ext === "svg") return "image/svg+xml";
  if (doc.ext === "avif") return "image/avif";
  if (doc.ext === "webp") return "image/webp";
  if (doc.ext === "gif") return "image/gif";
  if (doc.ext === "bmp") return "image/bmp";
  return "image/png";
}

export async function createWorkspaceBackup(): Promise<WorkspaceBackup> {
  const exported: BackupDoc[] = [];
  for (const doc of get(docs).filter((item) => item.source === "imported")) {
    const blob = await readDocBlob(doc);
    if (!blob) throw new Error(`${doc.name} could not be read for the backup.`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    exported.push({ meta: doc, data: bytesToBase64(bytes) });
  }
  const workspace: Workspace = {
    version: 1,
    windows: get(windows),
    icons: get(icons),
    activeId: get(activeId),
    savedAt: Date.now(),
  };
  return {
    format: "editfiles-workspace",
    version: 1,
    exportedAt: new Date().toISOString(),
    prefs: get(prefs),
    workspace,
    docs: exported,
    working: await listWorking(),
  };
}

export function backupFileName(): string {
  const date = new Date().toISOString().slice(0, 10);
  return `editfiles-workspace-${date}.json`;
}

export async function downloadWorkspaceBackup(): Promise<void> {
  const backup = await createWorkspaceBackup();
  const blob = new Blob([JSON.stringify(backup)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = backupFileName();
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export async function parseWorkspaceBackup(file: File): Promise<WorkspaceBackup> {
  if (file.size > 512 * 1024 * 1024) throw new Error("That backup is larger than 512 MB.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error("That file is not an EditFiles workspace backup.");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("That file is not an EditFiles workspace backup.");
  const value = parsed as Partial<WorkspaceBackup>;
  if (value.format !== "editfiles-workspace" || value.version !== 1) {
    throw new Error("That backup was made by a different EditFiles version.");
  }
  if (
    !Array.isArray(value.docs)
    || !Array.isArray(value.working)
    || !value.workspace
    || !Array.isArray(value.workspace.windows)
    || typeof value.workspace.icons !== "object"
    || !value.prefs
  ) {
    throw new Error("That backup is incomplete.");
  }
  for (const entry of value.docs) {
    if (!entry || typeof entry.data !== "string" || !entry.meta || typeof entry.meta.id !== "string" || typeof entry.meta.name !== "string") {
      throw new Error("That backup contains an invalid file entry.");
    }
    if (!/^[A-Za-z0-9_-]+$/.test(entry.meta.id)) {
      throw new Error("That backup contains an unsafe file identifier.");
    }
  }
  return value as WorkspaceBackup;
}

export async function restoreWorkspaceBackup(backup: WorkspaceBackup): Promise<void> {
  for (const doc of await listDocs()) await removeDoc(doc.id);
  await clearWorking();
  await clearWorkspace();
  for (const entry of backup.docs) {
    const meta: Doc = { ...entry.meta, source: "imported" };
    await saveDocBlob(meta.id, new Blob([base64ToBytes(entry.data) as unknown as BlobPart], { type: mimeFor(meta) }));
    await saveDoc(meta);
  }
  for (const working of backup.working) await saveWorking(working);
  await saveWorkspace(backup.workspace);
  const samples = get(docs).filter((doc) => doc.source === "sample");
  docs.set([...samples, ...backup.docs.map((entry) => ({ ...entry.meta, source: "imported" as const }))]);
  windows.set(backup.workspace.windows);
  icons.set(backup.workspace.icons);
  activeId.set(backup.workspace.activeId);
  setPrefs(backup.prefs);
}
