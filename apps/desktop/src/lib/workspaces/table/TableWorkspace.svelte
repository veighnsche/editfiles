<script lang="ts">
  import { onMount } from "svelte";
  import type {
    TableDoc,
    TableHost,
    TableSheet,
    TableWorking,
    WorkspaceMenuItem,
  } from "../contracts";
  import SheetGrid from "./SheetGrid.svelte";
  import { copyName } from "../../vocabulary";
  import SheetTabs from "./SheetTabs.svelte";

  export let doc: TableDoc;
  export let host: TableHost;
  export let showFooter = true;

  const DELIMITED = doc.ext === "csv" || doc.ext === "tsv";
  let rows: string[][] = [];
  let sheets: TableSheet[] = [];
  let activeSheet = 0;
  let format = doc.ext.toUpperCase();
  let delimiter = doc.ext === "tsv" ? "\t" : ",";
  let loading = true;
  let error = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  function toCsv(data: string[][], sep: string): string {
    return data.map((row) => row.map((cell) => {
      const value = String(cell ?? "");
      return value.includes(sep) || /["\n\r]/.test(value) || /^\s|\s$/.test(value)
        ? `"${value.replaceAll('"', '""')}"`
        : value;
    }).join(sep)).join("\r\n");
  }

  function workingCopy(): TableWorking {
    if (sheets[activeSheet]) sheets[activeSheet] = { ...sheets[activeSheet], rows };
    return { sheets, activeSheet, format, delimiter };
  }

  function queueSave() {
    host.noteChange?.(workingCopy());
    clearTimeout(timer);
    timer = setTimeout(() => {
      void host.saveWorking(workingCopy());
    }, 300);
  }

  function flushSave() {
    if (loading) return;
    clearTimeout(timer);
    void host.saveWorking(workingCopy());
  }

  function switchSheet(index: number) {
    if (index === activeSheet || !sheets[index]) return;
    clearTimeout(timer);
    void host.saveWorking(workingCopy());
    activeSheet = index;
    rows = sheets[index].rows;
  }

  function updateCellValue(rowIndex: number, column: number, value: string) {
    rows[rowIndex][column] = value;
    queueSave();
  }

  function cellMenu(cell: HTMLElement, rowIndex: number, column: number, x: number, y: number) {
    if (!host.showMenu) return;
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
        host.notify("A table needs at least one row.");
        return;
      }
      rows.splice(at, 1);
      rows = [...rows];
      queueSave();
    };
    const removeColumn = (at: number) => {
      if (columns <= 1) {
        host.notify("A table needs at least one column.");
        return;
      }
      rows = rows.map((row) => row.filter((_, index) => index !== at));
      queueSave();
    };
    const copyCell = async () => {
      const selected = document.getSelection()?.toString();
      try {
        await navigator.clipboard.writeText(selected || cell.textContent || "");
        host.notify("Copied.");
      } catch {
        host.notify("The browser blocked clipboard access.");
      }
    };

    const items: WorkspaceMenuItem[] = [
      { label: "Copy", icon: "file-text", action: () => void copyCell() },
      { separator: true },
      ...(rowIndex > 0
        ? [
            { label: "Insert row above", icon: "plus", action: () => insertRow(rowIndex) },
            { label: "Insert row below", icon: "plus", action: () => insertRow(rowIndex + 1) },
          ]
        : []),
      { label: "Insert column left", icon: "plus", action: () => insertColumn(column) },
      { label: "Insert column right", icon: "plus", action: () => insertColumn(column + 1) },
      { separator: true },
      ...(rowIndex > 0
        ? [{ label: "Delete row", icon: "trash", danger: true, action: () => removeRow(rowIndex) }]
        : []),
      { label: "Delete column", icon: "trash", danger: true, action: () => removeColumn(column) },
      { separator: true },
      { label: "Export as CSV…", icon: "export", action: () => void exportCsv() },
    ];
    host.showMenu(x, y, items);
  }

  function cellKeydown(event: KeyboardEvent, cell: HTMLElement, rowIndex: number, column: number) {
    if (!host.showMenu) return;
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = cell.getBoundingClientRect();
    cellMenu(cell, rowIndex, column, rect.left + Math.min(40, rect.width / 2), rect.top + rect.height - 4);
  }

  /** A sheet that was only partly loaded: the host merges edits with every unloaded row and column. */
  function partialSheet(): number | undefined {
    return sheets[activeSheet]?.truncated ? activeSheet : undefined;
  }

  /** Save: the host writes CSV and TSV back into the file; workbooks it can't write go to Export as CSV. */
  export async function save(): Promise<boolean> {
    if (loading || error) return false;
    if (!host.save) {
      await exportCsv();
      return false;
    }
    clearTimeout(timer);
    try {
      await host.saveWorking(workingCopy());
      return await host.save(rows, delimiter, partialSheet());
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The file could not be saved."));
      return false;
    }
  }

  /** Save a Copy: same format, with the edits. Workbooks have no writer, so this is CSV. */
  export async function saveCopy() {
    await exportCsv(copyName(doc.name, delimiter === "\t" ? "tsv" : "csv"));
  }

  /** Revert to Original: drop every edit and show the opened version again. */
  export async function revert() {
    clearTimeout(timer);
    try {
      await host.revert?.();
      const data = await host.readTable();
      sheets = data.sheets;
      activeSheet = Math.min(activeSheet, Math.max(0, sheets.length - 1));
      rows = sheets[activeSheet]?.rows ?? [];
      format = data.format;
      host.noteChange?.(workingCopy());
      await host.saveWorking(workingCopy());
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The original could not be restored."));
    }
  }

  /** Export as CSV: the active sheet, with every row and column. */
  export async function exportCsv(name?: string) {
    const sheet = sheets[activeSheet];
    const suffix = sheets.length > 1 && sheet ? ` ${sheet.name.replace(/[\\/:*?"<>|]+/g, "-")}` : "";
    const extension = delimiter === "\t" && DELIMITED ? "tsv" : "csv";
    const suggested = name ?? `${doc.name.replace(/\.[^.]+$/, "")}${suffix}.${extension}`;
    // A partly loaded sheet is exported in full: the host merges these edits with every
    // row and column of the source that the preview did not load.
    try {
      await host.exportCsv(rows, delimiter, suggested, partialSheet());
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The file could not be exported."));
    }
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
      const working = await host.loadWorking();
      if (working?.sheets?.length) {
        sheets = working.sheets;
        activeSheet = Math.min(Math.max(0, working.activeSheet ?? 0), sheets.length - 1);
        rows = sheets[activeSheet].rows;
        delimiter = working.delimiter ?? delimiter;
        format = working.format ?? format;
      } else {
        const data = await host.readTable();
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
    <SheetTabs {sheets} active={activeSheet} onSelect={switchSheet} compact />
    {#if sheets[activeSheet]?.truncated}
      <span class="desk-table-truncated">Showing the first 200 rows and 30 columns. Saving keeps every row and column.</span>
    {/if}
  </div>
  {#if loading}
    <p class="desk-empty">Reading the table…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <SheetGrid
      {rows}
      onCellInput={updateCellValue}
      onCellContextMenu={(event, rowIndex, column) =>
        cellMenu(event.currentTarget as HTMLElement, rowIndex, column, event.clientX, event.clientY)}
      onCellKeydown={(event, rowIndex, column) =>
        cellKeydown(event, event.currentTarget as HTMLElement, rowIndex, column)}
    />
  {/if}
</div>

{#if showFooter}
<footer class="desk-window-footer">
  <span>{Math.max(0, rows.length - 1)} rows · {(rows[0] ?? []).length} columns</span>
  <span>{format}</span>
  <span>{sheets.length} {sheets.length === 1 ? "sheet" : "sheets"}</span>
</footer>
{/if}

<style>
  .desk-table {
    flex: 1;
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    padding: 12px 16px 0;
    background: var(--bg-canvas);
  }
  .desk-workspace-tools {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: none;
    margin-bottom: 8px;
    color: var(--text-secondary);
    font-size: 12px;
  }
  .desk-table-truncated { color: var(--text-secondary); font-size: 11px; }
  .desk-empty { color: var(--text-secondary); font-size: 13px; }
</style>
