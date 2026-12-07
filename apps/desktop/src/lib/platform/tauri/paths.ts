// Native file locations and the next steps after a write (docs/REDESIGN.md 2.4, 2.5).

import { revealLabel, ACTIONS } from "../../vocabulary.ts";
import type { ToastAction } from "../../workspaces/capabilities";

function separatorOf(path: string): string {
  return path.includes("\\") && !path.includes("/") ? "\\" : "/";
}

/** The folder that holds `path`, or "" when it has none. */
export function folderOf(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : index === 0 ? path.slice(0, 1) : "";
}

/** The last part of `path`. */
export function nameOf(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index >= 0 ? path.slice(index + 1) : path;
}

/**
 * A save-panel default path in the source file's folder, so the panel opens next to the
 * original instead of in the last folder used. Without a source path the bare name is
 * returned and the system picks the folder.
 */
export function besideSource(source: string | undefined | null, name: string): string {
  if (!source) return name;
  const folder = folderOf(source);
  if (!folder) return name;
  const separator = separatorOf(source);
  return folder.endsWith(separator) ? `${folder}${name}` : `${folder}${separator}${name}`;
}

/** Where Settings keeps the default folder for new files. */
export const DEFAULT_FOLDER_KEY = "editfiles.settings.defaultFolder";

/** The folder new files are saved to first (Settings), or "" for the system default. */
export function defaultFolder(): string {
  try {
    return localStorage.getItem(DEFAULT_FOLDER_KEY) ?? "";
  } catch {
    return "";
  }
}

/** A save-panel default path for a new file: `name` in the default folder when one is set. */
export function inDefaultFolder(name: string): string {
  const folder = defaultFolder();
  if (!folder) return name;
  const separator = separatorOf(folder);
  return folder.endsWith(separator) ? `${folder}${name}` : `${folder}${separator}${name}`;
}

function currentPlatform(): string {
  if (typeof document === "undefined") return "macos";
  return document.documentElement.dataset.os ?? "macos";
}

async function invokeCommand(command: string, path: string, onError?: (message: string) => void) {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke(command, { path });
  } catch (error) {
    onError?.(typeof error === "string" ? error : "That file could not be opened.");
  }
}

/** Show `path` in Finder (or the platform's file manager). */
export function revealPath(path: string, onError?: (message: string) => void): Promise<void> {
  return invokeCommand("reveal_in_finder", path, onError);
}

/** Open `path` with its default app. */
export function openWithDefaultApp(path: string, onError?: (message: string) => void): Promise<void> {
  return invokeCommand("open_with_default_app", path, onError);
}

/** Open `path` in its own EditFiles window, falling back to the default app. */
export async function openInEditFiles(path: string, onError?: (message: string) => void): Promise<void> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_document", { path });
  } catch {
    await openWithDefaultApp(path, onError);
  }
}

/**
 * The toast actions that end a native write: Open (in EditFiles) and Show in Finder.
 * `open` overrides how the file is opened.
 */
export function writtenFileActions(
  path: string,
  options: { open?: () => void; onError?: (message: string) => void } = {},
): ToastAction[] {
  return [
    { label: ACTIONS.openFile, run: options.open ?? (() => void openInEditFiles(path, options.onError)) },
    { label: revealLabel(currentPlatform()), run: () => void revealPath(path, options.onError) },
  ];
}

/** "Budget copy.csv in Documents": what was written and where, for a toast. */
export function describeWrite(path: string): string {
  const folder = nameOf(folderOf(path));
  return folder ? `${nameOf(path)} in ${folder}` : nameOf(path);
}
