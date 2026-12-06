import type { Doc } from "../../desk/types";
import { loadWorking, readDocBytes, saveWorking } from "../../desk/storage";
import { openMenu } from "../../desk/menu";
import { showToast } from "../../desk/ui";
import { readTable, rowsForExport } from "../../desk/tableCore";
import type {
  TableData,
  TableHost,
  TableSheet,
  TableWorking,
  WorkspaceMenuItem,
} from "../../workspaces/contracts";

function downloadCsv(rows: string[][], delimiter: string, name: string) {
  const text = rows.map((row) => row.map((cell) => {
    const value = String(cell ?? "");
    return value.includes(delimiter) || /["\n\r]/.test(value) || /^\s|\s$/.test(value)
      ? `"${value.replaceAll('"', '""')}"`
      : value;
  }).join(delimiter)).join("\r\n");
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

export function createWebTableHost(doc: Doc): TableHost {
  return {
    async readTable(): Promise<TableData> {
      return readTable(await readDocBytes(doc), doc.ext);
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

    async saveWorking(working: TableWorking): Promise<void> {
      await saveWorking({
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

    notify(message: string): void {
      showToast(message);
    },

    showMenu(x: number, y: number, items: WorkspaceMenuItem[]): void {
      openMenu(x, y, items);
    },
  };
}
