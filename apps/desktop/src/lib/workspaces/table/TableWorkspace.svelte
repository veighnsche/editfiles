<script lang="ts">
  import { onMount, tick } from "svelte";
  import type {
    TableDoc,
    TableHost,
    TableSheet,
    TableWorking,
    WorkspaceMenuItem,
  } from "../contracts";
  import SheetGrid from "./SheetGrid.svelte";
  import { copyName, undoLabel } from "../../vocabulary";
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
  let grid: { focusCell: (row: number, column: number) => Promise<void> } | undefined;
  /** False when the first row holds data, not column names. */
  let header = true;
  let version = 0;

  // ---- Undo and Redo: each entry is the whole sheet before one change ----
  type Step = { rows: string[][]; label: string; sheet: number };
  let undoStack: Step[] = [];
  let redoStack: Step[] = [];

  function snapshot(data: string[][] = rows): string[][] {
    return data.map((row) => [...row]);
  }

  /** Record the sheet before a change named `label`, then apply it. */
  function change(label: string, apply: () => void) {
    undoStack = [...undoStack.slice(-199), { rows: snapshot(), label, sheet: activeSheet }];
    redoStack = [];
    apply();
    version += 1;
    queueSave();
  }

  function step(from: "undo" | "redo") {
    const stack = from === "undo" ? undoStack : redoStack;
    const entry = stack.at(-1);
    if (!entry) return;
    const here: Step = { rows: snapshot(), label: entry.label, sheet: activeSheet };
    if (from === "undo") {
      undoStack = undoStack.slice(0, -1);
      redoStack = [...redoStack, here];
    } else {
      redoStack = redoStack.slice(0, -1);
      undoStack = [...undoStack, here];
    }
    if (entry.sheet !== activeSheet && sheets[entry.sheet]) {
      if (sheets[activeSheet]) sheets[activeSheet] = { ...sheets[activeSheet], rows };
      activeSheet = entry.sheet;
    }
    rows = entry.rows;
    version += 1;
    queueSave();
  }

  /** Finish the cell being typed in first, so its edit is its own Undo step. */
  function commitActiveCell() {
    const active = document.activeElement as HTMLElement | null;
    if (active?.isContentEditable) active.blur();
  }
  export function undo() {
    commitActiveCell();
    step("undo");
  }
  export function redo() {
    commitActiveCell();
    step("redo");
  }
  export function historyLabels(): { undo: string | null; redo: string | null } {
    return { undo: undoStack.at(-1)?.label ?? null, redo: redoStack.at(-1)?.label ?? null };
  }

  /** A cell's edit finished: one Undo step that puts the old value back. */
  function commitCell(rowIndex: number, column: number, before: string) {
    const previous = snapshot();
    previous[rowIndex][column] = before;
    undoStack = [...undoStack.slice(-199), { rows: previous, label: "Typing", sheet: activeSheet }];
    redoStack = [];
  }

  // ---- Find ----
  let findOpen = false;
  let findQuery = "";
  let findInput: HTMLInputElement | undefined;
  let findIndex = 0;
  $: findList = findQuery.trim() ? matchesFor(rows, findQuery.trim().toLowerCase(), version) : [];
  $: matchSet = new Set(findList);
  $: activeMatch = findList[findIndex] ?? "";

  function matchesFor(data: string[][], needle: string, _version: number): string[] {
    const found: string[] = [];
    data.forEach((row, r) => row.forEach((cell, c) => {
      if (String(cell ?? "").toLowerCase().includes(needle)) found.push(`${r}:${c}`);
    }));
    return found;
  }

  export async function find() {
    findOpen = true;
    await tick();
    findInput?.focus();
    findInput?.select();
  }

  function stepFind(delta: number) {
    if (!findList.length) return;
    findIndex = (findIndex + delta + findList.length) % findList.length;
    const [r, c] = findList[findIndex].split(":").map(Number);
    document.querySelector(`.desk-table [data-r="${r}"][data-c="${c}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function findKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      findOpen = false;
      findQuery = "";
    } else if (event.key === "Enter") {
      event.preventDefault();
      stepFind(event.shiftKey ? -1 : 1);
    }
  }

  // ---- Rows, columns and sorting ----
  function columnCount(): number {
    return Math.max(1, ...rows.map((row) => row.length));
  }

  function addRow(at = rows.length) {
    change("Add Row", () => {
      rows.splice(at, 0, Array.from({ length: columnCount() }, () => ""));
      rows = [...rows];
    });
    void grid?.focusCell(at, 0);
  }

  function addColumn(at = columnCount()) {
    const count = columnCount();
    change("Add Column", () => {
      rows = rows.map((row, index) => {
        const next = [...row];
        while (next.length < count) next.push("");
        next.splice(at, 0, index === 0 && header ? `Column ${count + 1}` : "");
        return next;
      });
    });
    void grid?.focusCell(header ? 0 : 0, at);
  }

  function sortBy(column: number, direction: 1 | -1) {
    change(direction === 1 ? "Sort A to Z" : "Sort Z to A", () => {
      const head = header ? rows.slice(0, 1) : [];
      const body = header ? rows.slice(1) : [...rows];
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
      body.sort((a, b) => {
        const left = String(a[column] ?? "");
        const right = String(b[column] ?? "");
        // Empty cells stay at the bottom in both directions.
        if (!left && right) return 1;
        if (left && !right) return -1;
        return collator.compare(left, right) * direction;
      });
      rows = [...head, ...body];
    });
  }

  function gridKeydown(event: KeyboardEvent) {
    const mod = event.metaKey || event.ctrlKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === "z" || key === "y") {
      event.preventDefault();
      if (key === "y" || event.shiftKey) redo();
      else undo();
    } else if (key === "f") {
      event.preventDefault();
      void find();
    }
  }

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
    version += 1;
  }

  function updateCellValue(rowIndex: number, column: number, value: string) {
    rows[rowIndex][column] = value;
    queueSave();
  }

  function cellMenu(cell: HTMLElement | null, rowIndex: number, column: number, x: number, y: number) {
    if (!host.showMenu) return;
    const columns = columnCount();
    const removeRow = (at: number) => {
      if (rows.length <= (header ? 2 : 1)) {
        host.notify("A table needs at least one row.");
        return;
      }
      change("Delete Row", () => {
        rows.splice(at, 1);
        rows = [...rows];
      });
    };
    const removeColumn = (at: number) => {
      if (columns <= 1) {
        host.notify("A table needs at least one column.");
        return;
      }
      change("Delete Column", () => {
        rows = rows.map((row) => row.filter((_, index) => index !== at));
      });
    };
    const copyCell = async () => {
      const selected = document.getSelection()?.toString();
      try {
        await navigator.clipboard.writeText(selected || cell?.textContent || "");
        host.notify("Copied.");
      } catch {
        host.notify("The browser blocked clipboard access.");
      }
    };
    const dataRow = rowIndex >= (header ? 1 : 0);
    const items: WorkspaceMenuItem[] = [
      ...(cell ? [{ label: "Copy", icon: "copy", action: () => void copyCell() }, { separator: true }] : []),
      { label: "Sort A to Z", icon: "list", action: () => sortBy(column, 1) },
      { label: "Sort Z to A", icon: "list", action: () => sortBy(column, -1) },
      { separator: true },
      ...(dataRow
        ? [
            { label: "Insert row above", icon: "plus", action: () => addRow(rowIndex) },
            { label: "Insert row below", icon: "plus", action: () => addRow(rowIndex + 1) },
          ]
        : []),
      { label: "Insert column left", icon: "plus", action: () => addColumn(column) },
      { label: "Insert column right", icon: "plus", action: () => addColumn(column + 1) },
      { separator: true },
      ...(dataRow ? [{ label: "Delete row", icon: "trash", danger: true, action: () => removeRow(rowIndex) }] : []),
      { label: "Delete column", icon: "trash", danger: true, action: () => removeColumn(column) },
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
      undoStack = [];
      redoStack = [];
      version += 1;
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

  /** Export every sheet as CSV, one file each. */
  export async function exportAllCsv() {
    if (!host.exportAllCsv || sheets.length < 2) return exportCsv();
    if (sheets[activeSheet]) sheets[activeSheet] = { ...sheets[activeSheet], rows };
    const stem = doc.name.replace(/\.[^.]+$/, "");
    try {
      await host.exportAllCsv(sheets.map((sheet, index) => ({
        name: `${stem} ${sheet.name.replace(/[\\/:*?"<>|]+/g, "-")}.csv`,
        rows: sheet.rows,
        sheet: sheet.truncated ? index : undefined,
      })));
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The sheets could not be exported."));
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
    <span class="desk-table-actions">
      <label class="desk-table-header"><input type="checkbox" bind:checked={header} onchange={() => (version += 1)} /> First row is a header</label>
      <button type="button" disabled={!undoStack.length} onclick={() => step("undo")} title="⌘Z">{undoLabel("undo", undoStack.at(-1)?.label)}</button>
      <button type="button" disabled={!redoStack.length} onclick={() => step("redo")} title="⇧⌘Z">{undoLabel("redo", redoStack.at(-1)?.label)}</button>
      <button type="button" onclick={() => void find()} title="⌘F">Find…</button>
      {#if sheets.length > 1 && host.exportAllCsv}
        <button type="button" onclick={() => void exportAllCsv()} title="One CSV file for each sheet">Export All Sheets…</button>
      {/if}
    </span>
  </div>
  {#if findOpen}
    <div class="desk-table-find">
      <input
        bind:this={findInput}
        bind:value={findQuery}
        type="search"
        placeholder="Find in this sheet"
        aria-label="Find in this sheet"
        oninput={() => (findIndex = 0)}
        onkeydown={findKeydown}
      />
      <span aria-live="polite">{findList.length ? `${findIndex + 1} of ${findList.length}` : findQuery.trim() ? "No matches" : ""}</span>
      <button type="button" aria-label="Previous match" disabled={!findList.length} onclick={() => stepFind(-1)}>↑</button>
      <button type="button" aria-label="Next match" disabled={!findList.length} onclick={() => stepFind(1)}>↓</button>
      <button type="button" aria-label="Close find" onclick={() => { findOpen = false; findQuery = ""; }}>×</button>
    </div>
  {/if}
  {#if loading}
    <p class="desk-empty">Reading the table…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="desk-table-grid" onkeydown={gridKeydown}>
    <SheetGrid
      bind:this={grid}
      {rows}
      {header}
      {version}
      matches={matchSet}
      {activeMatch}
      onAddRow={() => addRow()}
      onAddColumn={() => addColumn()}
      onCellCommit={(rowIndex, column, before) => commitCell(rowIndex, column, before)}
      onCellInput={updateCellValue}
      onCellContextMenu={(event, rowIndex, column) =>
        cellMenu(rowIndex < 0 ? null : (event.currentTarget as HTMLElement), Math.max(rowIndex, 0), column, event.clientX, event.clientY)}
      onCellKeydown={(event, rowIndex, column) =>
        cellKeydown(event, event.currentTarget as HTMLElement, rowIndex, column)}
    />
    </div>
  {/if}
</div>

{#if showFooter}
<footer class="desk-window-footer">
  <span>{Math.max(0, rows.length - (header ? 1 : 0))} rows · {(rows[0] ?? []).length} columns</span>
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
  .desk-table-actions { margin-left: auto; display: flex; align-items: center; gap: 6px; }
  .desk-table-actions button,
  .desk-table-find button {
    height: 26px;
    padding: 0 8px;
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .desk-table-actions button:disabled,
  .desk-table-find button:disabled { opacity: 0.45; cursor: default; }
  .desk-table-header { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  .desk-table-find {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
    font-size: 12px;
    color: var(--text-secondary);
  }
  .desk-table-find input {
    flex: 1;
    height: 28px;
    padding: 0 8px;
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
  }
  .desk-table-grid { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .desk-empty { color: var(--text-secondary); font-size: 13px; }
</style>
