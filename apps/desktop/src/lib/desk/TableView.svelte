<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import { loadWorking, readDocText, saveWorking } from "./storage";
  import { showToast } from "./ui";
  import { openMenu } from "./menu";
  import { copySelection, cutSelection, pasteSelection, selectAllIn, undoIn, selectedText } from "./editing";

  export let doc: Doc;

  let rows: string[][] = [];
  let delimiter = doc.ext === "tsv" ? "\t" : ",";
  let loading = true;
  let error = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  function parse(text: string, sep: string): string[][] {
    const result: string[][] = [];
    let row: string[] = [];
    let field = "";
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (quoted) {
        if (char === '"') {
          if (text[index + 1] === '"') { field += '"'; index += 1; } else quoted = false;
        } else field += char;
      } else if (char === '"') quoted = true;
      else if (char === sep) { row.push(field); field = ""; }
      else if (char === "\n") { row.push(field); result.push(row); row = []; field = ""; }
      else if (char !== "\r") field += char;
    }
    if (field.length || row.length) { row.push(field); result.push(row); }
    return result.filter((item) => item.some((cell) => cell.trim() !== ""));
  }

  function toCsv(data: string[][], sep: string): string {
    return data.map((row) => row.map((cell) => {
      const value = String(cell ?? "");
      return value.includes(sep) || /["\n\r]/.test(value) || /^\s|\s$/.test(value)
        ? `"${value.replaceAll('"', '""')}"`
        : value;
    }).join(sep)).join("\r\n");
  }

  function queueSave() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void saveWorking({ docId: doc.id, kind: "table", rows, delimiter, updatedAt: Date.now() });
    }, 300);
  }

  function flushSave() {
    if (loading) return;
    clearTimeout(timer);
    void saveWorking({ docId: doc.id, kind: "table", rows, delimiter, updatedAt: Date.now() });
  }

  function updateCell(rowIndex: number, column: number, event: Event) {
    const target = event.currentTarget as HTMLElement;
    rows[rowIndex][column] = target.textContent ?? "";
    queueSave();
  }

  function cellMenu(cell: HTMLElement, rowIndex: number, column: number, x: number, y: number) {
    const columns = rows[0]?.length ?? 0;
    const insertRow = (at: number) => {
      rows.splice(at, 0, Array.from({ length: columns }, () => ""));
      rows = [...rows];
      queueSave();
    };
    const insertColumn = (at: number) => {
      rows = rows.map((row, index) => {
        const next = [...row];
        next.splice(at, 0, index === 0 ? `Column ${columns + 1}` : "");
        return next;
      });
      queueSave();
    };
    const removeRow = (at: number) => {
      if (rows.length <= 2) {
        showToast("A table needs at least one row.");
        return;
      }
      rows.splice(at, 1);
      rows = [...rows];
      queueSave();
    };
    const clipboard = (result: "ok" | "empty" | "blocked", action: string) => {
      if (result === "ok") showToast(action === "paste" ? "Pasted." : action === "cut" ? "Cut." : "Copied.");
      else if (result === "empty") showToast("Nothing is selected.");
      else showToast(action === "paste" ? "Paste is not available. Use your keyboard." : "The clipboard is not available.");
    };

    openMenu(x, y, [
      { label: "Undo", icon: "undo", shortcut: "⌘Z", action: () => undoIn(cell) },
      { separator: true },
      { label: "Cut", icon: "file", shortcut: "⌘X", action: () => void cutSelection(cell).then((result) => clipboard(result, "cut")) },
      { label: "Copy", icon: "file", shortcut: "⌘C", action: () => void (selectedText(cell) ? copySelection(cell).then((result) => clipboard(result, "copy")) : navigator.clipboard.writeText(cell.textContent ?? "").then(() => showToast("Copied.")).catch(() => showToast("The clipboard is not available."))) },
      { label: "Paste", icon: "file", shortcut: "⌘V", action: () => void pasteSelection(cell).then((result) => clipboard(result, "paste")) },
      { label: "Select all", icon: "check", shortcut: "⌘A", action: () => selectAllIn(cell) },
      { separator: true },
      { label: "Insert row above", icon: "plus", action: () => insertRow(rowIndex) },
      { label: "Insert row below", icon: "plus", action: () => insertRow(rowIndex + 1) },
      { label: "Insert column left", icon: "plus", action: () => insertColumn(column) },
      { label: "Insert column right", icon: "plus", action: () => insertColumn(column + 1) },
      { separator: true },
      { label: "Delete row", icon: "trash", danger: true, action: () => removeRow(rowIndex) },
      { label: "Export CSV", icon: "export", action: saveCopy },
    ]);
  }

  function cellKeydown(event: KeyboardEvent, cell: HTMLElement, rowIndex: number, column: number) {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    const rect = cell.getBoundingClientRect();
    cellMenu(cell, rowIndex, column, rect.left + Math.min(40, rect.width / 2), rect.top + rect.height - 4);
  }

  function saveCopy() {
    const blob = new Blob([toCsv(rows, delimiter)], { type: delimiter === "\t" ? "text/tab-separated-values" : "text/csv" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${doc.name.replace(/\.[^.]+$/, "")}-edited.${delimiter === "\t" ? "tsv" : "csv"}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast("Saved a copy. The original stays untouched.");
  }

  onMount(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushSave();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flushSave);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flushSave);
    };
  });

  onMount(async () => {
    try {
      const text = await readDocText(doc);
      const working = await loadWorking(doc.id);
      if (working?.kind === "table" && Array.isArray(working.rows)) {
        rows = working.rows;
        delimiter = working.delimiter ?? delimiter;
      } else {
        rows = parse(text, delimiter);
      }
    } catch (err) {
      error = err instanceof Error ? err.message : "This table could not be read.";
    } finally {
      loading = false;
    }
  });
</script>

<div class="desk-table">
  <div class="desk-workspace-tools">
    <span class="desk-sheet-tab">Sheet 1</span>
    <span class="desk-footer-right">
      <button type="button" class="btn-outline" onclick={saveCopy}>
        <svg class="ico" viewBox="0 0 256 256"><use href="#i-save"></use></svg>Save a copy
      </button>
    </span>
  </div>
  {#if loading}
    <p class="desk-empty">Reading the table…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <div class="desk-table-scroll">
      <table>
        <thead>
          <tr>
            <th class="rowno"></th>
            {#each rows[0] ?? [] as heading}<th>{heading}</th>{/each}
          </tr>
        </thead>
        <tbody>
          {#each rows.slice(1) as row, rowIndex}
            <tr>
              <td class="rowno">{rowIndex + 1}</td>
              {#each row as cell, column}
                <td
                  contenteditable="true"
                  spellcheck="false"
                  data-row={rowIndex + 1}
                  data-col={column}
                  oninput={(event) => updateCell(rowIndex + 1, column, event)}
                  oncontextmenu={(event) => { event.preventDefault(); event.stopPropagation(); cellMenu(event.currentTarget as HTMLElement, rowIndex + 1, column, event.clientX, event.clientY); }}
                  onkeydown={(event) => cellKeydown(event, event.currentTarget as HTMLElement, rowIndex + 1, column)}
                >{cell}</td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>

<footer class="desk-window-footer">
  <span>{Math.max(0, rows.length - 1)} rows · {(rows[0] ?? []).length} columns</span>
  <span>{delimiter === "\t" ? "TSV" : "CSV"}</span>
  <span>Local only</span>
  <span class="desk-footer-right">Saved</span>
</footer>
