import { get } from "svelte/store";
import type { Doc } from "../../desk/types";
import { addGeneratedDoc, deskMetrics, openPage, updateDocMeta } from "../../desk/state";
import { loadWorking, readDocBlob, readDocBytes, saveDocBlobStreamed, saveWorking } from "../../desk/storage";
import { openMenu } from "../../desk/menu";
import { showToast } from "../../desk/ui";
import { setEdited } from "../../desk/edited";
import { reportError, trackEvent, wrapHostErrors } from "../../desk/telemetry";
import {
  closeTableSession,
  columnStats,
  combineOutputs,
  combinePreview,
  currentRows,
  openTableSession,
  readFirstSheet,
  readTable,
  saveTablePatch,
  tableSessionRows,
  transformRows,
  transformSheet,
  typstTableData,
  writeRows,
  writeWorkbook,
} from "../../desk/tableCore";
import { checkJob, isJobCancelled, reportProgress, type JobOptions } from "../../workspaces/jobs";
import { typesetTable } from "../../desk/typstCore";
import { openFile } from "../../desk/fileActions";
import { selectFiles } from "../../desk/files";
import type { DocKind } from "../../desk/types";
import type { ConvertFormat, TableOp } from "../../workspaces/transforms";
import type {
  TableData,
  TableHost,
  TableSheet,
  TableWorking,
  WorkspaceMenuItem,
} from "../../workspaces/contracts";
import { ACTIONS, exportName } from "../../vocabulary.ts";

function csvText(rows: string[][], delimiter: string): string {
  return rows.map((row) => row.map((cell) => {
    const value = String(cell ?? "");
    return value.includes(delimiter) || /["\n\r]/.test(value) || /^\s|\s$/.test(value)
      ? `"${value.replaceAll('"', '""')}"`
      : value;
  }).join(delimiter)).join("\r\n");
}

function downloadCsv(rows: string[][], delimiter: string, name: string) {
  const text = csvText(rows, delimiter);
  downloadBlob(new Blob([text], { type: delimiter === "\t" ? "text/tab-separated-values" : "text/csv" }), name);
}

/** What kind of document each Convert to… format becomes in Files, and its type. */
const CONVERTED: Record<ConvertFormat, { kind: DocKind; ext: string; type: string }> = {
  csv: { kind: "table", ext: "csv", type: "text/csv" },
  "csv-semicolon": { kind: "table", ext: "csv", type: "text/csv" },
  tsv: { kind: "table", ext: "tsv", type: "text/tab-separated-values" },
  json: { kind: "text", ext: "json", type: "application/json" },
  markdown: { kind: "text", ext: "md", type: "text/markdown" },
  html: { kind: "text", ext: "html", type: "text/html" },
  sql: { kind: "text", ext: "sql", type: "application/sql" },
  xlsx: { kind: "table", ext: "xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  pdf: { kind: "pdf", ext: "pdf", type: "application/pdf" },
};

const XLSX_TYPE = CONVERTED.xlsx.type;

function blobOf(bytes: Uint8Array, type: string): Blob {
  return new Blob([bytes.slice().buffer as ArrayBuffer], { type });
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

// A transform that reaches past the preview changes the sheet's base, so it counts too.
const signature = (sheets: { rows: string[][]; base?: string | null }[]) =>
  JSON.stringify(sheets.map((sheet) => [sheet.rows, sheet.base ?? null]));

/** The spreadsheets Append and Merge can read. */
const TABLE_ACCEPT = ".csv,.tsv,.xlsx,.xls,.ods";

function downloadZip(bytes: Uint8Array, name: string) {
  downloadBlob(blobOf(bytes, "application/zip"), name);
}

/** The delimited-text preview reads this much, plus one byte to tell the file went on. */
const PREVIEW_BYTES = 4 * 1024 * 1024;

/**
 * Read only what the preview needs: the first 4 MB of a CSV or TSV. A workbook has to be
 * read whole, so its size is checked against the workbook limit before any byte is read.
 */
async function readPreviewBytes(doc: Doc): Promise<Uint8Array> {
  const blob = await readDocBlob(doc);
  if (!blob) throw new Error("This file could not be read.");
  if (doc.ext === "csv" || doc.ext === "tsv") {
    return new Uint8Array(await blob.slice(0, PREVIEW_BYTES + 1).arrayBuffer());
  }
  const { operationLimit, tooLargeAtOpen } = await import("../../limits");
  const cap = operationLimit("table.workbook", "web");
  if (cap !== null && blob.size > cap) {
    throw new Error(tooLargeAtOpen({ kind: "spreadsheet", size: blob.size, host: "web", cap }));
  }
  return new Uint8Array(await blob.arrayBuffer());
}

export function createWebTableHost(doc: Doc): TableHost {
  // Files picked for Append and Merge, read in full, by id.
  const picked = new Map<string, { name: string; rows: string[][] }>();
  let nextPick = 0;
  let original: string | null = null;
  // Full rows kept by transforms, by id. Undo steps refer to them, so they stay for the
  // session; the working copy keeps the ones its sheets still use.
  const bases = new Map<string, string[][]>();
  let nextBase = 0;
  const keepBase = (rows: string[][]) => {
    const id = `t${Date.now().toString(36)}-${(nextBase += 1)}`;
    bases.set(id, rows);
    return id;
  };
  const baseRows = (id: string | null | undefined) => {
    if (!id) return null;
    const rows = bases.get(id);
    if (!rows) throw new Error("The transformed sheet is no longer available. Use Revert to Original and try again.");
    return rows;
  };
  // A large-file session in the table worker: CSV/TSV only, indexed once on open.
  let sessionOpen = false;
  // The bytes the session indexes: the opened file, a saved patch, or a DuckDB result.
  let sessionFile: Blob | null = null;
  // The rows the preview showed, so a workbook can answer a paging request inside them.
  let previewRows: string[][] = [];
  const delimited = () => doc.ext === "csv" || doc.ext === "tsv";
  /**
   * The whole-table operation cap. The in-memory fallback holds the whole sheet, so a file
   * past it is never read into memory; the DuckDB engine is the only path above it.
   */
  const transformCap = async (): Promise<{ cap: number | null; message: string }> => {
    const { operationLimit, tooLargeForOperation } = await import("../../limits");
    return {
      cap: operationLimit("table.transform", "web"),
      message: tooLargeForOperation({
        operation: "table.transform",
        host: "web",
        nextStep: "Open it in the desktop app.",
      }),
    };
  };
  /** The existing in-memory whole-table transform, used when the DuckDB engine is absent. */
  const fallbackTransform = async (op: TableOp, options?: JobOptions) => {
    checkJob(options?.signal);
    const source = sessionFile ?? (await readDocBlob(doc));
    if (!source) throw new Error("This file could not be read.");
    const { cap, message } = await transformCap();
    if (cap !== null && source.size > cap) throw new Error(message);
    const bytes = new Uint8Array(await source.arrayBuffer());
    reportProgress(options, { done: 0, total: bytes.length, label: "Transforming…" });
    const data = await readTable(bytes, doc.ext);
    const result = await transformSheet(bytes, doc.ext, 0, null, data.sheets[0]?.rows ?? [], op);
    reportProgress(options, { done: bytes.length, total: bytes.length, label: "Transformed" });
    return { rows: result.rows, totalRows: result.full?.length ?? result.rows.length, summary: result.summary };
  };
  /** The whole sheet as it stands: the edited preview merged with its base or the source. */
  const fullRows = async (rows: string[][], sheet: number | undefined, base?: string | null) =>
    sheet === undefined && !base ? rows : currentRows(await readDocBytes(doc), doc.ext, sheet ?? 0, baseRows(base), rows);
  const isEdited = (working: TableWorking) => original === null || signature(working.sheets) !== original;
  const host: TableHost = {
    async readTable(): Promise<TableData> {
      const data = await readTable(await readPreviewBytes(doc), doc.ext);
      original = signature(data.sheets);
      return data;
    },

    async open(options?: JobOptions): Promise<TableData> {
      if (delimited()) {
        const blob = await readDocBlob(doc);
        if (!blob) throw new Error("This file could not be read.");
        if (sessionOpen) {
          sessionOpen = false;
          await closeTableSession().catch(() => undefined);
        }
        const data = await openTableSession(blob, doc.ext, options);
        sessionOpen = true;
        sessionFile = blob;
        previewRows = data.sheets[0]?.rows ?? [];
        original = signature(data.sheets);
        return data;
      }
      // A workbook keeps the bounded whole-file read: the core has no streaming reader yet.
      if (sessionOpen) {
        sessionOpen = false;
        sessionFile = null;
        await closeTableSession().catch(() => undefined);
      }
      const data = await readTable(await readPreviewBytes(doc), doc.ext);
      previewRows = data.sheets[0]?.rows ?? [];
      original = signature(data.sheets);
      return data;
    },

    async rows(from: number, count: number): Promise<string[][]> {
      if (sessionOpen) return tableSessionRows(from, count);
      const start = Math.max(0, Math.floor(from));
      return previewRows.slice(start, start + Math.max(0, Math.min(200, Math.floor(count))));
    },

    async savePatch(patch: Record<string, string>, options?: JobOptions): Promise<boolean> {
      if (!sessionOpen || !delimited()) throw new Error("Saving edits needs a CSV or TSV file.");
      let blob: Blob;
      try {
        blob = await saveTablePatch(patch, options);
      } catch (error) {
        if (isJobCancelled(error)) return false;
        throw error;
      }
      const canWriteInPlace = doc.source !== "sample" && !doc.link && !doc.sessionOnly;
      if (canWriteInPlace) {
        try {
          // `readDocBlob` prefers `blobKey` (a staged restore), so write where reads look.
          await saveDocBlobStreamed(doc.blobKey ?? doc.id, blob, options);
        } catch (error) {
          if (isJobCancelled(error)) return false;
          throw error;
        }
        updateDocMeta(doc.id, { size: blob.size, updatedAt: Date.now() });
        // The open index still describes the old bytes; point it at the saved file.
        try {
          await openTableSession(blob, doc.ext);
          sessionFile = blob;
        } catch {
          sessionOpen = false;
        }
        return true;
      }
      const added = await addGeneratedDoc(exportName(doc.name, doc.ext), blob, "table", doc.ext);
      showToast(`Added ${added.name} to Files.`, [
        { label: ACTIONS.openFile, run: () => openFile(added) },
        { label: ACTIONS.download, run: () => downloadBlob(blob, added.name) },
      ]);
      return true;
    },

    async close() {
      sessionOpen = false;
      sessionFile = null;
      previewRows = [];
      await closeTableSession().catch(() => undefined);
    },

    async duckdbTransform(op: TableOp, options?: JobOptions) {
      if (delimited()) {
        const blob = await readDocBlob(doc);
        if (!blob) throw new Error("This file could not be read.");
        const { cap, message } = await transformCap();
        if (cap !== null && blob.size > cap) throw new Error(message);
        let engineError: unknown = null;
        const header = "header" in op ? op.header : true;
        try {
          // Lane 3E's out-of-core engine, loaded only when a whole-table op runs.
          const { duckdbTransform } = await import("../../desk/duckdbCore");
          const result = await duckdbTransform(sessionFile ?? blob, op, {
            ...options,
            header,
            delimiter: doc.ext === "tsv" ? "\t" : ",",
          });
          // SQL always writes a header line into a CSV result; without a header it names the
          // columns "column0…", so drop that line before the session indexes the result.
          let resultCsv = result.csv;
          if (!header) {
            const head = new Uint8Array(await result.csv.slice(0, Math.min(64 * 1024, result.csv.size)).arrayBuffer());
            const newline = head.indexOf(0x0a);
            if (newline >= 0) resultCsv = result.csv.slice(newline + 1);
          }
          // The result becomes the open session, so `rows` pages the transformed sheet and
          // Save writes it. DuckDB reports data rows; a header row counts as row 0 here.
          await openTableSession(resultCsv, "csv");
          sessionOpen = true;
          sessionFile = resultCsv;
          previewRows = result.rows;
          trackEvent("file_edit", `table:duckdb_${op.kind}`);
          return {
            rows: result.rows,
            totalRows: result.totalRows + (header ? 1 : 0),
            summary: result.summary,
          };
        } catch (error) {
          if (isJobCancelled(error)) throw error;
          reportError(error, { subsystem: "duckdb", operation: `fallback_${op.kind}`, kind: doc.kind, ext: doc.ext });
          engineError = error;
        }
        // The file is under the cap, so the in-memory fallback can still run it.
      }
      return fallbackTransform(op, options);
    },

    async loadWorking(): Promise<TableWorking | null> {
      const copy = await loadWorking(doc.id);
      if (copy?.kind !== "table") return null;
      if (Array.isArray(copy.sheets) && copy.sheets.length) {
        for (const [id, rows] of Object.entries(copy.bases ?? {})) bases.set(id, rows);
        return {
          sheets: copy.sheets,
          activeSheet: Math.min(Math.max(0, copy.activeSheet ?? 0), copy.sheets.length - 1),
          format: copy.format ?? doc.ext.toUpperCase(),
          delimiter: copy.delimiter ?? (doc.ext === "tsv" ? "\t" : ","),
        };
      }
      if (Array.isArray(copy.rows)) {
        const sheets: TableSheet[] = [{ name: "Data", rows: copy.rows, truncated: false }];
        return {
          sheets,
          activeSheet: 0,
          format: copy.format ?? (doc.ext === "tsv" ? "TSV" : "CSV"),
          delimiter: copy.delimiter ?? (doc.ext === "tsv" ? "\t" : ","),
        };
      }
      return null;
    },

    noteChange(working: TableWorking) {
      setEdited(doc.id, isEdited(working));
    },

    async saveWorking(working: TableWorking): Promise<void> {
      const edited = isEdited(working);
      setEdited(doc.id, edited);
      await saveWorking({
        edited,
        docId: doc.id,
        kind: "table",
        rows: working.sheets[working.activeSheet]?.rows ?? [],
        delimiter: working.delimiter,
        sheets: working.sheets,
        bases: Object.fromEntries(
          working.sheets.flatMap((sheet) => (sheet.base && bases.has(sheet.base) ? [[sheet.base, bases.get(sheet.base)!]] : [])),
        ),
        activeSheet: working.activeSheet,
        format: working.format,
        updatedAt: Date.now(),
      });
    },

    async exportCsv(rows, delimiter, suggestedName, sheet, base): Promise<boolean> {
      downloadCsv(await fullRows(rows, sheet, base), delimiter, suggestedName);
      trackEvent("file_export", "table:csv");
      return true;
    },

    async exportAllCsv(list) {
      for (const item of list) {
        const full = await fullRows(item.rows, item.sheet, item.base);
        await addGeneratedDoc(item.name, new Blob([csvText(full, ",")], { type: "text/csv" }), "table", "csv");
      }
      trackEvent("file_export", "table:all_csv", list.length);
      showToast(`Added ${list.length} CSV files from ${doc.name} to Files.`, [
        { label: ACTIONS.showInFiles, run: () => { const { w, h } = get(deskMetrics); openPage("files", w, h); } },
      ]);
      return true;
    },

    async transform({ sheet, rows, truncated, base, op, dryRun }) {
      const result = truncated || base
        ? await transformSheet(await readDocBytes(doc), doc.ext, sheet, baseRows(base), rows, op)
        : await transformRows(rows, op);
      if (!dryRun) trackEvent("file_edit", `table:${op.kind}`);
      return {
        rows: result.rows,
        truncated: result.truncated,
        base: result.full && !dryRun ? keepBase(result.full) : null,
        summary: result.summary,
      };
    },

    async convert({ sheet, rows, truncated, base, format, options, name }) {
      const full = await fullRows(rows, truncated ? sheet : undefined, base);
      const target = CONVERTED[format];
      const bytes = format === "pdf" ? await typesetTable(await typstTableData(full, options)) : await writeRows(full, format, options);
      const added = await addGeneratedDoc(name, blobOf(bytes, target.type), target.kind, target.ext);
      trackEvent("file_convert", `${doc.ext}-to-${format}`);
      showToast(`Added ${added.name} to Files.`, [
        { label: ACTIONS.openFile, run: () => openFile(added) },
        { label: ACTIONS.download, run: () => downloadBlob(blobOf(bytes, target.type), added.name) },
      ]);
      return true;
    },

    async convertPreview(rows, format, options) {
      return new TextDecoder().decode(await writeRows(rows, format, options));
    },

    async columnStats({ sheet, rows, truncated, base, header, decimalComma }) {
      return columnStats(await fullRows(rows, truncated ? sheet : undefined, base), header, decimalComma);
    },

    async saveWorkbook(list, options) {
      // The browser keeps the working copy; Save writes it now and offers the workbook itself.
      const sheets: [string, string[][]][] = [];
      for (const item of list) sheets.push([item.name, await fullRows(item.rows, item.sheet, item.base)]);
      const name = doc.ext === "xlsx" ? doc.name : exportName(doc.name, "xlsx");
      showToast("Saved in this browser.", [
        {
          label: "Download as XLSX",
          run: () => void writeWorkbook(sheets, options).then(
            (bytes) => {
              trackEvent("file_export", "table:xlsx");
              downloadBlob(blobOf(bytes, XLSX_TYPE), name);
            },
            (err) => {
              reportError(err, { subsystem: "table", operation: "write_workbook", kind: doc.kind, ext: doc.ext });
              showToast(err instanceof Error ? err.message : String(err));
            },
          ),
        },
      ]);
      return true;
    },

    async pickTables(multiple) {
      const files = await selectFiles(TABLE_ACCEPT, multiple);
      const out = [];
      for (const file of files) {
        const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
        let rows: string[][];
        try {
          rows = await readFirstSheet(new Uint8Array(await file.arrayBuffer()), extension);
        } catch (err) {
          reportError(err, { subsystem: "table", operation: "pick_tables", kind: "table", ext: extension });
          showToast(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        const id = `p${(nextPick += 1)}`;
        picked.set(id, { name: file.name, rows });
        out.push({ id, name: file.name, columns: rows[0] ?? [] });
      }
      return out;
    },

    async combinePreview({ sheet, rows, truncated, base, header, files, op }) {
      const others = files.flatMap((id) => (picked.has(id) ? [picked.get(id)!] : []));
      return combinePreview(await fullRows(rows, truncated ? sheet : undefined, base), doc.name, header, others, op);
    },

    async combine({ sheet, rows, truncated, base, header, files, op }) {
      const others = files.flatMap((id) => (picked.has(id) ? [picked.get(id)!] : []));
      const outputs = await combineOutputs(await fullRows(rows, truncated ? sheet : undefined, base), doc.name, header, others, op);
      const written: { name: string; bytes: Uint8Array; added: Doc }[] = [];
      for (const [name, data] of outputs) {
        const ext = (name.split(".").pop() ?? "csv") as "csv" | "tsv" | "xlsx";
        const target = CONVERTED[ext];
        const bytes = await writeRows(data, ext, { header, typed: true, table_name: "", create_table: false, title: "" });
        const added = await addGeneratedDoc(name, blobOf(bytes, target.type), target.kind, target.ext);
        written.push({ name: added.name, bytes, added });
      }
      trackEvent("file_edit", `table:combine_${op.kind}`);
      if (written.length === 1) {
        const [{ bytes, added }] = written;
        const type = CONVERTED[(added.ext as "csv" | "tsv" | "xlsx")]?.type ?? "application/octet-stream";
        showToast(`Added ${added.name} to Files.`, [
          { label: ACTIONS.openFile, run: () => openFile(added) },
          { label: ACTIONS.download, run: () => downloadBlob(blobOf(bytes, type), added.name) },
        ]);
        return true;
      }
      const stem = doc.name.replace(/\.[^.]+$/, "");
      showToast(`Added ${written.length} files from ${doc.name} to Files.`, [
        { label: "Show All", run: () => { const { w, h } = get(deskMetrics); openPage("files", w, h); } },
        {
          label: "Download All (.zip)",
          run: () =>
            void import("../../desk/archiveCore")
              .then(({ createArchive }) => createArchive("zip", written.map((file) => ({ name: file.added.name, bytes: file.bytes, dir: false }))))
              .then((zip) => downloadZip(zip, `${stem} parts.zip`), (err) => {
                reportError(err, { subsystem: "table", operation: "combine_zip", kind: doc.kind, ext: doc.ext });
                showToast(err instanceof Error ? err.message : String(err));
              }),
        },
      ]);
      return true;
    },

    async ask(message, _okLabel) {
      return window.confirm(message);
    },

    async save(rows, delimiter, sheet, base) {
      // The browser keeps the working copy; Save writes it now and offers the file itself.
      const delimited = doc.ext === "csv" || doc.ext === "tsv";
      const name = delimited ? doc.name : exportName(doc.name, "csv");
      showToast("Saved in this browser.", [
        { label: delimited ? ACTIONS.download : "Download as CSV", run: () => void host.exportCsv(rows, delimiter, name, sheet, base) },
      ]);
      return true;
    },

    notify(message: string): void {
      showToast(message);
    },

    showMenu(x: number, y: number, items: WorkspaceMenuItem[]): void {
      openMenu(x, y, items);
    },
  };
  return wrapHostErrors("table", host, { kind: doc.kind, ext: doc.ext });
}
