<script lang="ts">
  import { onMount } from "svelte";
  import type { Doc } from "./types";
  import { loadWorking, readDocBytes, readDocText, saveWorking } from "./storage";
  import { showToast } from "./ui";
  import { openMenu } from "./menu";
  import { editMenuItems } from "./editMenu";
  import { copySelection, selectedText } from "./editing";
  import { readTable } from "./tableCore";
  import type { TableSheet } from "./tableCoreWasm";

  export let doc: Doc;

  const DELIMITED = doc.ext === "csv" || doc.ext === "tsv";
  let rows: string[][] = [];
  let sheets: TableSheet[] = [];
  let activeSheet = 0;
  let format = doc.ext.toUpperCase();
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

  function workingCopy() {
    if (sheets[activeSheet]) sheets[activeSheet] = { ...sheets[activeSheet], rows };
    return {
      docId: doc.id,
      kind: "table" as const,
      rows,
      delimiter,
      sheets,
      activeSheet,
      format,
      updatedAt: Date.now(),
    };
  }

  function queueSave() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void saveWorking(workingCopy());
    }, 300);
  }

  function flushSave() {
    if (loading) return;
    clearTimeout(timer);
    void saveWorking(workingCopy());
  }

  function switchSheet(index: number) {
    if (index === activeSheet || !sheets[index]) return;
    clearTimeout(timer);
    void saveWorking(workingCopy());
    activeSheet = index;
    rows = sheets[index].rows;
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
    const removeColumn = (at: number) => {
      if (columns <= 1) {
        showToast("A table needs at least one column.");
        return;
      }
      rows = rows.map((row) => row.filter((_, index) => index !== at));
      queueSave();
    };
    const copyCell = async () => {
      if (selectedText(cell)) return copySelection(cell);
      try {
        await navigator.clipboard.writeText(cell.textContent ?? "");
        return "ok" as const;
      } catch {
        return "blocked" as const;
      }
    };

    openMenu(x, y, editMenuItems(cell, {
      copy: copyCell,
      extra: [
        { label: "Insert row above", icon: "plus", action: () => insertRow(rowIndex) },
        { label: "Insert row below", icon: "plus", action: () => insertRow(rowIndex + 1) },
        { label: "Insert column left", icon: "plus", action: () => insertColumn(column) },
        { label: "Insert column right", icon: "plus", action: () => insertColumn(column + 1) },
        { separator: true },
        { label: "Delete row", icon: "trash", danger: true, action: () => removeRow(rowIndex) },
        { label: "Delete column", icon: "trash", danger: true, action: () => removeColumn(column) },
        { label: "Export CSV", icon: "export", action: saveCopy },
      ],
    }));
  }

  function cellKeydown(event: KeyboardEvent, cell: HTMLElement, rowIndex: number, column: number) {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = cell.getBoundingClientRect();
    cellMenu(cell, rowIndex, column, rect.left + Math.min(40, rect.width / 2), rect.top + rect.height - 4);
  }

  function saveCopy() {
    const sheet = sheets[activeSheet];
    const suffix = sheets.length > 1 && sheet ? `-${sheet.name.replace(/[^a-z0-9._-]+/gi, "-").toLowerCase()}` : "";
    const extension = delimiter === "\t" ? "tsv" : "csv";
    const blob = new Blob([toCsv(rows, delimiter)], { type: delimiter === "\t" ? "text/tab-separated-values" : "text/csv" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${doc.name.replace(/\.[^.]+$/, "")}${suffix}-edited.${extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast(sheets.length > 1 || !DELIMITED
      ? "Saved the active sheet as CSV. The original stays untouched."
      : "Saved a copy. The original stays untouched.");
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
      const working = await loadWorking(doc.id);
      if (working?.kind === "table" && Array.isArray(working.sheets) && working.sheets.length) {
        sheets = working.sheets;
        activeSheet = Math.min(Math.max(0, working.activeSheet ?? 0), sheets.length - 1);
        rows = sheets[activeSheet].rows;
        delimiter = working.delimiter ?? delimiter;
        format = working.format ?? format;
      } else if (working?.kind === "table" && Array.isArray(working.rows)) {
        rows = working.rows;
        delimiter = working.delimiter ?? delimiter;
        format = working.format ?? (delimiter === "\t" ? "TSV" : "CSV");
        sheets = [{ name: "Data", rows, truncated: false }];
      } else if (DELIMITED) {
        const text = await readDocText(doc);
        rows = parse(text, delimiter);
        sheets = [{ name: "Data", rows, truncated: false }];
        format = delimiter === "\t" ? "TSV" : "CSV";
      } else {
        const bytes = await readDocBytes(doc);
        const data = await readTable(bytes, doc.ext);
        sheets = data.sheets;
        activeSheet = 0;
        rows = sheets[0]?.rows ?? [];
        format = data.format;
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
    <span class="desk-sheet-tabs" aria-label="Sheets">
      {#each sheets as sheet, index}
        <button
          type="button"
          class="desk-sheet-tab"
          class:active={index === activeSheet}
          aria-pressed={index === activeSheet}
          onclick={() => switchSheet(index)}
        >{sheet.name}</button>
      {/each}
    </span>
    {#if sheets[activeSheet]?.truncated}
      <span class="desk-table-truncated">Preview limited to 200 rows × 30 columns</span>
    {/if}
    <span class="desk-footer-right">
      <button type="button" class="btn-outline" onclick={saveCopy}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-save"></use></svg>Save a copy
      </button>
    </span>
  </div>
  {#if loading}
    <p class="desk-empty">Reading the table…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="desk-table-scroll" role="region" aria-label="Table" tabindex="0">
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
  <span>{format}</span>
  <span>{sheets.length} {sheets.length === 1 ? "sheet" : "sheets"}</span>
  <span>Local only</span>
  <span class="desk-footer-right">Saved</span>
</footer>
