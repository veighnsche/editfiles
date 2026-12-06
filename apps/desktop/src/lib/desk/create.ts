// Making new things on the desk: Untitled files and Templates windows (docs/REDESIGN.md 3.1).

import { get } from "svelte/store";
import type { NewChoice } from "../newChoices";
import { addGeneratedDoc, deskMetrics, openDoc, openPage } from "./state";
import { newOpen, showToast } from "./ui";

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
    } catch {
      showToast("The new file could not be stored in this browser.");
    }
    return;
  }
  openPage("generator", w, h, { mode: choice });
}
