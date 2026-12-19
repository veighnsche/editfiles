// Making new things on the desk: Untitled files and Templates windows (docs/REDESIGN.md 3.1).

import { get } from "svelte/store";
import type { NewChoice } from "../newChoices";
import { addGeneratedDoc, deskMetrics, openDoc, openPage } from "./state";
import { newOpen, showToast } from "./ui";
import { reportError, trackEvent } from "./telemetry";
import { detectClipboardTextFormat } from "../workspaces/text/textFormat";

/** Open the New chooser. */
export function openNewChooser() {
  newOpen.set(true);
}

/**
 * Make what the chooser picked. A blank text document or spreadsheet becomes "Untitled.txt"
 * (then "Untitled 2.txt") in Files and opens; a template opens its own Templates window.
 */
export async function createNew(choice: NewChoice): Promise<void> {
  const { w, h } = get(deskMetrics);
  if (choice === "text" || choice === "spreadsheet") {
    const text = choice === "text";
    try {
      const doc = await addGeneratedDoc(
        text ? "Untitled.txt" : "Untitled.csv",
        new Blob([text ? "" : ",,\n,,\n,,\n"], { type: text ? "text/plain" : "text/csv" }),
        text ? "text" : "table",
        text ? "txt" : "csv",
      );
      openDoc(doc.id, w, h);
      trackEvent("file_create", choice);
    } catch (error) {
      reportError(error, { subsystem: "storage", operation: "create_new", kind: text ? "text" : "table" });
      showToast("The new file could not be stored in this browser.");
    }
    return;
  }
  trackEvent("file_create", choice);
  openPage("generator", w, h, { mode: choice });
}

/** Open whatever image or text is currently on the clipboard as a new document on the desk. */
export async function createFromClipboard(): Promise<void> {
  const { w, h } = get(deskMetrics);
  try {
    if (typeof navigator.clipboard?.read === "function") {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imageType = item.types.find((type) => type.startsWith("image/"));
          if (imageType) {
            const blob = await item.getType(imageType);
            const ext = imageType === "image/jpeg" ? "jpg" : imageType.split("/")[1]?.split("+")[0] || "png";
            const doc = await addGeneratedDoc(`Clipboard.${ext}`, blob, "image", ext);
            openDoc(doc.id, w, h);
            trackEvent("file_create", "clipboard-image");
            return;
          }
        }
      } catch {
        // Fall through to readText when clipboard.read is unavailable or denied for rich items.
      }
    }
    const text = await navigator.clipboard.readText();
    if (!text) {
      showToast("The clipboard is empty.");
      return;
    }
    const detected = detectClipboardTextFormat(text);
    const doc = await addGeneratedDoc(
      detected.name,
      new Blob([text], { type: "text/plain" }),
      "text",
      detected.ext,
    );
    openDoc(doc.id, w, h);
    trackEvent("file_create", `clipboard-${detected.ext}`);
  } catch {
    showToast("The clipboard could not be read here.");
  }
}
