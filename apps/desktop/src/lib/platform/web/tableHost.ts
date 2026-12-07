import { get } from "svelte/store";
import type { Doc } from "../../desk/types";
import { addGeneratedDoc, deskMetrics, openPage } from "../../desk/state";
import { loadWorking, readDocBytes, saveWorking } from "../../desk/storage";
import { openMenu } from "../../desk/menu";
import { showToast } from "../../desk/ui";
import { setEdited } from "../../desk/edited";
import { readTable, rowsForExport } from "../../desk/tableCore";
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

const signature = (sheets: { rows: string[][] }[]) => JSON.stringify(sheets.map((sheet) => sheet.rows));

export function createWebTableHost(doc: Doc): TableHost {
  let original: string | null = null;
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
        activeSheet: working.activeSheet,
        format: working.format,
        updatedAt: Date.now(),
      });
    },

    async exportCsv(rows, delimiter, suggestedName, sheet): Promise<boolean> {
      const full = sheet === undefined
        ? rows
        : await rowsForExport(await readDocBytes(doc), doc.ext, sheet, rows);
      downloadCsv(full, delimiter, suggestedName);
      return true;
    },

    async exportAllCsv(list) {
      const bytes = list.length ? await readDocBytes(doc) : null;
      for (const item of list) {
        const full = item.sheet === undefined || !bytes ? item.rows : await rowsForExport(bytes, doc.ext, item.sheet, item.rows);
        await addGeneratedDoc(item.name, new Blob([csvText(full, ",")], { type: "text/csv" }), "table", "csv");
      }
      showToast(`Added ${list.length} CSV files from ${doc.name} to Files.`, [
        { label: ACTIONS.showInFiles, run: () => { const { w, h } = get(deskMetrics); openPage("files", w, h); } },
      ]);
      return true;
    },

    async save(rows, delimiter, sheet) {
      // The browser keeps the working copy; Save writes it now and offers the file itself.
      const delimited = doc.ext === "csv" || doc.ext === "tsv";
      const name = delimited ? doc.name : exportName(doc.name, "csv");
      showToast("Saved in this browser.", [
        { label: delimited ? ACTIONS.download : "Download as CSV", run: () => void host.exportCsv(rows, delimiter, name, sheet) },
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
