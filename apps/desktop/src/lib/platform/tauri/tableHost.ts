import { formatBytes } from "../../format";
import { openMenu } from "../../menu";
import { exportName, revealLabel } from "../../vocabulary";
import type { ToastAction } from "../../workspaces/capabilities";
import type { TableData, TableHost } from "../../workspaces/contracts";
import { isJobCancelled } from "../../workspaces/jobs";
import type { TransformSummary } from "../../workspaces/transforms";
import { besideSource, describeWrite, folderOf, revealPath } from "./paths";
import { invokeSave, revertOnDisk, saveError, writtenActions, type HostContext } from "./hostSupport";

// Native tables are read from disk each time and edits are exported explicitly, so the
// close guard compares the live content with what was last read or saved to know whether
// closing would lose anything.
// A transform that reaches past the preview changes the sheet's base, so it counts too.
const tableSignature = (sheets: { rows: string[][]; base?: string | null }[]) =>
  JSON.stringify(sheets.map((sheet) => [sheet.rows, sheet.base ?? null]));

export function createTableHost(context: HostContext): TableHost {
  let tableBaseline = "";
  let tableCurrent = "";
  // The open large-table session, from `open`, and the delimiter its file uses.
  let tableSession: string | null = null;
  let tableDelimiter = context.ext === "tsv" ? "\t" : ",";

  const host: TableHost = {
    async readTable() {
      const { invoke } = await import("@tauri-apps/api/core");
      const data = await invoke<TableData>("read_table", { path: context.doc.path });
      tableBaseline = tableCurrent = tableSignature(data.sheets);
      return data;
    },
    async open(options) {
      const { runTauriJob } = await import("./jobs");
      const data = await runTauriJob<TableData & { session: string; delimiter?: string }>(
        "table_open",
        { path: context.doc.path },
        options,
      );
      tableSession = data.session;
      if (data.delimiter) tableDelimiter = data.delimiter;
      const table: TableData = { format: data.format, sheets: data.sheets };
      tableBaseline = tableCurrent = tableSignature(table.sheets);
      return table;
    },
    async rows(from, count) {
      if (!tableSession) throw new Error("This spreadsheet is not open for reading.");
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string[][]>("table_rows", { session: tableSession, from, count });
    },
    async savePatch(patch, options) {
      if (!tableSession) throw new Error("This spreadsheet is not open for reading.");
      const { runTauriJob } = await import("./jobs");
      try {
        await runTauriJob<number>("table_save_patch", { session: tableSession, patch }, options);
      } catch (error) {
        if (isJobCancelled(error)) return false;
        throw new Error(
          typeof error === "string"
            ? error
            : error instanceof Error
              ? error.message
              : "The spreadsheet could not be saved.",
        );
      }
      tableBaseline = tableCurrent;
      context.onUnsaved("table", false);
      context.onNotify(`Saved ${context.doc.name}.`);
      return true;
    },
    async duckdbTransform(op, options) {
      const { runTauriJob } = await import("./jobs");
      const header = "header" in op ? op.header : true;
      const result = await runTauriJob<{
        path: string;
        rows: string[][];
        totalRows: number;
        summary: TransformSummary;
      }>(
        "duckdb_transform",
        { path: context.doc.path, op, header, delimiter: tableDelimiter, destination: null },
        options,
      );
      // The result is a new file. Point the session at it, or the virtual grid would keep
      // reading the source's rows after the first page.
      const previous = tableSession;
      try {
        const opened = await runTauriJob<TableData & { session: string; delimiter?: string }>(
          "table_open",
          { path: result.path },
        );
        tableSession = opened.session;
        if (opened.delimiter) tableDelimiter = opened.delimiter;
        tableBaseline = tableCurrent = tableSignature(opened.sheets);
        if (previous) {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("table_close", { session: previous }).catch(() => undefined);
        }
        return {
          rows: opened.sheets[0]?.rows ?? result.rows,
          // The grid counts the header row; DuckDB reports data rows only.
          totalRows: result.totalRows + (header ? 1 : 0),
          summary: result.summary,
        };
      } catch {
        // The transform itself succeeded; keep its preview rows even if the session could
        // not be reopened.
        return result;
      }
    },
    async close() {
      const session = tableSession;
      tableSession = null;
      if (!session) return;
      const { invoke } = await import("@tauri-apps/api/core");
      try {
        await invoke("table_close", { session });
      } catch {
        // The session is already gone; there is nothing left to release.
      }
    },
    async loadWorking() {
      return null;
    },
    async saveWorking(working) {
      host.noteChange?.(working);
    },
    noteChange(working) {
      tableCurrent = tableSignature(working.sheets);
      context.onUnsaved("table", tableCurrent !== tableBaseline);
    },
    async exportCsv(rows, _delimiter, suggestedName, sheet, base) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(context.doc.path, suggestedName.replace(/\.(tsv|csv)$/, ".csv")),
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (typeof destination !== "string") return false;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("write_table_csv", {
        destination,
        rows,
        source: context.doc.path,
        sheet,
        base: base ?? null,
      });
      tableBaseline = tableCurrent;
      context.onUnsaved("table", false);
      context.onNotify(`Exported ${describeWrite(destination)} (${formatBytes(bytes)}).`, writtenActions(context, destination));
      return true;
    },
    async exportAllCsv(list) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const folder = await open({ directory: true, defaultPath: folderOf(context.doc.path) || undefined, title: "Export every sheet as CSV into…" });
      if (typeof folder !== "string") return false;
      const { invoke } = await import("@tauri-apps/api/core");
      const { join } = await import("@tauri-apps/api/path");
      let first = "";
      for (const item of list) {
        const destination = await invoke<string>("available_file_path", { path: await join(folder, item.name) });
        await invoke<number>("write_table_csv", { destination, rows: item.rows, source: context.doc.path, sheet: item.sheet ?? null, base: item.base ?? null });
        first ||= destination;
      }
      context.onNotify(`Exported ${list.length} CSV files to ${describeWrite(first).replace(/^.* in /, "")}.`, writtenActions(context, first));
      return true;
    },
    async transform({ sheet, rows, truncated, base, op, dryRun }) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("transform_table", { path: context.doc.path, sheet, rows, truncated, base, op, dryRun: !!dryRun });
    },
    async convert({ sheet, rows, truncated, base, format, options, name }) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const extension = name.split(".").pop() ?? "csv";
      const destination = await save({
        defaultPath: besideSource(context.doc.path, name),
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (typeof destination !== "string") return false;
      const { invoke } = await import("@tauri-apps/api/core");
      const bytes = await invoke<number>("convert_table", {
        destination,
        rows,
        source: context.doc.path,
        sheet: truncated || base ? sheet : null,
        base: base ?? null,
        format,
        options,
      });
      context.onNotify(`Exported ${describeWrite(destination)} (${formatBytes(bytes)}).`, writtenActions(context, destination));
      return true;
    },
    async convertPreview(rows, format, options) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("convert_table_preview", { rows, format, options });
    },
    async columnStats({ sheet, rows, truncated, base, header, decimalComma }) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("table_column_stats", { path: context.doc.path, sheet, rows, truncated, base, header, decimalComma });
    },
    async saveWorkbook(list, options) {
      const { invoke } = await import("@tauri-apps/api/core");
      const sheets = list.map((item) => ({ name: item.name, rows: item.rows, sheet: item.sheet ?? null, base: item.base ?? null }));
      if (context.ext === "xlsx" && !context.doc.untitled) {
        try {
          await invokeSave<number>("save_workbook_in_place", { path: context.doc.path, sheets, options });
        } catch (error) {
          saveError(error, "The workbook could not be saved.");
        }
        tableBaseline = tableCurrent;
        context.onUnsaved("table", false);
        context.onNotify(`Saved ${context.doc.name}.`);
        return true;
      }
      // XLS and ODS can't be written: Save writes a new XLSX beside it and keeps the original.
      const { save } = await import("@tauri-apps/plugin-dialog");
      const destination = await save({
        defaultPath: besideSource(context.doc.path, exportName(context.doc.name, "xlsx")),
        filters: [{ name: "XLSX", extensions: ["xlsx"] }],
      });
      if (typeof destination !== "string") return false;
      const bytes = await invoke<number>("write_table_workbook", { destination, source: context.doc.path, sheets, options });
      context.onNotify(`Exported ${describeWrite(destination)} (${formatBytes(bytes)}).`, writtenActions(context, destination));
      return false;
    },
    async pickTables(multiple) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        multiple,
        defaultPath: folderOf(context.doc.path) || undefined,
        filters: [{ name: "Spreadsheets", extensions: ["csv", "tsv", "xlsx", "xls", "ods"] }],
      });
      const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
      const { invoke } = await import("@tauri-apps/api/core");
      const out = [];
      for (const path of paths) {
        const name = path.split(/[\\/]/).pop() ?? path;
        try {
          out.push({ id: path, name, columns: await invoke<string[]>("read_table_first_row", { path }) });
        } catch (error) {
          context.onNotify(`${name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return out;
    },
    async combinePreview({ sheet, rows, truncated, base, header, files, op }) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("combine_tables_preview", { path: context.doc.path, sheet, rows, truncated, base, header, files, op });
    },
    async combine({ sheet, rows, truncated, base, header, files, op }) {
      const { invoke } = await import("@tauri-apps/api/core");
      let destination: string | null = null;
      if (op.kind !== "split") {
        // One new file: ask where, next to the original by default.
        const extension = context.ext === "csv" || context.ext === "tsv" ? context.ext : "xlsx";
        const stem = context.doc.name.replace(/\.[^.]+$/, "");
        const { save } = await import("@tauri-apps/plugin-dialog");
        const picked = await save({
          defaultPath: besideSource(context.doc.path, `${stem} ${op.kind === "append" ? "appended" : "merged"}.${extension}`),
          filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
        });
        if (typeof picked !== "string") return false;
        destination = picked;
      }
      const written = await invoke<{ folder: string | null; files: string[] }>("combine_tables_write", {
        path: context.doc.path, sheet, rows, truncated, base, header, files, op, destination,
      });
      if (written.folder) {
        const folder = written.folder;
        const reveal: ToastAction = {
          label: revealLabel(document.documentElement.dataset.os ?? "macos"),
          run: () => void revealPath(folder, (message) => context.onNotify(message)),
        };
        context.onNotify(`Wrote ${written.files.length} files to ${describeWrite(folder)}.`, [reveal]);
      } else if (written.files[0]) {
        context.onNotify(`Exported ${describeWrite(written.files[0])}.`, writtenActions(context, written.files[0]));
      }
      return true;
    },
    async ask(message, okLabel) {
      const { ask } = await import("@tauri-apps/plugin-dialog");
      return ask(message, { title: "Save as XLSX", kind: "warning", okLabel, cancelLabel: "Cancel" });
    },
    async save(rows, _delimiter, sheet, base) {
      if (context.doc.untitled) {
        const saved = await context.saveUntitled(async (destination) => {
          await invokeSave<number>("write_table_csv", { destination, rows, source: context.doc.path, sheet: sheet ?? null, base: base ?? null });
        }, "csv");
        if (saved) {
          tableBaseline = tableCurrent;
          context.onUnsaved("table", false);
        }
        return saved;
      }
      if (context.ext !== "csv" && context.ext !== "tsv") {
        // Workbooks have no writer: Save exports the sheet as CSV and keeps the original.
        await host.exportCsv(rows, ",", exportName(context.doc.name, "csv"), sheet, base);
        return false;
      }
      try {
        await invokeSave<number>("save_table_in_place", { path: context.doc.path, rows, sheet: sheet ?? null, base: base ?? null });
      } catch (error) {
        saveError(error, "The spreadsheet could not be saved.");
      }
      tableBaseline = tableCurrent;
      context.onUnsaved("table", false);
      context.onNotify(`Saved ${context.doc.name}.`);
      return true;
    },
    async revert() {
      await revertOnDisk(context);
      // The session's offsets described the saved file, not the restored original.
      tableSession = null;
    },
    showMenu(x, y, items) {
      openMenu(x, y, items);
    },
    notify(message) {
      context.onNotify(message);
    },
  };
  return host;
}
