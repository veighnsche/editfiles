import { get } from "svelte/store";
import { deskMetrics, importFiles, importSummary } from "./state";
import { showToast } from "./ui";
import { editedDocs } from "./edited";
import { ACCEPT_ATTRIBUTE } from "./fileTypes";

export function selectFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.accept = accept;
    input.style.display = "none";
    document.body.appendChild(input);
    const finish = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.onchange = () => finish([...(input.files ?? [])]);
    input.addEventListener("cancel", () => finish([]), { once: true });
    input.click();
  });
}

export async function pickFiles(mode: "open" | "desktop", point?: { x: number; y: number } | null) {
  const files = await selectFiles(ACCEPT_ATTRIBUTE, true);
  if (!files.length) return;
  const metrics = get(deskMetrics);
  const result = await importFiles(files, { mode, point, deskW: metrics.w, deskH: metrics.h });
  showToast(importSummary(result, mode));
}

export async function downloadOriginal(doc: import("./types").Doc): Promise<void> {
  const { readDocBlob } = await import("./storage");
  const blob = await readDocBlob(doc);
  if (!blob) {
    showToast("This file could not be read.");
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = doc.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  showToast(
    get(editedDocs).has(doc.id)
      ? `Downloaded the original ${doc.name}, without your edits.`
      : `Downloaded ${doc.name}.`,
  );
}
