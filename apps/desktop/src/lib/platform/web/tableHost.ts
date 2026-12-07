import { get } from "svelte/store";
import type { Doc } from "../../desk/types";
import { addGeneratedDoc, deskMetrics, openPage } from "../../desk/state";
import { loadWorking, readDocBytes, saveWorking } from "../../desk/storage";
import { openMenu } from "../../desk/menu";
import { showToast } from "../../desk/ui";
import { setEdited } from "../../desk/edited";
import { currentRows, readTable, transformRows, transformSheet } from "../../desk/tableCore";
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
  const blob = new Blob([text], {
    type: delimiter === "\t" ? "text/tab-separated-values" : "text/csv",
  });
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

export function createWebTableHost(doc: Doc): TableHost {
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
  /** The whole sheet as it stands: the edited preview merged with its base or the source. */
  const fullRows = async (rows: string[][], sheet: number | undefined, base?: string | null) =>
    sheet === undefined && !base ? rows : currentRows(await readDocBytes(doc), doc.ext, sheet ?? 0, baseRows(base), rows);
  const isEdited = (working: TableWorking) => original === null || signature(working.sheets) !== original;
  const host: TableHost = {
    async readTable(): Promise<TableData> {
      const data = await readTable(await readDocBytes(doc), doc.ext);
      original = signature(data.sheets);
      return data;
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
      return true;
    },

    async exportAllCsv(list) {
      for (const item of list) {
        const full = await fullRows(item.rows, item.sheet, item.base);
        await addGeneratedDoc(item.name, new Blob([csvText(full, ",")], { type: "text/csv" }), "table", "csv");
      }
      showToast(`Added ${list.length} CSV files from ${doc.name} to Files.`, [
        { label: ACTIONS.showInFiles, run: () => { const { w, h } = get(deskMetrics); openPage("files", w, h); } },
      ]);
      return true;
    },

    async transform({ sheet, rows, truncated, base, op, dryRun }) {
      const result = truncated || base
        ? await transformSheet(await readDocBytes(doc), doc.ext, sheet, baseRows(base), rows, op)
        : await transformRows(rows, op);
      return {
        rows: result.rows,
        truncated: result.truncated,
        base: result.full && !dryRun ? keepBase(result.full) : null,
        summary: result.summary,
      };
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
  return host;
}
