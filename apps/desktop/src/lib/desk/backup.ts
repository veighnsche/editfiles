import { get } from "svelte/store";
import type { Doc, Workspace } from "./types";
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
} from "./storage";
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
