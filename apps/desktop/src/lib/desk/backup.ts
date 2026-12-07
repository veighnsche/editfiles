import { get } from "svelte/store";
import type { Doc, Workspace } from "./types";
import { activeId, docs, icons, prefs, setPrefs, windows } from "./state";
import {
  deleteBlob,
  listWorking,
  readDocBlob,
  readWorkingBlob,
  replaceAllStored,
  replaceMetadataStored,
  saveDocBlobStreamed,
  type WorkingCopy,
} from "./storage";
import { storedZip, readStoredZip } from "./backupZip";
import {
  backupFileName,
  base64ToBytes,
  mimeFor,
  parseWorkspaceBackup,
  type BackupDoc,
  type BackupManifest,
  type WorkspaceBackup,
} from "./backupCodec";
import { checkJob, reportProgress, type JobOptions } from "../workspaces/jobs";

export { backupFileName, parseWorkspaceBackup, type WorkspaceBackup } from "./backupCodec";

function cleanDoc(doc: Doc): Doc {
  const { link: _link, blobKey: _blobKey, sessionOnly: _sessionOnly, ...meta } = doc;
  return meta;
}

/** Build a v2 stored ZIP. Payloads stay as Blob parts; nothing is base64 or one JSON string. */
export async function createWorkspaceBackup(options: JobOptions = {}): Promise<Blob> {
  const imported = get(docs).filter((item) => item.source === "imported");
  const working = await listWorking();
  const manifestWorking: WorkingCopy[] = working
    .filter((copy) => copy.kind !== "pdf")
    .map(({ blobKey: _blobKey, ...copy }) => copy);

  const parts: { name: string; blob: Blob }[] = [];
  let manifestSize = 0;
  for (const doc of imported) {
    checkJob(options.signal);
    const blob = await readDocBlob(doc);
    if (!blob) throw new Error(`${doc.name} could not be read for the backup.`);
    parts.push({ name: `files/${doc.id}`, blob });
    manifestSize += blob.size;
  }
  for (const copy of working.filter((item) => item.kind === "pdf")) {
    checkJob(options.signal);
    const blob = await readWorkingBlob(copy.docId);
    if (!blob) continue;
    parts.push({ name: `working/${copy.docId}.pdf`, blob });
    manifestSize += blob.size;
  }

  const workspace: Workspace = {
    version: 1,
    windows: get(windows),
    icons: get(icons),
    activeId: get(activeId),
    savedAt: Date.now(),
  };
  const manifest: BackupManifest = {
    format: "editfiles-backup",
    version: 2,
    exportedAt: new Date().toISOString(),
    prefs: get(prefs),
    workspace,
    docs: imported.map(cleanDoc),
    working: manifestWorking,
  };
  const manifestBlob = new Blob([JSON.stringify(manifest)], { type: "application/json" });
  parts.unshift({ name: "manifest.json", blob: manifestBlob });

  reportProgress(options, { done: 0, total: manifestSize + manifestBlob.size, label: "Making the backup…" });
  return storedZip(parts, options);
}

export async function downloadWorkspaceBackup(options: JobOptions = {}): Promise<void> {
  const blob = await createWorkspaceBackup(options);
  checkJob(options.signal);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = backupFileName();
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function applyWorkspace(backup: WorkspaceBackup) {
  const workspace = backup.workspace;
  windows.set(workspace.windows);
  icons.set(workspace.icons);
  activeId.set(workspace.activeId);
  const backupPrefs = backup.format === "editfiles-workspace" ? backup.prefs : backup.manifest.prefs;
  // Backups from before Appearance kept only the theme, which was an explicit choice.
  setPrefs({ ...backupPrefs, appearance: backupPrefs.appearance ?? backupPrefs.theme });
}

async function restoreV1(backup: Extract<WorkspaceBackup, { format: "editfiles-workspace" }>): Promise<void> {
  // Decode and check everything before touching storage, so a damaged backup leaves the
  // current desk exactly as it was.
  const restoredDocs: Doc[] = [];
  const blobs = new Map<string, Blob>();
  for (const entry of backup.docs as BackupDoc[]) {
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
  await replaceAllStored({
    docs: restoredDocs,
    blobs,
    working: backup.working,
    workspace: backup.workspace,
  });
  const samples = get(docs).filter((doc) => doc.source === "sample");
  docs.set([...samples, ...restoredDocs]);
  applyWorkspace(backup);
}

async function restoreV2(backup: Extract<WorkspaceBackup, { format: "editfiles-backup" }>, options: JobOptions): Promise<void> {
  const manifest = backup.manifest;
  const wanted = [
    ...manifest.docs.map((doc) => `files/${doc.id}`),
    ...manifest.working.filter((copy) => copy.kind === "pdf").map((copy) => `working/${copy.docId}.pdf`),
  ];
  const entries = await readStoredZip(backup.file, wanted, options);
  for (const name of wanted) {
    if (!entries.has(name)) throw new Error(`That backup is incomplete: ${name} is missing.`);
  }

  const stamp = Date.now();
  const stagedDocs: Doc[] = [];
  const stagedWorking: WorkingCopy[] = manifest.working.filter((copy) => copy.kind !== "pdf");
  const stagedKeys: string[] = [];
  let done = 0;
  const total = [...entries.values()].reduce((sum, entry) => sum + entry.size, 0);
  try {
    for (const doc of manifest.docs) {
      checkJob(options.signal);
      const entry = entries.get(`files/${doc.id}`)!;
      const key = `restore-${stamp}-${doc.id}`;
      await saveDocBlobStreamed(key, entry.blob, {
        signal: options.signal,
        onProgress: (progress) => {
          reportProgress(options, {
            done: done + progress.done,
            total,
            label: "Restoring files…",
          });
        },
      });
      stagedKeys.push(key);
      stagedDocs.push({
        ...doc,
        source: "imported",
        size: entry.size,
        blobKey: key,
        link: undefined,
        sessionOnly: undefined,
      });
      done += entry.size;
    }
    for (const copy of manifest.working.filter((item) => item.kind === "pdf")) {
      checkJob(options.signal);
      const entry = entries.get(`working/${copy.docId}.pdf`);
      if (!entry) continue;
      const key = `restore-${stamp}-working-${copy.docId}`;
      await saveDocBlobStreamed(key, entry.blob, { signal: options.signal });
      stagedKeys.push(key);
      stagedWorking.push({
        ...copy,
        blobKey: key,
        data: undefined,
        edited: copy.edited !== false,
        updatedAt: Date.now(),
      });
      done += entry.size;
    }
    checkJob(options.signal);
    await replaceMetadataStored({
      docs: stagedDocs,
      working: stagedWorking,
      workspace: manifest.workspace,
      clearIndexedBlobs: false,
    });
    const samples = get(docs).filter((doc) => doc.source === "sample");
    docs.set([...samples, ...stagedDocs]);
    applyWorkspace(backup);
    reportProgress(options, { done: total, total, label: "Restored." });
  } catch (error) {
    for (const key of stagedKeys) await deleteBlob(key).catch(() => undefined);
    throw error;
  }
}

export async function restoreWorkspaceBackup(backup: WorkspaceBackup, options: JobOptions = {}): Promise<void> {
  if (backup.format === "editfiles-backup") await restoreV2(backup, options);
  else await restoreV1(backup);
}
