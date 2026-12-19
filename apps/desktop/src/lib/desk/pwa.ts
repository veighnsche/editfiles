import { get, writable } from "svelte/store";
import { browser } from "$app/environment";
import { reportError, trackEvent } from "./telemetry";

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export const installPrompt = writable<InstallPromptEvent | null>(null);
export const installed = writable(false);
export const pwaReady = writable(false);

let started = false;

export function isDesktopHost(): boolean {
  if (typeof window === "undefined") return false;
  if ("__TAURI_INTERNALS__" in window) return true;
  if (location.protocol === "tauri:" || location.hostname === "tauri.localhost") return true;
  return /Tauri/i.test(navigator.userAgent);
}

export function isStandalone(): boolean {
  if (!browser) return false;
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function initPwa(): void {
  if (!browser || started || isDesktopHost() || import.meta.env.DEV) return;
  started = true;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt.set(event as InstallPromptEvent);
    trackEvent("pwa_install", "prompt_shown");
  });
  window.addEventListener("appinstalled", () => {
    installPrompt.set(null);
    installed.set(true);
    trackEvent("pwa_install", "installed");
  });
  if ("serviceWorker" in navigator) {
    const register = () => {
      void navigator.serviceWorker
        .register("/sw.js", { scope: "/", updateViaCache: "none" })
        .then((registration) => {
          pwaReady.set(true);
          void registration.update().catch((error: unknown) => {
            reportError(error, { subsystem: "sw", operation: "update" });
          });
        })
        .catch((error: unknown) => {
          pwaReady.set(false);
          reportError(error, { subsystem: "sw", operation: "register" });
        });
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  }
}

export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const event = get(installPrompt);
  if (!event) return "unavailable";
  await event.prompt();
  const choice = await event.userChoice;
  installPrompt.set(null);
  return choice.outcome;
}

export async function requestInstall(): Promise<string> {
  const result = await promptInstall();
  if (result === "accepted") {
    trackEvent("pwa_install", "accepted");
    return "Installing EditFiles.";
  }
  if (result === "dismissed") {
    trackEvent("pwa_install", "dismissed");
    return "Install was cancelled. You can keep using the web app.";
  }
  return "Use your browser’s install option, or add EditFiles from the browser menu.";
}
