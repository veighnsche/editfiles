import { get, writable } from "svelte/store";
import type { ToastAction } from "../workspaces/capabilities";

export interface Toast {
  message: string;
  actions: ToastAction[];
}

export const toast = writable<Toast | null>(null);
export const helpOpen = writable(false);
export const wallpaperOpen = writable(false);
export const commandOpen = writable(false);
/** The New chooser (Alt+N). */
export const newOpen = writable(false);

let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** Show a status message; `actions` (such as Open or Download) say what comes next. */
export function showToast(message: string, actions: ToastAction[] = []) {
  toast.set({ message, actions });
  scheduleToastHide(actions.length > 0);
}

/** Keep the toast up while the pointer or focus is on it; resume the timer after. */
export function holdToast(hold: boolean) {
  clearTimeout(toastTimer);
  const current = get(toast);
  if (!hold && current) scheduleToastHide(current.actions.length > 0);
}

export function runToastAction(action: ToastAction) {
  clearTimeout(toastTimer);
  toast.set(null);
  action.run();
}

function scheduleToastHide(hasActions: boolean) {
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.set(null), hasActions ? 8000 : 4000);
}

export function openHelp() {
  helpOpen.set(true);
}

export function closeHelp() {
  helpOpen.set(false);
}

export function openWallpaperPicker() {
  wallpaperOpen.set(true);
}

export function closeWallpaperPicker() {
  wallpaperOpen.set(false);
}
