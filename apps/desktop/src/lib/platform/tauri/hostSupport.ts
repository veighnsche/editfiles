// What every native per-kind host (text, table, image, archive, document, font) shares:
// the context FileWorkspace hands each factory, and the small helpers they all use.

import { convertFileSrc } from "@tauri-apps/api/core";
import { formatBytes } from "../../format";
import { copyName } from "../../vocabulary";
import type { ToastAction } from "../../workspaces/capabilities";
import { besideSource, describeWrite, writtenFileActions } from "./paths";

let assetUrlNonce = 0;

/**
 * Convert a local path to a Tauri `asset://` URL with a unique query parameter so
 * WKWebView never serves stale cached bytes or mismatched byte ranges after an external
 * process modifies the file in place.
 */
export function freshAssetUrl(path: string): string {
  assetUrlNonce += 1;
  const base = convertFileSrc(path);
  return `${base}${base.includes("?") ? "&" : "?"}v=${Date.now()}-${assetUrlNonce}`;
}

/** The open file, as FileWorkspace knows it. */
export interface HostDoc {
  path: string;
  name: string;
  untitled?: boolean;
}

/**
 * What a host factory needs from FileWorkspace. `doc` and `ext` are getters on the object
 * FileWorkspace passes, so a host always reads the current values.
 */
export interface HostContext {
  readonly doc: HostDoc;
  readonly ext: string;
  onNotify: (message: string, actions?: ToastAction[]) => void;
  /** Tell the close guard that `source` ("image", "table", "text") has edits not in a file. */
  onUnsaved: (source: string, unsaved: boolean) => void;
  /**
   * First Save of an untitled document: ask where, write it there with `write`, and make
   * that file this window's document. Resolves false when the user cancels.
   */
  saveUntitled: (write: (destination: string) => Promise<void>, extension: string) => Promise<boolean>;
}

export async function invokeSave<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

/** Toast actions after writing `path`: Open and Show in Finder. */
export function writtenActions(context: HostContext, path: string): ToastAction[] {
  return writtenFileActions(path, { onError: (message) => context.onNotify(message) });
}

/** Put the opened version back on disk if this session saved over it. */
export async function revertOnDisk(context: HostContext) {
  try {
    await invokeSave<boolean>("revert_to_original", { path: context.doc.path });
  } catch (error) {
    throw new Error(typeof error === "string" ? error : "The original could not be restored.");
  }
}

export function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function saveError(error: unknown, fallback: string): never {
  throw new Error(typeof error === "string" ? error : error instanceof Error ? error.message : fallback);
}

/** Save a Copy… of the open file, byte for byte. */
export async function copyFile(context: HostContext) {
  const { doc } = context;
  try {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const dot = doc.name.lastIndexOf(".");
    const extension = dot >= 0 ? doc.name.slice(dot + 1) : "bin";
    const destination = await save({
      defaultPath: besideSource(doc.path, copyName(doc.name, extension)),
    });
    if (typeof destination !== "string") return;
    const { invoke } = await import("@tauri-apps/api/core");
    const bytes = await invoke<number>("copy_file", {
      source: doc.path,
      destination,
    });
    context.onNotify(`Saved ${describeWrite(destination)} (${formatBytes(bytes)}).`, writtenActions(context, destination));
  } catch (error) {
    context.onNotify(typeof error === "string" ? error : "The copy could not be written.");
  }
}
