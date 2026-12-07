// The DuckDB SQL for whole-table sort, filter and dedupe (docs/LARGE_FILES_PLAN.md Phase 3).
//
// This mirrors apps/desktop/src-tauri/src/duckdb.rs. The preview grid only holds part of a
// large CSV; DuckDB reads the stored Blob out of core, so the table never becomes one big
// JavaScript array. Every operation writes a new CSV; the source is never touched.

import type { SortKey, TableOp, TextTest, TransformSummary } from "../workspaces/transforms";

export type ColumnKind = "number" | "date" | "text";

export const PREVIEW_ROWS = 200;

export interface BuiltQuery {
  query: string;
  /** A query that returns how many rows changed place, for a sort. */
  changed?: string;
  /** True when the result has exactly as many rows as the source. */
  sameRows?: boolean;
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** A delimiter option from the sheet ("\t", "tab", ",", ";") as one CSV character. */
export function delimiterChar(delimiter: string): string {
  switch (delimiter) {
    case "":
    case "comma":
    case ",":
      return ",";
    case "tab":
    case "\\t":
    case "\t":
      return "\t";
    case "semicolon":
    case ";":
      return ";";
    case "pipe":
    case "|":
      return "|";
    default:
      return delimiter.charAt(0) || ",";
  }
}

export function columnRef(columns: readonly string[], index: number): string {
  const name = columns[index];
  if (name === undefined) throw new Error("That column is not in this sheet.");
  return quoteIdent(name);
}

function valueExpr(column: string): string {
  return `coalesce(${column}, '')`;
}

function numericExpr(column: string): string {
  const value = valueExpr(column);
  return `TRY_CAST(replace(regexp_replace(regexp_replace(trim(${value}), '^[$€£¥]', ''), '%$', ''), ',', '') AS DOUBLE)`;
}

function dateExpr(column: string): string {
  const value = valueExpr(column);
  return `TRY_CAST(trim(${value}) AS TIMESTAMP)`;
}

/** Natural order: the leading text, then the first number, then the whole value. */
function naturalExprs(column: string): string[] {
  const value = valueExpr(column);
  return [
    `regexp_extract(lower(${value}), '^([^0-9]*)')`,
    `coalesce(TRY_CAST(regexp_extract(lower(${value}), '([0-9]+)') AS HUGEINT), -1)`,
    `lower(${value})`,
  ];
}

export function sourceViewSql(fileName: string, header: boolean, delimiter: string): string {
  return `CREATE OR REPLACE VIEW source AS SELECT * FROM read_csv_auto(${quoteLiteral(fileName)}, header=${header}, delim=${quoteLiteral(delimiterChar(delimiter))}, all_varchar=true, sample_size=-1)`;
}

export function sortOrder(
  columns: readonly string[],
  keys: readonly SortKey[],
  kinds: readonly ColumnKind[],
): string {
  if (keys.length === 0) throw new Error("Choose a column to sort by.");
  const parts: string[] = [];
  keys.forEach((key, index) => {
    const column = columnRef(columns, key.column);
    const value = valueExpr(column);
    // Empty cells stay at the bottom in both directions, as core-table does.
    parts.push(`(${value} = '') ASC`);
    const direction = key.descending ? "DESC" : "ASC";
    const kind = kinds[index] ?? "text";
    if (kind === "number") {
      parts.push(`${numericExpr(column)} ${direction} NULLS LAST`);
    } else if (kind === "date") {
      parts.push(`${dateExpr(column)} ${direction} NULLS LAST`);
    } else {
      for (const expression of naturalExprs(column)) {
        parts.push(`${expression} ${direction}`);
      }
    }
  });
  return parts.join(", ");
}

export function sortQuery(order: string): string {
  return `SELECT * FROM source ORDER BY ${order}`;
}

/** How many rows changed place. This is what core-table's stable sort reports. */
export function sortChangedQuery(order: string): string {
  return `WITH ordered AS (SELECT row_number() OVER () AS __ef_pos, * FROM source), sorted AS (SELECT __ef_pos, row_number() OVER (ORDER BY ${order}) AS __ef_new FROM ordered) SELECT count(*) AS n FROM sorted WHERE __ef_pos <> __ef_new`;
}

export function filterPredicate(
  columns: readonly string[],
  column: number,
  test: TextTest,
  value: string,
  ignoreCase: boolean,
): string {
  const cell = valueExpr(columnRef(columns, column));
  switch (test) {
    case "is-empty":
      return `trim(${cell}) = ''`;
    case "contains":
      return ignoreCase
        ? `contains(lower(${cell}), lower(${quoteLiteral(value)}))`
        : `contains(${cell}, ${quoteLiteral(value)})`;
    case "equals":
      return ignoreCase
        ? `lower(trim(${cell})) = lower(${quoteLiteral(value.trim())})`
        : `trim(${cell}) = ${quoteLiteral(value.trim())}`;
    case "starts-with":
      return ignoreCase
        ? `starts_with(lower(ltrim(${cell})), lower(${quoteLiteral(value.trimStart())}))`
        : `starts_with(ltrim(${cell}), ${quoteLiteral(value.trimStart())})`;
  }
}

export function filterQuery(
  columns: readonly string[],
  column: number,
  test: TextTest,
  value: string,
  keep: boolean,
  ignoreCase: boolean,
): string {
  if (test !== "is-empty" && value.length === 0) throw new Error("Type the text to look for.");
  const predicate = filterPredicate(columns, column, test, value, ignoreCase);
  return `SELECT * FROM source WHERE ${keep ? predicate : `NOT (${predicate})`}`;
}

export function dedupeQuery(
  columns: readonly string[],
  selected: readonly number[],
  ignoreCase: boolean,
): string {
  for (const column of selected) columnRef(columns, column);
  const indexes = selected.length > 0
    ? [...new Set(selected)].sort((left, right) => left - right)
    : columns.map((_, index) => index);
  if (indexes.length === 0) throw new Error("That sheet has no columns.");
  const keys = indexes.map((index) => {
    const value = valueExpr(columnRef(columns, index));
    return ignoreCase ? `lower(${value})` : value;
  });
  const output = columns.map(quoteIdent).join(", ");
  return `SELECT ${output} FROM (SELECT row_number() OVER () AS __ef_ord, * FROM source) QUALIFY row_number() OVER (PARTITION BY ${keys.join(", ")} ORDER BY __ef_ord) = 1 ORDER BY __ef_ord`;
}

/** Whether each sort key is numbers, ISO dates or text, plus the source row count. */
export function kindQuery(columns: readonly string[], keys: readonly SortKey[]): string {
  const selects = ["count(*) AS __ef_total"];
  keys.forEach((key, index) => {
    const column = columnRef(columns, key.column);
    const value = valueExpr(column);
    selects.push(`count(*) FILTER (WHERE trim(${value}) <> '') AS k${index}_non_empty`);
    selects.push(`count(*) FILTER (WHERE trim(${value}) <> '' AND ${numericExpr(column)} IS NULL) AS k${index}_non_numeric`);
    selects.push(`count(*) FILTER (WHERE trim(${value}) <> '' AND ${dateExpr(column)} IS NULL) AS k${index}_non_date`);
  });
  return `SELECT ${selects.join(", ")} FROM source`;
}

export function kindFromCounts(nonEmpty: number, nonNumeric: number, nonDate: number): ColumnKind {
  if (nonEmpty === 0) return "text";
  if (nonNumeric === 0) return "number";
  if (nonDate === 0) return "date";
  return "text";
}

/** Whether DuckDB handles this operation. The other transforms stream row by row. */
export function isWholeTableOp(op: TableOp): boolean {
  return (
    op.kind === "sort-rows" ||
    op.kind === "filter-rows" ||
    op.kind === "remove-duplicate-rows"
  );
}

/** The progress line for the query stage. */
export function stageLabel(op: TableOp): string {
  switch (op.kind) {
    case "sort-rows":
      return "Sorting rows…";
    case "filter-rows":
      return "Filtering rows…";
    case "remove-duplicate-rows":
      return "Removing duplicate rows…";
    default:
      return "Working…";
  }
}

export function countSql(query: string): string {
  return `SELECT count(*) AS n FROM (${query}) AS result`;
}

export function copySql(query: string, outputName: string, header: boolean): string {
  return `COPY (${query}) TO ${quoteLiteral(outputName)} (FORMAT CSV, ${header ? "HEADER, " : ""}DELIMITER ',')`;
}

export function bodyQuery(
  op: TableOp,
  columns: readonly string[],
  kinds: readonly ColumnKind[] = [],
): BuiltQuery {
  switch (op.kind) {
    case "sort-rows": {
      const order = sortOrder(columns, op.keys, kinds);
      return { query: sortQuery(order), changed: sortChangedQuery(order), sameRows: true };
    }
    case "filter-rows":
      return { query: filterQuery(columns, op.column, op.test, op.value, op.keep, op.ignore_case) };
    case "remove-duplicate-rows":
      return { query: dedupeQuery(columns, op.columns, op.ignore_case) };
    default:
      throw new Error("Not available yet.");
  }
}

function groupDigits(value: number): string {
  return value.toLocaleString("en-US");
}

function plural(count: number, one: string, many: string): string {
  return `${groupDigits(count)} ${count === 1 ? one : many}`;
}

export function summaryFor(op: TableOp, changed: number): TransformSummary {
  switch (op.kind) {
    case "sort-rows":
      return changed === 0
        ? { changed, message: "Already in order" }
        : { changed, message: `Moved ${plural(changed, "row", "rows")}` };
    case "filter-rows":
      return changed === 0
        ? { changed, message: "No rows to remove" }
        : { changed, message: `Removed ${plural(changed, "row", "rows")}` };
    case "remove-duplicate-rows":
      return changed === 0
        ? { changed, message: "No duplicate rows" }
        : { changed, message: `Removed ${plural(changed, "duplicate row", "duplicate rows")}` };
    default:
      return { changed: 0, message: "Not available yet." };
  }
}
