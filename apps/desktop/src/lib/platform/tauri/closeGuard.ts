// One close handler per native window.
//
// Tauri's `onCloseRequested` destroys the window after *each* listener that did not call
// `preventDefault()`, so two independent listeners cannot both guard a close. Every native
// guard (busy batch, unsaved edits) and every close-time cleanup (media working copies)
// goes through this module instead, which installs a single listener.

import { writable } from "svelte/store";

type Guard = () => boolean | Promise<boolean>;
type Cleanup = () => unknown;

const guards = new Set<Guard>();
const cleanups = new Set<Cleanup>();
const unsavedSources = new Set<string>();
let installing: Promise<void> | null = null;
let reportedUnsaved = false;

/** True while this window holds edits that are not in a file: drives "Edited" in the shell. */
export const unsavedState = writable(false);

async function invoke(command: string, args?: Record<string, unknown>) {
  try {
    const core = await import("@tauri-apps/api/core");
    await core.invoke(command, args);
  } catch {
    // Outside the desktop app there is nothing to report to.
  }
}

function install(): Promise<void> {
  if (!installing) {
    installing = (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        await getCurrentWindow().onCloseRequested(async (event) => {
          for (const guard of [...guards]) {
            let allow = false;
            try {
              allow = await guard();
            } catch {
              allow = false;
            }
            if (!allow) {
              event.preventDefault();
              void invoke("cancel_quit");
              return;
            }
          }
          for (const cleanup of [...cleanups]) {
            try {
              await cleanup();
            } catch {
              // Cleanup is best effort; never keep a window open because of it.
            }
          }
        });
      } catch {
        // The window API is unavailable outside the desktop app.
      }
    })();
  }
  return installing;
}

/** Run `guard` before this window closes; return false from it to keep the window open. */
export function addCloseGuard(guard: Guard): () => void {
  guards.add(guard);
  void install();
  return () => guards.delete(guard);
}

/** Run `cleanup` once the window is really closing (after every guard allowed it). */
export function onWindowClosing(cleanup: Cleanup): () => void {
  cleanups.add(cleanup);
  void install();
  return () => cleanups.delete(cleanup);
}

/**
 * Record whether a workspace in this window holds edits that are not in any file yet.
 * `source` separates workspaces that share a window.
 */
export function setUnsaved(source: string, unsaved: boolean) {
  if (unsaved) unsavedSources.add(source);
  else unsavedSources.delete(source);
  const now = unsavedSources.size > 0;
  if (now !== reportedUnsaved) {
    reportedUnsaved = now;
    unsavedState.set(now);
    void invoke("set_window_unsaved", { unsaved: now });
  }
  void install();
}

export function hasUnsaved(): boolean {
  return unsavedSources.size > 0;
}

let saveHandler: (() => Promise<boolean>) | null = null;

/** Register what Save does in this window, so the close prompt can offer it. */
export function setSaveHandler(handler: (() => Promise<boolean>) | null) {
  saveHandler = handler;
}

function clearUnsaved() {
  unsavedSources.clear();
  reportedUnsaved = false;
  unsavedState.set(false);
  void invoke("set_window_unsaved", { unsaved: false });
}

/**
 * Ask before closing a window with unsaved edits: Save, Don't Save or Cancel, as in any Mac
 * app. Resolves true when the window may close.
 */
export async function confirmDiscard(what = "this file"): Promise<boolean> {
  if (!hasUnsaved()) return true;
  const SAVE = "Save";
  const DONT_SAVE = "Don't Save";
  try {
    const { message } = await import("@tauri-apps/plugin-dialog");
    const choice = await message(`Do you want to save the changes you made to ${what}?`, {
      title: "Unsaved changes",
      kind: "warning",
      buttons: saveHandler
        ? { yes: SAVE, no: DONT_SAVE, cancel: "Cancel" }
        : { ok: DONT_SAVE, cancel: "Cancel" },
    });
    if (choice === DONT_SAVE) {
      clearUnsaved();
      return true;
    }
    if (choice === SAVE && saveHandler) {
      const saved = await saveHandler().catch(() => false);
      if (saved && !hasUnsaved()) return true;
    }
    return false;
  } catch {
    return window.confirm(`Your changes to ${what} have not been saved. Close and discard them?`);
  }
}
