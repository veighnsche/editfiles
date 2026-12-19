<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import type {
    TableData,
    TableDoc,
    TableHost,
    TableSheet,
    TableWorking,
    WorkspaceMenuItem,
  } from "../contracts";
  import SheetGrid from "./SheetGrid.svelte";
  import VirtualSheetGrid from "./VirtualSheetGrid.svelte";
  import { ACTIONS, copyName } from "../../vocabulary";
  import SheetTabs from "./SheetTabs.svelte";
  import TransformPanel from "../TransformPanel.svelte";
  import FindBar from "../FindBar.svelte";
  import InspectPanel from "./InspectPanel.svelte";
  import JobStatus from "../JobStatus.svelte";
  import { cancelledMessage, tooLargeForOperation, type LimitHost } from "../../limits";
  import { isJobCancelled, type JobProgress } from "../jobs";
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
  let grid: { focusCell: (row: number, column: number) => Promise<void>; goToRow?: (row: number) => void } | undefined;
  /** False when the first row holds data, not column names. */
  let header = true;
  let version = 0;

  // ---- Large tables (docs/LARGE_FILES_PLAN.md 3.5) ----
  // A table whose index holds more rows or columns than the preview opens in pages: the
  // grid shows a window, edits live in a patch map, and Save streams the source with the
  // patch applied. Everything below the small-table path stays exactly as it was.
  const WHOLE_TABLE = new Set(["sort-rows", "filter-rows", "remove-duplicate-rows"]);
  const limitHost: LimitHost = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window ? "native" : "web";
  const WHOLE_TABLE_REASON = tooLargeForOperation({ operation: "table.transform", host: limitHost });
  const NEEDS_EVERY_ROW = "This transform needs every row, so it works on tables that open at once.";
  let large = false;
  /** Every row of the sheet, including the header row when there is one. */
  let totalRows = 0;
  let totalColumns = 0;
  /** The first rows the host showed; the grid draws them before page 0 fills in. */
  let largeSeed: string[][] = [];
  /** Bumped when a whole-table job or Revert replaces the session. */
  let largeSession = 0;
  let patch: Record<string, string> = {};
  let patchVersion = 0;
  /** Edits from a preview working copy, carried into the paged session. */
  let carriedPatch: Record<string, string> = {};
  type PatchStep = { row: number; column: number; before: string; after: string };
  let patchUndo: PatchStep[] = [];
  let patchRedo: PatchStep[] = [];
  let duckNote = "";
  /** A whole-table result lives in the session until Save writes it; Export waits for that. */
  let sessionChanged = false;
  let goOpen = false;
  let goValue = "";
  let goInput: HTMLInputElement | undefined;

  // ---- One job at a time: opening a large table, a whole-table transform, a save ----
  let jobActive = false;
  let jobCancellable = false;
  let jobLabel = "";
  let jobDone = 0;
  let jobTotal: number | undefined = undefined;
  let jobController: AbortController | null = null;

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
    if (large) {
      undoPatch();
      return;
    }
    step("undo");
  }
  export function redo() {
    commitActiveCell();
    if (large) {
      redoPatch();
      return;
    }
    step("redo");
  }
  export function historyLabels(): { undo: string | null; redo: string | null } {
    if (large) return { undo: patchUndo.length ? "Typing" : null, redo: patchRedo.length ? "Typing" : null };
    return { undo: undoStack.at(-1)?.label ?? null, redo: redoStack.at(-1)?.label ?? null };
  }

  /** A cell's edit finished: one Undo step that puts the old value back. */
  function commitCell(rowIndex: number, column: number, before: string) {
    if (large) {
      commitPatchCell(rowIndex, column, before);
      return;
    }
    const previous = snapshot();
    previous[rowIndex][column] = before;
    undoStack = [...undoStack.slice(-199), stepHere("Typing", previous)];
    redoStack = [];
  }

  // ---- Large-table edits: a patch map, with its own small Undo ----
  function commitPatchCell(rowIndex: number, column: number, before: string) {
    const key = `${rowIndex}:${column}`;
    const after = patch[key] ?? "";
    if (after === before) return;
    patchUndo = [...patchUndo.slice(-199), { row: rowIndex, column, before, after }];
    patchRedo = [];
  }

  function setPatchCell(rowIndex: number, column: number, value: string) {
    patch = { ...patch, [`${rowIndex}:${column}`]: value };
    patchVersion += 1;
    host.noteChange?.(largeWorkingCopy());
  }

  function undoPatch() {
    const step = patchUndo.at(-1);
    if (!step) return;
    patchUndo = patchUndo.slice(0, -1);
    patchRedo = [...patchRedo, step];
    patch = { ...patch, [`${step.row}:${step.column}`]: step.before };
    patchVersion += 1;
    host.noteChange?.(largeWorkingCopy());
    void grid?.focusCell(step.row, step.column);
  }

  function redoPatch() {
    const step = patchRedo.at(-1);
    if (!step) return;
    patchRedo = patchRedo.slice(0, -1);
    patchUndo = [...patchUndo, step];
    patch = { ...patch, [`${step.row}:${step.column}`]: step.after };
    patchVersion += 1;
    host.noteChange?.(largeWorkingCopy());
    void grid?.focusCell(step.row, step.column);
  }

  /** A working copy that tells the host the patch is unsaved without sending every row. */
  function largeWorkingCopy(): TableWorking {
    const sheet = sheets[activeSheet];
    const edited = Object.keys(patch).length > 0;
    return {
      sheets: [{
        name: sheet?.name ?? "Data",
        rows: sheet?.rows ?? [],
        truncated: true,
        rowCount: totalRows,
        columnCount: totalColumns,
        base: edited ? `patch-${patchVersion}` : (sheet?.base ?? null),
      }],
      activeSheet,
      format,
      delimiter,
    };
  }

  // ---- Job line: label, bar and Cancel (docs/LARGE_FILES_PLAN.md 4.2) ----
  function startJob(label: string, cancellable = true): AbortController {
    const controller = new AbortController();
    jobController = controller;
    jobActive = true;
    jobCancellable = cancellable;
    jobLabel = label;
    jobDone = 0;
    jobTotal = undefined;
    return controller;
  }

  function updateJob(progress: JobProgress) {
    jobDone = progress.done;
    jobTotal = progress.total;
    jobLabel = progress.label;
  }

  function finishJob() {
    jobActive = false;
    jobCancellable = false;
    jobLabel = "";
    jobDone = 0;
    jobTotal = undefined;
    jobController = null;
  }

  function cancelJob() {
    jobController?.abort();
  }

  // ---- Find ----
  let findOpen = false;
  let findQuery = "";
  let findBar: { focus: () => Promise<void> } | undefined;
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
    await findBar?.focus();
  }

  function stepFind(delta: number) {
    if (!findList.length) return;
    findIndex = (findIndex + delta + findList.length) % findList.length;
    const [r, c] = findList[findIndex].split(":").map(Number);
    void grid?.focusCell(r, c);
  }

  function closeFind() {
    findOpen = false;
    findQuery = "";
  }

  // ---- Rows, columns and sorting ----
  function columnCount(): number {
    if (large) return Math.max(1, totalColumns);
    return Math.max(1, ...rows.map((row) => row.length));
  }

  function addRow(at = rows.length) {
    if (large) {
      host.notify("Rows can't be inserted while the table is open in pages.");
      return;
    }
    change("Add Row", () => {
      rows.splice(at, 0, Array.from({ length: columnCount() }, () => ""));
      rows = [...rows];
    });
    void grid?.focusCell(at, 0);
  }

  function addColumn(at = columnCount()) {
    if (large) {
      host.notify("Columns can't be inserted while the table is open in pages.");
      return;
    }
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
    if (large) {
      host.noteChange?.(largeWorkingCopy());
      return;
    }
    host.noteChange?.(workingCopy());
    if (jobActive) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void host.saveWorking(workingCopy());
    }, 300);
  }

  function flushSave() {
    if (loading) return;
    if (jobActive) return;
    if (large) {
      host.noteChange?.(largeWorkingCopy());
      return;
    }
    clearTimeout(timer);
    void host.saveWorking(workingCopy());
  }

  function switchSheet(index: number) {
    if (index === activeSheet || !sheets[index]) return;
    if (large) {
      host.notify("Save this sheet before switching to another one.");
      return;
    }
    clearTimeout(timer);
    void host.saveWorking(workingCopy());
    activeSheet = index;
    rows = sheets[index].rows;
    version += 1;
  }

  function updateCellValue(rowIndex: number, column: number, value: string) {
    if (large) {
      setPatchCell(rowIndex, column, value);
      return;
    }
    rows[rowIndex][column] = value;
    queueSave();
  }

  function cellMenu(cell: HTMLElement | null, rowIndex: number, column: number, x: number, y: number) {
    if (!host.showMenu) return;
    const columns = columnCount();
    const removeRow = (at: number) => {
      if (large) {
        host.notify("Rows can't be deleted while the table is open in pages.");
        return;
      }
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
      if (large) {
        host.notify("Columns can't be deleted while the table is open in pages.");
        return;
      }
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
    // Three groups (docs/VISUAL_AUDIT.md 2.11): this cell, sort and reshape, insert and delete.
    // Icons only where the glyph tells a row apart; Split Column and Change Case get a spacer.
    const first: WorkspaceMenuItem[] = [
      ...(cell ? [{ label: "Copy", icon: "copy", shortcut: "⌘C", action: () => void copyCell() }] : []),
      ...(header ? [{ label: "Rename Column", icon: "tag", action: () => void grid?.focusCell(0, column) }] : []),
    ];
    const items: WorkspaceMenuItem[] = [
      ...(first.length ? [...first, { separator: true }] : []),
      { label: "Sort A to Z", icon: "sort-ascending", action: () => sort(false) },
      { label: "Sort Z to A", icon: "sort-descending", action: () => sort(true) },
      { label: "Filter Rows…", icon: "funnel", action: () => runTransform("filter-rows", { column, value: rowIndex >= (header ? 1 : 0) ? (rows[rowIndex]?.[column] ?? "") : "" }) },
      { label: "Split Column…", disabled: large, action: () => runTransform("split-column", { column }) },
      { label: "Change Case…", disabled: large, action: () => runTransform("change-case", { column }) },
      { separator: true },
      ...(dataRow
        ? [
            { label: "Insert Row Above", icon: "rows-plus-top", disabled: large, action: () => addRow(rowIndex) },
            { label: "Insert Row Below", icon: "rows-plus-bottom", disabled: large, action: () => addRow(rowIndex + 1) },
          ]
        : []),
      { label: "Insert Column Left", icon: "columns-plus-left", disabled: large, action: () => addColumn(column) },
      { label: "Insert Column Right", icon: "columns-plus-right", disabled: large, action: () => addColumn(column + 1) },
      ...(dataRow ? [{ label: "Delete Row", icon: "trash", danger: true, disabled: large, action: () => removeRow(rowIndex) }] : []),
      { label: "Delete Column", icon: "trash", danger: true, disabled: large, action: () => removeColumn(column) },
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
  /** Why the panel's Run is disabled for this table, in the 4.1 words; empty when it can run. */
  $: panelReason = panelDef && large ? largeReason(panelDef) : "";
  $: panelWholeTable = large && !!panelDef && WHOLE_TABLE.has(panelDef.id);

  /** A large table's menu items: the three whole-table jobs, or a reason to leave Run off. */
  function largeReason(def: TransformDef): string {
    if (WHOLE_TABLE.has(def.id)) return host.duckdbTransform ? "" : WHOLE_TABLE_REASON;
    return NEEDS_EVERY_ROW;
  }

  /** Names for the panel's column pickers: the header row, or "Column A" without one. */
  function columnNames(data: string[][], hasHeader: boolean, edits: Record<string, string> = {}): string[] {
    const total = Math.max(1, large ? totalColumns : 0, ...data.map((row) => row.length));
    return Array.from({ length: total }, (_, index) => {
      const name = hasHeader ? String(edits[`0:${index}`] ?? data[0]?.[index] ?? "").trim() : "";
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
    if (large) {
      host.notify(NEEDS_EVERY_ROW);
      return;
    }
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
    if (jobActive) {
      host.notify("Wait for the current job to finish.");
      return;
    }
    commitActiveCell();
    if (def.mode === "inspect") {
      if (large) {
        host.notify(largeReason(def));
        return;
      }
      if (!host.transform) {
        host.notify("Transforms are not available here yet.");
        return;
      }
      void openInspect();
      return;
    }
    if (large) {
      const reason = largeReason(def);
      if (needsPanel(def) && !direct) {
        inspectOpen = false;
        panelDef = def;
        panelSettings = initialSettings(def, preset);
        panelAfter = null;
        panelCombined = null;
        panelSummary = null;
        panelText = null;
        panelError = "";
      } else if (reason) {
        host.notify(reason);
      } else {
        void applyTransform(def, initialSettings(def, preset));
      }
      return;
    }
    if (!host.transform || (def.mode === "combine" && !host.combine)) {
      host.notify("Transforms are not available here yet.");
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
    if (!panelDef) return;
    if (large) {
      // There is no before/after sample of a table that is read in pages; the jobs that can
      // run on it go straight to the host's whole-table engine.
      previewRun += 1;
      panelBusy = false;
      panelError = "";
      panelAfter = null;
      panelSummary = null;
      panelText = null;
      return;
    }
    if (!host.transform) return;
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
    if (large) {
      const reason = largeReason(def);
      if (reason) {
        host.notify(reason);
        return;
      }
      if (!WHOLE_TABLE.has(def.id) || !host.duckdbTransform) {
        host.notify(reason || NEEDS_EVERY_ROW);
        return;
      }
      await runDuckTransform(opFor(def, settings));
      return;
    }
    if (def.mode === "convert") return runConvert(def, settings);
    if (def.mode === "combine") return runCombine(def, settings);
    if (await applyOp(opFor(def, settings), def.undo)) panelDef = null;
  }

  /**
   * A whole-table sort, filter or dedupe on a large table: DuckDB reads the source and the
   * result becomes the session's rows (docs/LARGE_FILES_PLAN.md 3.5, decision 2).
   */
  async function runDuckTransform(op: TableOp) {
    const duckdbTransform = host.duckdbTransform;
    if (!duckdbTransform) {
      host.notify(WHOLE_TABLE_REASON);
      return;
    }
    if (Object.keys(patch).length) {
      host.notify("Save the table before running a whole-table transform.");
      return;
    }
    panelBusy = true;
    panelError = "";
    const controller = startJob("Running on every row…");
    try {
      const result = await duckdbTransform(op, { signal: controller.signal, onProgress: updateJob });
      patch = {};
      patchVersion = 0;
      patchUndo = [];
      patchRedo = [];
      totalRows = Math.max(0, result.totalRows);
      totalColumns = Math.max(totalColumns, 1, ...(result.rows[0]?.length ? [result.rows[0].length] : []));
      largeSeed = result.rows;
      rows = result.rows;
      sessionChanged = true;
      if (sheets[activeSheet]) {
        sheets[activeSheet] = {
          ...sheets[activeSheet],
          rows: result.rows,
          truncated: false,
          base: null,
          rowCount: totalRows,
          columnCount: totalColumns,
        };
      }
      largeSession += 1;
      version += 1;
      duckNote = `${result.summary.message}. ${totalRows.toLocaleString("en-US")} ${totalRows === 1 ? "row" : "rows"} in the result. Save writes all of them; Export works after saving.`;
      host.noteChange?.(largeWorkingCopy());
      panelDef = null;
      if (result.summary.changed === 0) host.notify(`${result.summary.message}.`);
    } catch (err) {
      if (isJobCancelled(err)) host.notify(cancelledMessage());
      else host.notify(err instanceof Error ? err.message : String(err || "The transform could not run."));
    } finally {
      finishJob();
      panelBusy = false;
    }
  }

  /** Run one op on the whole sheet as one Undo step named `label`. True when it changed something. */
  async function applyOp(op: TableOp, label: string): Promise<boolean> {
    if (large) return false;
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
    if (large) {
      host.notify("Columns can't be moved while the table is open in pages.");
      return;
    }
    commitActiveCell();
    void applyOp({ kind: "move-column", from, to }, "Move Column");
  }

  /** Save: the host writes CSV and TSV back into the file; workbooks it can't write go to Export as CSV. */
  export async function save(): Promise<boolean> {
    if (loading || error) return false;
    if (jobActive) {
      host.notify("Wait for the current job to finish.");
      return false;
    }
    if (large) return saveLarge();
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

  /** Save a large table: the host streams the source into a new file with the patch applied. */
  async function saveLarge(): Promise<boolean> {
    const savePatch = host.savePatch;
    if (!savePatch) {
      host.notify("Saving is not available here yet. Export the table instead.");
      return false;
    }
    if (!Object.keys(patch).length && !sessionChanged) {
      host.notify("No changes to save.");
      return true;
    }
    const controller = startJob(patchVersion ? "Saving the edits…" : "Saving…");
    try {
      const saved = await savePatch({ ...patch }, { signal: controller.signal, onProgress: updateJob });
      if (!saved) {
        host.notify(cancelledMessage());
        return false;
      }
      const savedSeed = seedWithPatch(largeSeed, patch);
      patch = {};
      patchVersion = 0;
      duckNote = "";
      sessionChanged = false;
      largeSeed = savedSeed;
      rows = savedSeed;
      if (sheets[activeSheet]) sheets[activeSheet] = { ...sheets[activeSheet], rows: savedSeed, base: null };
      largeSession += 1;
      host.noteChange?.(largeWorkingCopy());
      host.notify(`Saved ${doc.name}.`);
      return true;
    } catch (err) {
      if (isJobCancelled(err)) host.notify(cancelledMessage());
      else host.notify(err instanceof Error ? err.message : String(err || "The file could not be saved."));
      return false;
    } finally {
      finishJob();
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
    if (large) {
      try {
        await host.revert?.();
        patch = {};
        patchVersion = 0;
        patchUndo = [];
        patchRedo = [];
        duckNote = "";
        await loadSession(true);
        panelDef = null;
        version += 1;
      } catch (err) {
        host.notify(err instanceof Error ? err.message : String(err || "The original could not be restored."));
      }
      return;
    }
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
    if (large && (Object.keys(patch).length || sessionChanged)) {
      host.notify("Save the table before exporting it.");
      return;
    }
    const sheet = sheets[activeSheet];
    const suffix = sheets.length > 1 && sheet ? ` ${sheet.name.replace(/[\\/:*?"<>|]+/g, "-")}` : "";
    const extension = delimiter === "\t" && DELIMITED ? "tsv" : "csv";
    const suggested = name ?? `${doc.name.replace(/\.[^.]+$/, "")}${suffix}.${extension}`;
    // A partly loaded sheet is exported in full: the host merges these edits with every
    // row and column of the source that the preview did not load. A large table passes its
    // sheet index so the host reads every row of its session, including a DuckDB result.
    try {
      if (large) await host.exportCsv(rows, delimiter, suggested, activeSheet, null);
      else await host.exportCsv(rows, delimiter, suggested, partialSheet(), activeBase());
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

  onDestroy(() => {
    clearTimeout(copiedTimer);
    void host.close?.().catch(() => undefined);
  });

  // ---- Opening: preview first where that is cheap, then the host's paged session ----

  /** More rows or columns than the preview, on a host that can page them. */
  function sheetIsLarge(sheet: TableSheet, sheetCount: number): boolean {
    if (!host.open || !host.rows || sheetCount !== 1) return false;
    // A host that does not report the total cannot page soundly (a workbook preview, say).
    if (sheet.rowCount === undefined) return false;
    const shown = sheet.rows?.length ?? 0;
    const columns = sheet.columnCount ?? Math.max(0, ...(sheet.rows ?? []).map((row) => row.length));
    return sheet.rowCount > shown || columns > 30;
  }

  function applyWorking(working: TableWorking) {
    sheets = working.sheets.map((sheet) => ({ ...sheet, rows: sheet.rows ?? [] }));
    activeSheet = Math.min(Math.max(0, working.activeSheet ?? 0), Math.max(0, sheets.length - 1));
    rows = sheets[activeSheet]?.rows ?? [];
    delimiter = working.delimiter ?? delimiter;
    format = working.format ?? format;
    large = false;
    largeSeed = [];
    patch = {};
    patchVersion = 0;
    patchUndo = [];
    patchRedo = [];
    undoStack = [];
    redoStack = [];
    duckNote = "";
    sessionChanged = false;
  }

  function enterLarge(sheet: TableSheet, initialPatch: Record<string, string> = {}) {
    large = true;
    totalRows = Math.max(0, sheet.rowCount ?? 0, sheet.rows?.length ?? 0);
    totalColumns = Math.max(1, sheet.columnCount ?? 0, ...(sheet.rows ?? []).map((row) => row.length));
    largeSeed = sheet.rows ?? [];
    rows = largeSeed;
    patch = { ...initialPatch };
    patchVersion = Object.keys(patch).length;
    patchUndo = [];
    patchRedo = [];
    undoStack = [];
    redoStack = [];
    duckNote = "";
    sessionChanged = false;
    largeSession += 1;
    if (sheets[activeSheet]) {
      sheets[activeSheet] = { ...sheets[activeSheet], rows, rowCount: totalRows, columnCount: totalColumns };
    }
    if (Object.keys(patch).length) host.noteChange?.(largeWorkingCopy());
  }

  /** Put edits made on the preview into the rows the host returned. */
  function overlayPatch(dataRows: string[][], edits: Record<string, string>) {
    for (const [key, value] of Object.entries(edits)) {
      const [row, column] = key.split(":").map(Number);
      while (dataRows.length <= row) dataRows.push([]);
      while (dataRows[row].length <= column) dataRows[row].push("");
      dataRows[row][column] = value;
    }
  }

  function applyData(data: TableData, edits: Record<string, string> = {}) {
    format = data.format;
    sheets = data.sheets;
    activeSheet = 0;
    rows = sheets[0]?.rows ?? [];
    const sheet = sheets[0];
    if (sheet && sheetIsLarge(sheet, sheets.length)) {
      enterLarge(sheet, edits);
      return;
    }
    large = false;
    largeSeed = [];
    patch = {};
    patchVersion = 0;
    patchUndo = [];
    patchRedo = [];
    undoStack = [];
    redoStack = [];
    duckNote = "";
    sessionChanged = false;
    if (Object.keys(edits).length) {
      rows = rows.map((row) => [...row]);
      overlayPatch(rows, edits);
      if (sheets[0]) sheets[0] = { ...sheets[0], rows };
    }
  }

  /** Put the saved edits into the first page, so the grid does not flip back until it reloads. */
  function seedWithPatch(seed: string[][], edits: Record<string, string>): string[][] {
    const out = seed.map((row) => [...row]);
    for (const [key, value] of Object.entries(edits)) {
      const [row, column] = key.split(":").map(Number);
      if (row < 0 || row >= out.length || column < 0 || column >= out[row].length) continue;
      out[row][column] = value;
    }
    return out;
  }

  /** Cells changed since the preview was shown, so an edit made while opening is not lost. */
  function previewEdits(before: TableSheet | null): Record<string, string> {
    if (!before) return {};
    return diffRows(before.rows, rows);
  }

  /** Every cell that differs between two row arrays, as a patch. */
  function diffRows(base: string[][], edited: string[][]): Record<string, string> {
    const out: Record<string, string> = {};
    for (let row = 0; row < Math.min(base.length, edited.length); row += 1) {
      for (let column = 0; column < Math.min(base[row].length, edited[row].length); column += 1) {
        if (edited[row][column] !== base[row][column]) out[`${row}:${column}`] = edited[row][column];
      }
    }
    return out;
  }

  /** Open the host's session. Its first rows show at once; later rows come in pages. */
  async function openWithHost(before: TableSheet | null) {
    const open = host.open;
    if (!open) return;
    const edits = { ...carriedPatch, ...previewEdits(before) };
    carriedPatch = {};
    const controller = startJob("Opening the table…");
    try {
      const data = await open({ signal: controller.signal, onProgress: updateJob });
      if (data.sheets.length === 1 && sheetIsLarge(data.sheets[0], 1)) {
        applyData(data, edits);
      } else if (data.sheets.length > 1 && data.sheets.some((sheet) =>
        (sheet.rowCount ?? 0) > sheet.rows.length || (sheet.rowCount === undefined && sheet.rows.length > 200))) {
        // A workbook whose sheets cannot share the one paged session: keep the capped preview.
        applyData(await host.readTable(), edits);
      } else {
        applyData(data, edits);
      }
      loading = false;
      version += 1;
    } catch (err) {
      if (isJobCancelled(err)) {
        host.notify(cancelledMessage());
        if (!before) error = "The table was not opened.";
      } else if (!before) {
        try {
          applyData(await host.readTable(), edits);
        } catch (fallback) {
          error = fallback instanceof Error ? fallback.message : String(fallback || "This table could not be read.");
        }
      } else {
        host.notify(err instanceof Error ? err.message : String(err || "The table could not be opened."));
      }
    } finally {
      finishJob();
    }
  }

  async function loadSession(reset = false) {
    const working = reset ? null : await host.loadWorking();
    let previewWorking: TableSheet | null = null;
    if (working?.sheets?.length) {
      const index = Math.min(Math.max(0, working.activeSheet ?? 0), working.sheets.length - 1);
      const sheet = working.sheets[index];
      if (!sheetIsLarge(sheet, working.sheets.length)) {
        // A working copy from before paging holds the 200 × 30 preview with its edits. For a
        // delimited file the host can page, carry those edits into the indexed session.
        if (sheet?.truncated && DELIMITED && host.open && host.rows) {
          previewWorking = sheet;
        } else {
          applyWorking(working);
          return;
        }
      }
    }
    if (host.open) {
      if (DELIMITED) {
        // The 4 MB preview is quick and gives the first rows immediately; the index follows.
        const preview = await host.readTable();
        if (previewWorking) carriedPatch = diffRows(preview.sheets[0]?.rows ?? [], previewWorking.rows);
        applyData(preview, carriedPatch);
        loading = false;
        if (preview.sheets[0]?.truncated) {
          const before = sheets[0] ? { ...sheets[0], rows: snapshot() } : null;
          await openWithHost(before);
        } else {
          carriedPatch = {};
        }
        return;
      }
      if (working?.sheets?.length) {
        applyWorking(working);
        return;
      }
      await openWithHost(null);
      return;
    }
    if (working?.sheets?.length) {
      applyWorking(working);
      return;
    }
    applyData(await host.readTable());
  }

  onMount(async () => {
    try {
      await loadSession();
    } catch (err) {
      error = err instanceof Error ? err.message : "This table could not be read.";
    } finally {
      loading = false;
    }
  });

  function jumpToRow() {
    const number = Math.floor(Number(goValue));
    const dataRows = Math.max(0, totalRows - (header ? 1 : 0));
    if (!number || number < 1 || !dataRows) {
      host.notify("Enter a row number.");
      return;
    }
    grid?.goToRow?.(Math.min(number, dataRows));
    goOpen = false;
    goValue = "";
  }

  async function openGoToRow() {
    goOpen = true;
    await tick();
    goInput?.focus();
  }

  /** Esc cancels a running job; with nothing running it keeps its old meaning (4.2). */
  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key !== "Escape" || !jobActive) return;
    event.preventDefault();
    if (jobCancellable) cancelJob();
  }

  /** The grid's page reader: `count` rows from row `from` of the open sheet. */
  let copied = false;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  function formatTsvCell(value: string): string {
    if (/[\t\r\n"]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
    return value;
  }

  /** Copy the active sheet as tab-separated values so it pastes cleanly into spreadsheets. */
  export async function copyAll() {
    if (loading || error) return;
    const data = large ? largeSeed : rows;
    if (!data.length) {
      host.notify("Nothing to copy.");
      return;
    }
    const tsv = data.map((row) => row.map((cell) => formatTsvCell(cell ?? "")).join("\t")).join("\n");
    try {
      await navigator.clipboard.writeText(tsv);
      copied = true;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (copied = false), 1500);
      const partial = large || sheets[activeSheet]?.truncated;
      host.notify(
        partial
          ? `Copied the first ${data.length.toLocaleString("en-US")} rows of ${doc.name}.`
          : `Copied ${doc.name} to the clipboard.`,
      );
    } catch {
      host.notify("The clipboard isn't available here.");
    }
  }

  function readPage(from: number, count: number): Promise<string[][]> {
    return host.rows ? host.rows(from, count) : Promise.resolve([]);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="desk-table-shell">
<div class="desk-table">
  <!-- Actions only (2.6): sheet tabs sit under the grid (2.16) and Undo and Redo live in the
       Edit menu and ⌘Z / ⇧⌘Z (2.7). One row at every width (2.3). -->
  <div class="desk-workspace-tools">
    <label class="desk-table-header"><input type="checkbox" bind:checked={header} onchange={() => (version += 1)} /> First row is a header</label>
    <span class="desk-table-actions">
      {#if large}
        {#if goOpen}
          <form
            class="desk-table-goto"
            onsubmit={(event) => { event.preventDefault(); jumpToRow(); }}
          >
            <input
              type="number"
              min="1"
              bind:this={goInput}
              bind:value={goValue}
              aria-label="Row number"
              placeholder="Row"
              onkeydown={(event) => { if (event.key === "Escape") { event.preventDefault(); goOpen = false; } }}
            />
            <button type="button" class="btn-tool" onclick={jumpToRow}>Go</button>
            <button type="button" class="btn-tool" aria-label="Close Go to Row" onclick={() => (goOpen = false)}>×</button>
          </form>
        {:else}
          <button type="button" class="btn-tool" onclick={() => void openGoToRow()} title="Go to a row by its number">Go to Row…</button>
        {/if}
      {/if}
      <button type="button" class="btn-tool" onclick={() => void copyAll()} disabled={loading || !!error || !(large ? largeSeed.length : rows.length)} title={large ? "Copy the loaded rows as tab-separated values" : "Copy the active sheet as tab-separated values"}>
        <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href={copied ? "#i-check" : "#i-copy"}></use></svg><span class="ws-label">{copied ? "Copied" : ACTIONS.copyTable}</span>
      </button>
      <button type="button" class="btn-tool" onclick={() => void find()} title="⌘F">Find…</button>
      {#if sheets.length > 1 && host.exportAllCsv}
        <button type="button" class="btn-tool" onclick={() => void exportAllCsv()} title="Export All Sheets: one CSV file for each sheet">
          <svg aria-hidden="true" class="ico" viewBox="0 0 256 256"><use href="#i-export"></use></svg><span class="ws-label">Export All Sheets…</span>
        </button>
      {/if}
    </span>
  </div>
  {#if jobActive && !panelDef}
    <div class="desk-table-job">
      <JobStatus label={jobLabel} done={jobDone} total={jobTotal} active onCancel={jobCancellable ? cancelJob : undefined} />
    </div>
  {/if}
  {#if duckNote}
    <p class="desk-table-note" role="status">{duckNote}</p>
  {/if}
  {#if findOpen}
    <FindBar
      bind:this={findBar}
      bind:query={findQuery}
      placeholder={large ? "Find in the first rows" : "Find in this sheet"}
      current={findList.length ? findIndex : -1}
      total={findList.length}
      onStep={stepFind}
      onClose={closeFind}
      onQueryChange={() => (findIndex = 0)}
    />
  {/if}
  {#if loading}
    <p class="desk-empty">Reading the table…</p>
  {:else if error}
    <p class="desk-empty">{error}</p>
  {:else}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="desk-table-grid" onkeydown={gridKeydown}>
    {#if large}
      {#key largeSession}
        <VirtualSheetGrid
          bind:this={grid}
          readRows={readPage}
          rowCount={totalRows}
          columnCount={totalColumns}
          {header}
          seedRows={largeSeed}
          {patch}
          matches={matchSet}
          {activeMatch}
          label={doc.name}
          onCellCommit={(rowIndex, column, before) => commitCell(rowIndex, column, before)}
          onCellInput={updateCellValue}
          onCellContextMenu={(event, rowIndex, column) =>
            cellMenu(rowIndex < 0 ? null : (event.currentTarget as HTMLElement), Math.max(rowIndex, 0), column, event.clientX, event.clientY)}
          onCellKeydown={(event, rowIndex, column) =>
            cellKeydown(event, event.currentTarget as HTMLElement, rowIndex, column)}
          onLoadError={(err) => host.notify(err instanceof Error ? err.message : String(err || "The rows could not be read."))}
          attached={sheets.length > 1}
        />
      {/key}
    {:else}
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
        attached={sheets.length > 1}
      />
    {/if}
    <SheetTabs {sheets} active={activeSheet} onSelect={switchSheet} showMenu={host.showMenu} />
    </div>
  {/if}
</div>
{#if panelDef || inspectOpen}
  <!-- Below 960px the panel overlays the grid; a click on the scrim closes it (2.3). -->
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="ws-scrim" role="presentation" onclick={() => { panelDef = null; inspectOpen = false; }}></div>
{/if}
{#if panelDef}
  <TransformPanel
    def={panelDef}
    settings={panelSettings}
    before={rows}
    after={panelAfter}
    columns={columnNames(rows, header, patch)}
    previewText={panelText}
    files={panelFiles}
    combined={panelCombined}
    onPickFiles={(key, multiple) => void pickFiles(key, multiple)}
    summary={panelSummary}
    busy={panelBusy}
    error={panelError}
    wholeTable={panelWholeTable}
    runDisabledReason={panelReason}
    job={jobActive ? { label: jobLabel, done: jobDone, total: jobTotal } : null}
    jobActive={jobActive}
    onCancel={jobCancellable ? cancelJob : undefined}
    scope={large ? "every row of the table" : sheets[activeSheet]?.truncated ? "every row of this sheet, not just the rows shown" : "this sheet"}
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
<!-- File facts on the left, live state on the right (2.6); ws-foot-opt cells drop when narrow (2.3). -->
<footer class="desk-window-footer statusbar">
  <span class="statusbar-cell ws-foot-opt">{format}</span>
  {#if sheets.length > 1}<span class="statusbar-cell ws-foot-opt">{sheets.length} sheets</span>{/if}
  <span class="statusbar-end">
    <span class="statusbar-cell">{Math.max(0, (large ? totalRows : rows.length) - (header ? 1 : 0)).toLocaleString("en-US")} rows</span>
    <span class="statusbar-cell">{Math.max(0, large ? totalColumns : (rows[0] ?? []).length).toLocaleString("en-US")} columns</span>
    {#if large}
      <span class="statusbar-cell truncated" title="Rows load as you scroll. Saving keeps every row and column.">Rows load as you scroll</span>
    {:else if sheets[activeSheet]?.truncated}
      <span class="statusbar-cell truncated" title="Showing the first 200 rows and 30 columns. Saving keeps every row and column.">Showing first 200 rows, 30 columns</span>
    {/if}
  </span>
</footer>
{/if}

<style>
  .desk-table-shell { position: relative; flex: 1; height: 100%; min-height: 0; display: flex; }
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
    flex-wrap: nowrap;
    align-items: center;
    gap: 12px;
    flex: none;
    min-width: 0;
    margin-bottom: 8px;
    color: var(--text-secondary);
    font-size: var(--text-xs);
  }
  .desk-table-actions {
    margin-left: auto;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 8px;
  }
  .desk-table-header { display: inline-flex; align-items: center; gap: 4px; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .desk-table-goto { display: inline-flex; align-items: center; gap: 4px; }
  .desk-table-goto input {
    width: 92px;
    height: var(--control-sm);
    padding: 0 6px;
    border: 1px solid var(--control-border);
    border-radius: var(--radius-control);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
  }
  .desk-table-job { flex: none; margin-bottom: 8px; }
  .desk-table-note { margin: 0 0 8px; color: var(--text-secondary); font-size: var(--text-xs); }
  .desk-table-grid { flex: 1; min-height: 0; display: flex; flex-direction: column; margin-bottom: 16px; }
  .desk-empty { color: var(--text-secondary); font-size: var(--text-sm); }
  .statusbar-end { min-width: 0; }
  .truncated { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  @container workspace (max-width: 600px) {
    .desk-table { padding: 8px 12px 0; }
    .desk-table-grid { margin-bottom: 12px; }
  }
</style>
