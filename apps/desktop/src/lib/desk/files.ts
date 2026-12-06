import { get } from "svelte/store";
import { deskMetrics, importFiles } from "./state";
import { showToast } from "./ui";

const ACCEPT = [
  ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".bmp",
  ".csv", ".tsv", ".txt", ".md", ".json", ".js", ".mjs", ".ts", ".css", ".html", ".htm",
  ".xml", ".yaml", ".yml", ".sql", ".py", ".rs", ".sh",
].join(",");

export async function filesFromDrop(event: DragEvent): Promise<File[]> {
  return [...(event.dataTransfer?.files ?? [])];
}

export function chooseFiles(accept: string, multiple = false): Promise<File[]> {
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

export function pickFiles(mode: "open" | "desktop", point?: { x: number; y: number } | null) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = ACCEPT;
  input.style.display = "none";
  document.body.appendChild(input);
  input.addEventListener("cancel", () => input.remove(), { once: true });
  input.onchange = async () => {
    const files = [...(input.files ?? [])];
    input.remove();
    if (!files.length) return;
    const metrics = get(deskMetrics);
    const count = await importFiles(files, { mode, point, deskW: metrics.w, deskH: metrics.h });
    if (count) showToast(`${count} file${count === 1 ? "" : "s"} ${mode === "desktop" ? "added to the desktop" : "opened"}.`);
    else showToast("That file type is not supported in the browser yet.");
  };
  input.click();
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
  showToast("Saved a copy. The original stays untouched.");
}
