export type ClipboardResult = "ok" | "empty" | "blocked";

export function selectedText(target: HTMLElement): string {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    return target.value.slice(target.selectionStart ?? 0, target.selectionEnd ?? 0);
  }
  return window.getSelection()?.toString() ?? "";
}

export async function copySelection(target: HTMLElement): Promise<ClipboardResult> {
  const text = selectedText(target);
  if (!text) return "empty";
  try {
    await navigator.clipboard.writeText(text);
    return "ok";
  } catch {
    return "blocked";
  }
}

export async function cutSelection(target: HTMLElement): Promise<ClipboardResult> {
  const result = await copySelection(target);
  if (result !== "ok") return result;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const start = target.selectionStart ?? 0;
    const end = target.selectionEnd ?? 0;
    target.setRangeText("", start, end, "end");
    target.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    document.execCommand("delete");
  }
  return "ok";
}

export async function pasteSelection(target: HTMLElement): Promise<ClipboardResult> {
  try {
    const text = await navigator.clipboard.readText();
    target.focus();
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      const start = target.selectionStart ?? 0;
      const end = target.selectionEnd ?? 0;
      target.setRangeText(text, start, end, "end");
      target.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      document.execCommand("insertText", false, text);
    }
    return "ok";
  } catch {
    return "blocked";
  }
}

export function selectAllIn(target: HTMLElement): void {
  target.focus();
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    target.select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(target);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export function undoIn(target: HTMLElement): void {
  target.focus();
  document.execCommand("undo");
}
