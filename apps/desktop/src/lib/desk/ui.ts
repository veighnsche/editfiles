import { writable } from "svelte/store";

export const toast = writable<string | null>(null);
export const helpOpen = writable(false);
export const wallpaperOpen = writable(false);
export const commandOpen = writable(false);

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function showToast(message: string) {
  toast.set(message);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.set(null), 2800);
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
