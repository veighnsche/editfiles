// Batch for text and spreadsheet files (docs/REDESIGN.md 9.5): the changes it offers, which
// engine runs each one on which file, and the suffix outputs get. The Mac app's command
// (src-tauri/src/batch_data.rs) follows the same rules.

import type { DataBatchOperation } from "./contracts";
import { textFormatFor } from "../transforms.ts";

export const DATA_TABLE_EXTENSIONS = ["csv", "tsv", "xlsx", "xls", "ods"];
const WORKBOOKS = ["xlsx", "xls", "ods"];

export interface DataOperation {
  value: DataBatchOperation;
  label: string;
  /** Added to each output's name: "notes-utf8.txt". */
  suffix: string;
  /** The start button's verb: "Convert 12 files to UTF-8". */
  job: string;
  hint: string;
}

export const DATA_OPERATIONS: DataOperation[] = [
  { value: "utf8", label: "Convert to UTF-8", suffix: "utf8", job: "Convert {n} to UTF-8", hint: "Text in other encodings is written as UTF-8. Files that already are UTF-8 are skipped." },
  { value: "lf", label: "Use LF line endings", suffix: "lf", job: "Use LF line endings in {n}", hint: "Line endings become LF, as on Mac and Linux. Files that already use LF are skipped." },
  { value: "crlf", label: "Use CRLF line endings", suffix: "crlf", job: "Use CRLF line endings in {n}", hint: "Line endings become CRLF, as on Windows. Files that already use CRLF are skipped." },
  { value: "trim", label: "Trim spaces", suffix: "trimmed", job: "Trim spaces in {n}", hint: "Spreadsheets: spaces at the start and end of every cell. Text: spaces at the end of every line." },
  { value: "remove-empty", label: "Remove empty lines", suffix: "no-empty", job: "Remove empty lines from {n}", hint: "Text: lines with nothing but spaces. Spreadsheets: rows with no values." },
  { value: "pretty-json", label: "Pretty-print JSON", suffix: "pretty", job: "Pretty-print {n}", hint: "JSON indented with two spaces. Numbers and key order stay as they are. Other files are skipped." },
  { value: "csv-tsv", label: "CSV ↔ TSV", suffix: "converted", job: "Convert {n}", hint: "CSV files become TSV and TSV files become CSV." },
  { value: "to-json", label: "CSV to JSON", suffix: "converted", job: "Convert {n} to JSON", hint: "Each row becomes an object named by the header row. Workbooks use their first sheet." },
  { value: "to-xlsx", label: "CSV to XLSX", suffix: "converted", job: "Convert {n} to XLSX", hint: "An XLSX workbook with one sheet. Numbers are stored as numbers." },
];

export function dataOperation(value: DataBatchOperation): DataOperation {
  return DATA_OPERATIONS.find((item) => item.value === value) ?? DATA_OPERATIONS[0];
}

/**
 * Which engine runs `operation` on a file with `ext`, or why the file is skipped: a file
 * the change doesn't apply to is listed as skipped, not failed.
 */
export function dataEngine(operation: DataBatchOperation, ext: string): "table" | "text" | { skip: string } {
  const table = DATA_TABLE_EXTENSIONS.includes(ext);
  if (operation === "csv-tsv" || operation === "to-json" || operation === "to-xlsx") {
    if (operation === "csv-tsv" && ext !== "csv" && ext !== "tsv") return { skip: "Not a CSV or TSV file" };
    return table ? "table" : { skip: "Not a spreadsheet file" };
  }
  if (operation === "trim" || operation === "remove-empty") return table ? "table" : "text";
  if (WORKBOOKS.includes(ext)) return { skip: "Workbooks have no encoding or line endings to change" };
  if (operation === "pretty-json" && textFormatFor(ext) !== "json") return { skip: "Not a JSON file" };
  return "text";
}

/** The extension an output gets, for the name example before the engine runs. */
export function dataOutputExtension(operation: DataBatchOperation, ext: string): string {
  if (operation === "csv-tsv") return ext === "tsv" ? "csv" : "tsv";
  if (operation === "to-json") return "json";
  if (operation === "to-xlsx") return "xlsx";
  if ((operation === "trim" || operation === "remove-empty") && WORKBOOKS.includes(ext)) return "xlsx";
  return ext;
}
