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
  import TransformPanel from "../TransformPanel.svelte";
  import InspectPanel from "./InspectPanel.svelte";
  import {
    initialSettings,
    needsPanel,
    transformById,
    CONVERT_EXTENSIONS,
    type ColumnStats,
    type CombinePreview,
    type PickedTable,
    type TableFormat,
    type TableOp,
    type TransformDef,
    type TransformSettings,
    type TransformSummary,
  } from "../transforms";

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
  // A transform can reach past the preview; its full result is kept by the host as the
  // sheet's `base`, so a step records that too.
  type Step = { rows: string[][]; label: string; sheet: number; base: string | null; truncated: boolean };
  let undoStack: Step[] = [];
  let redoStack: Step[] = [];

  function snapshot(data: string[][] = rows): string[][] {
    return data.map((row) => [...row]);
  }

  /** Record the sheet before a change named `label`, then apply it. */
  function stepHere(label: string, data: string[][] = snapshot()): Step {
    const sheet = sheets[activeSheet];
    return { rows: data, label, sheet: activeSheet, base: sheet?.base ?? null, truncated: sheet?.truncated ?? false };
  }

  function change(label: string, apply: () => void) {
    undoStack = [...undoStack.slice(-199), stepHere(label)];
    redoStack = [];
    apply();
    version += 1;
    queueSave();
  }

  function step(from: "undo" | "redo") {
    const stack = from === "undo" ? undoStack : redoStack;
    const entry = stack.at(-1);
    if (!entry) return;
    const here: Step = stepHere(entry.label);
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
    if (sheets[activeSheet]) sheets[activeSheet] = { ...sheets[activeSheet], rows, base: entry.base, truncated: entry.truncated };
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
    undoStack = [...undoStack.slice(-199), stepHere("Typing", previous)];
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
    const sort = (descending: boolean) => runTransform("sort-rows", { keys: [{ column, descending }] }, true);
    const items: WorkspaceMenuItem[] = [
      ...(cell ? [{ label: "Copy", icon: "copy", action: () => void copyCell() }, { separator: true }] : []),
      { label: "Sort A to Z", icon: "list", action: () => sort(false) },
      { label: "Sort Z to A", icon: "list", action: () => sort(true) },
      { label: "Filter Rows…", icon: "funnel", action: () => runTransform("filter-rows", { column, value: rowIndex >= (header ? 1 : 0) ? (rows[rowIndex]?.[column] ?? "") : "" }) },
      { label: "Split Column…", icon: "split", action: () => runTransform("split-column", { column }) },
      { label: "Change Case…", icon: "wand", action: () => runTransform("change-case", { column }) },
      ...(header ? [{ label: "Rename Column", icon: "tag", action: () => void grid?.focusCell(0, column) }] : []),
      { separator: true },
      ...(dataRow
        ? [
            { label: "Insert Row Above", icon: "plus", action: () => addRow(rowIndex) },
            { label: "Insert Row Below", icon: "plus", action: () => addRow(rowIndex + 1) },
          ]
        : []),
      { label: "Insert Column Left", icon: "plus", action: () => addColumn(column) },
      { label: "Insert Column Right", icon: "plus", action: () => addColumn(column + 1) },
      { separator: true },
      ...(dataRow ? [{ label: "Delete Row", icon: "trash", danger: true, action: () => removeRow(rowIndex) }] : []),
      { label: "Delete Column", icon: "trash", danger: true, action: () => removeColumn(column) },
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

  /** The full rows of the sheet's last transform, which stand in for the source. */
  function activeBase(): string | null {
    return sheets[activeSheet]?.base ?? null;
  }

  // ---- Transform (docs/REDESIGN.md 9) ----
  let panelDef: TransformDef | null = null;
  let panelSettings: TransformSettings = {};
  let panelAfter: string[][] | null = null;
  let panelSummary: TransformSummary | null = null;
  let panelBusy = false;
  let panelError = "";
  let previewRun = 0;

  /** Names for the panel's column pickers: the header row, or "Column A" without one. */
  function columnNames(data: string[][], hasHeader: boolean): string[] {
    return Array.from({ length: Math.max(1, ...data.map((row) => row.length)) }, (_, index) => {
      const name = hasHeader ? String(data[0]?.[index] ?? "").trim() : "";
      return name || `Column ${letter(index)}`;
    });
  }

  function letter(index: number): string {
    let name = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    return name;
  }

  const opFor = (def: TransformDef, settings: TransformSettings) => def.op!(settings, { header }) as TableOp;
  const stem = doc.name.replace(/\.[^.]+$/, "");
  const convertFor = (def: TransformDef, settings: TransformSettings) => def.convert!(settings, { header, title: doc.name });

  // ---- Convert to… and Inspect ----
  let panelText: string | null = null;
  let inspectOpen = false;
  let stats: ColumnStats[] | null = null;
  let statsError = "";

  const PREVIEW_ROWS = 20;
  const TEXT_FORMATS = new Set(["csv", "tsv", "csv-semicolon", "json", "markdown", "html", "sql"]);

  async function refreshConvertPreview(run: number) {
    if (!panelDef) return;
    const { format, options } = convertFor(panelDef, panelSettings);
    panelText = null;
    if (!TEXT_FORMATS.has(format) || !host.convertPreview) return;
    const sample = rows.slice(0, PREVIEW_ROWS + (header ? 1 : 0));
    const text = await host.convertPreview(sample, format as TableFormat, options);
    if (run !== previewRun) return;
    const lines = text.split("\n");
    panelText = lines.slice(0, 40).join("\n").slice(0, 4000) + (lines.length > 40 || text.length > 4000 ? "\n…" : "");
  }

  async function runConvert(def: TransformDef, settings: TransformSettings) {
    if (!host.convert) return;
    const { format, options } = convertFor(def, settings);
    const sheet = sheets[activeSheet];
    const suffix = sheets.length > 1 && sheet ? ` ${sheet.name.replace(/[\\/:*?"<>|]+/g, "-")}` : "";
    panelBusy = true;
    try {
      const done = await host.convert({
        sheet: activeSheet,
        rows: snapshot(),
        truncated: sheet?.truncated ?? false,
        base: sheet?.base ?? null,
        format,
        options,
        name: `${stem}${suffix}.${CONVERT_EXTENSIONS[format]}`,
      });
      if (done) panelDef = null;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The file could not be converted."));
    } finally {
      panelBusy = false;
    }
  }

  // ---- Combine: Append, Merge, Split (docs/REDESIGN.md 9.3) ----
  const pickedTables = new Map<string, PickedTable>();
  let panelCombined: CombinePreview | null = null;
  $: panelFiles = (Array.isArray(panelSettings.files) ? (panelSettings.files as string[]) : [])
    .flatMap((id) => (pickedTables.has(id) ? [pickedTables.get(id)!] : []));

  function combineRequest(def: TransformDef, settings: TransformSettings) {
    const sheet = sheets[activeSheet];
    return {
      sheet: activeSheet,
      rows: snapshot(),
      truncated: sheet?.truncated ?? false,
      base: sheet?.base ?? null,
      header,
      files: Array.isArray(settings.files) ? (settings.files as string[]) : [],
      op: def.combine!(settings),
    };
  }

  /** Append and Merge need another file before anything can be previewed. */
  const needsFiles = (def: TransformDef, settings: TransformSettings) =>
    !!def.settings?.some((setting) => setting.type === "files") && !(Array.isArray(settings.files) && settings.files.length);

  async function refreshCombinePreview(run: number) {
    if (!panelDef || !host.combinePreview) return;
    panelCombined = null;
    if (needsFiles(panelDef, panelSettings)) return;
    const preview = await host.combinePreview(combineRequest(panelDef, panelSettings));
    if (run !== previewRun) return;
    panelCombined = preview;
    panelSummary = { changed: preview.outputs.length, message: preview.message };
  }

  async function pickFiles(key: string, multiple: boolean) {
    if (!host.pickTables || !panelDef) return;
    const list = await host.pickTables(multiple);
    if (!list.length || !panelDef) return;
    for (const item of list) pickedTables.set(item.id, item);
    const current = Array.isArray(panelSettings[key]) ? (panelSettings[key] as string[]) : [];
    const ids = multiple ? [...current, ...list.map((item) => item.id).filter((id) => !current.includes(id))] : [list[0].id];
    const next: TransformSettings = { ...panelSettings, [key]: ids };
    if ("otherKey" in next) {
      // Merge: match the other file's column with the same name as this file's key column.
      const name = String(columnNames(rows, header)[Number(next.key) || 0] ?? "").trim().toLowerCase();
      const match = list[0].columns.findIndex((column) => String(column).trim().toLowerCase() === name);
      next.otherKey = Math.max(0, match);
    }
    panelSettings = next;
    void refreshPreview();
  }

  async function runCombine(def: TransformDef, settings: TransformSettings) {
    if (!host.combine) return;
    panelBusy = true;
    try {
      if (await host.combine(combineRequest(def, settings))) panelDef = null;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The files could not be written."));
    } finally {
      panelBusy = false;
    }
  }

  /** Inspect: stats for every column of the whole sheet. */
  async function openInspect() {
    if (!host.columnStats) {
      host.notify("Column stats are not available here yet.");
      return;
    }
    panelDef = null;
    inspectOpen = true;
    stats = null;
    statsError = "";
    const sheet = sheets[activeSheet];
    try {
      stats = await host.columnStats({
        sheet: activeSheet,
        rows: snapshot(),
        truncated: sheet?.truncated ?? false,
        base: sheet?.base ?? null,
        header,
        // A sheet with semicolons between values writes "3,5" for three and a half.
        decimalComma: delimiter === ";",
      });
    } catch (err) {
      statsError = err instanceof Error ? err.message : String(err);
    }
  }

  function transformRequest(op: TableOp, dryRun: boolean) {
    const sheet = sheets[activeSheet];
    return { sheet: activeSheet, rows: snapshot(), truncated: sheet?.truncated ?? false, base: sheet?.base ?? null, op, dryRun };
  }

  /**
   * Run a Transform menu item: at once, or after its panel when it has settings. `preset`
   * fills settings from where it was asked for (the column right-clicked); `direct` skips
   * the panel, as Sort A to Z does.
   */
  export function runTransform(id: string, preset: TransformSettings = {}, direct = false) {
    const def = transformById(id);
    if (!def || def.kind !== "table" || loading || error) return;
    if (!host.transform || (def.mode === "combine" && !host.combine)) {
      host.notify("Transforms are not available here yet.");
      return;
    }
    commitActiveCell();
    if (def.mode === "inspect") {
      void openInspect();
      return;
    }
    inspectOpen = false;
    if (needsPanel(def) && !direct) {
      panelDef = def;
      panelSettings = initialSettings(def, preset);
      panelAfter = null;
      panelCombined = null;
      void refreshPreview();
    } else {
      void applyTransform(def, initialSettings(def, preset));
    }
  }

  async function refreshPreview() {
    if (!panelDef || !host.transform) return;
    const run = (previewRun += 1);
    panelBusy = true;
    panelError = "";
    panelSummary = null;
    try {
      if (panelDef.mode === "convert") {
        await refreshConvertPreview(run);
        return;
      }
      if (panelDef.mode === "combine") {
        await refreshCombinePreview(run);
        return;
      }
      const result = await host.transform(transformRequest(opFor(panelDef, panelSettings), true));
      if (run !== previewRun) return;
      panelAfter = result.rows;
      panelSummary = result.summary;
    } catch (err) {
      if (run === previewRun) panelError = err instanceof Error ? err.message : String(err);
    } finally {
      if (run === previewRun) panelBusy = false;
    }
  }

  async function applyTransform(def: TransformDef, settings: TransformSettings) {
    if (def.mode === "convert") return runConvert(def, settings);
    if (def.mode === "combine") return runCombine(def, settings);
    if (await applyOp(opFor(def, settings), def.undo)) panelDef = null;
  }

  /** Run one op on the whole sheet as one Undo step named `label`. True when it changed something. */
  async function applyOp(op: TableOp, label: string): Promise<boolean> {
    if (!host.transform) return false;
    panelBusy = true;
    try {
      const result = await host.transform(transformRequest(op, false));
      if (result.summary.changed === 0) {
        host.notify(`${result.summary.message}.`);
        return false;
      }
      change(label, () => {
        rows = result.rows;
        sheets[activeSheet] = { ...sheets[activeSheet], rows, truncated: result.truncated, base: result.base };
      });
      if (op.kind !== "move-column") host.notify(`${result.summary.message}.`);
      return true;
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The transform could not run."));
      return false;
    } finally {
      panelBusy = false;
    }
  }

  /** Dragging a header moves its column, through every row of the sheet. */
  function moveColumn(from: number, to: number) {
    if (from === to || loading || error || !host.transform) return;
    commitActiveCell();
    void applyOp({ kind: "move-column", from, to }, "Move Column");
  }

  /** Save: the host writes CSV and TSV back into the file; workbooks it can't write go to Export as CSV. */
  export async function save(): Promise<boolean> {
    if (loading || error) return false;
    if (!host.save) {
      await exportCsv();
      return false;
    }
    clearTimeout(timer);
    if (!DELIMITED && host.saveWorkbook) return saveWorkbook();
    try {
      await host.saveWorking(workingCopy());
      return await host.save(rows, delimiter, partialSheet(), activeBase());
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The file could not be saved."));
      return false;
    }
  }

  const WORKBOOK_WARNING_KEY = "editfiles.workbook-save-warned";
  const WORKBOOK_WARNING =
    "Saving keeps the values and sheets. Formulas, formatting and charts are not kept. " +
    "Revert to Original still brings back the file as it was opened.";

  /** Save a workbook as values-only XLSX, after a warning shown once (docs/REDESIGN.md 9.3). */
  async function saveWorkbook(): Promise<boolean> {
    if (!host.saveWorkbook) return false;
    let warned = false;
    try {
      warned = localStorage.getItem(WORKBOOK_WARNING_KEY) === "1";
    } catch {
      // Storage can be blocked; then the warning shows each time.
    }
    if (!warned) {
      const ok = host.ask ? await host.ask(WORKBOOK_WARNING, "Save as XLSX") : true;
      if (!ok) return false;
      try {
        localStorage.setItem(WORKBOOK_WARNING_KEY, "1");
      } catch {
        // See above.
      }
    }
    try {
      await host.saveWorking(workingCopy());
      return await host.saveWorkbook(
        sheets.map((sheet, index) => ({
          name: sheet.name,
          rows: index === activeSheet ? rows : sheet.rows,
          sheet: sheet.truncated ? index : undefined,
          base: sheet.base ?? null,
        })),
        { header, typed: true, table_name: "", create_table: false, title: "" },
      );
    } catch (err) {
      host.notify(err instanceof Error ? err.message : String(err || "The workbook could not be saved."));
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
      panelDef = null;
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
      await host.exportCsv(rows, delimiter, suggested, partialSheet(), activeBase());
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
        base: sheet.base ?? null,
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

<div class="desk-table-shell">
<div class="desk-table">
  <div class="desk-workspace-tools">
    <SheetTabs {sheets} active={activeSheet} onSelect={switchSheet} compact />
    <label class="desk-table-header"><input type="checkbox" bind:checked={header} onchange={() => (version += 1)} /> First row is a header</label>
    {#if sheets[activeSheet]?.truncated}
      <span class="desk-table-truncated">Showing the first 200 rows and 30 columns. Saving keeps every row and column.</span>
    {/if}
    <span class="desk-table-actions">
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
      onMoveColumn={host.transform ? moveColumn : null}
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
{#if panelDef}
  <TransformPanel
    def={panelDef}
    settings={panelSettings}
    before={rows}
    after={panelAfter}
    columns={columnNames(rows, header)}
    previewText={panelText}
    files={panelFiles}
    combined={panelCombined}
    onPickFiles={(key, multiple) => void pickFiles(key, multiple)}
    summary={panelSummary}
    busy={panelBusy}
    error={panelError}
    scope={sheets[activeSheet]?.truncated ? "every row of this sheet, not just the rows shown" : "this sheet"}
    onChange={(next) => { panelSettings = next; void refreshPreview(); }}
    onRun={() => panelDef && void applyTransform(panelDef, panelSettings)}
    onClose={() => (panelDef = null)}
  />
{:else if inspectOpen}
  <InspectPanel
    {stats}
    error={statsError}
    scope={sheets[activeSheet]?.truncated ? "every row of this sheet, not just the rows shown" : "this sheet"}
    onEmpty={(column) => runTransform("filter-rows", { column, test: "is-empty", keep: "keep" })}
    onRefresh={() => void openInspect()}
    onClose={() => (inspectOpen = false)}
  />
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
  .desk-table-shell { flex: 1; height: 100%; min-height: 0; display: flex; }
  .desk-table {
    flex: 1;
    min-width: 0;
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
  .desk-table-actions {
    margin-left: auto;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    align-items: center;
    gap: 8px;
  }
  .desk-table-actions button,
  .desk-table-find button {
    height: 28px;
    padding: 0 10px;
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: 12px;
    white-space: nowrap;
    cursor: pointer;
  }
  .desk-table-actions button:disabled,
  .desk-table-find button:disabled {
    border-color: var(--border-subtle);
    background: transparent;
    color: var(--text-secondary);
    cursor: default;
  }
  .desk-table-header { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  .desk-table-find {
    display: flex;
    align-items: center;
    gap: 8px;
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
  .desk-table-grid { flex: 1; min-height: 0; display: flex; flex-direction: column; margin-bottom: 16px; }
  .desk-empty { color: var(--text-secondary); font-size: 13px; }
</style>
