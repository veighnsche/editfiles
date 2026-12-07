import { get } from "svelte/store";
import type { Doc, Workspace } from "./types";
import { activeId, docs, icons, prefs, setPrefs, windows } from "./state";
import { listWorking, readDocBlob, replaceAllStored } from "./storage";
import {
  backupFileName,
  base64ToBytes,
  bytesToBase64,
  mimeFor,
  type BackupDoc,
  type WorkspaceBackup,
} from "./backupCodec";

export { backupFileName, parseWorkspaceBackup, type WorkspaceBackup } from "./backupCodec";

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

export async function restoreWorkspaceBackup(backup: WorkspaceBackup): Promise<void> {
  // Decode and check everything before touching storage, so a damaged backup leaves the
  // current desk exactly as it was.
  const restoredDocs: Doc[] = [];
  const blobs = new Map<string, Blob>();
  for (const entry of backup.docs) {
    let bytes: Uint8Array;
    try {
      bytes = base64ToBytes(entry.data);
    } catch {
      throw new Error(`That backup is damaged: ${entry.meta.name} could not be decoded. Nothing was changed.`);
    }
    const meta: Doc = { ...entry.meta, size: bytes.length, source: "imported" };
    restoredDocs.push(meta);
    blobs.set(meta.id, new Blob([bytes as unknown as BlobPart], { type: mimeFor(meta) }));
  }
  // One transaction: it either commits completely or fails and changes nothing.
  await replaceAllStored({
    docs: restoredDocs,
    blobs,
    working: backup.working,
    workspace: backup.workspace,
  });
  const samples = get(docs).filter((doc) => doc.source === "sample");
  docs.set([...samples, ...restoredDocs]);
  windows.set(backup.workspace.windows);
  icons.set(backup.workspace.icons);
  activeId.set(backup.workspace.activeId);
  // Backups from before Appearance kept only the theme, which was an explicit choice.
  setPrefs({ ...backup.prefs, appearance: backup.prefs.appearance ?? backup.prefs.theme });
}
