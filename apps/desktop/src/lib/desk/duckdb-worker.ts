// DuckDB runs here, never on the page (docs/LARGE_FILES_PLAN.md Phase 3). The core only
// creates this worker on the first whole-table sort, filter or dedupe, so a desk that never
// uses those operations never downloads the 39 MB WASM bundle.

import * as duckdb from "@duckdb/duckdb-wasm";
import { engineAsset } from "./wasm";
import {
  PREVIEW_ROWS,
  bodyQuery,
  copySql,
  countSql,
  kindFromCounts,
  kindQuery,
  isWholeTableOp,
  quoteLiteral,
  sourceViewSql,
  stageLabel,
  summaryFor,
  type ColumnKind,
} from "./duckdbSql";
import type {
  DuckDbProgress,
  DuckDbTransformRequest,
  DuckDbTransformValue,
  DuckDbWorkerRequest,
  DuckDbWorkerResponse,
} from "./duckdbTypes";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<DuckDbWorkerRequest>) => void) | null;
  postMessage: (message: DuckDbWorkerResponse, transfer?: Transferable[]) => void;
};

function report(progress: DuckDbProgress): void {
  scope.postMessage({ type: "progress", progress });
}

let database: Promise<duckdb.AsyncDuckDB> | null = null;

function loadDatabase(onLoad: (done: number, total: number) => void): Promise<duckdb.AsyncDuckDB> {
  if (!database) {
    database = (async () => {
      const bundles: duckdb.DuckDBBundles = {
        mvp: {
          mainModule: engineAsset("duckdb", "duckdb-mvp.wasm"),
          mainWorker: engineAsset("duckdb", "duckdb-browser-mvp.worker.js"),
        },
        eh: {
          mainModule: engineAsset("duckdb", "duckdb-eh.wasm"),
          mainWorker: engineAsset("duckdb", "duckdb-browser-eh.worker.js"),
        },
      };
      const bundle = await duckdb.selectBundle(bundles);
      const instanceWorker = new Worker(bundle.mainWorker!);
      const logger = new duckdb.ConsoleLogger();
      const instance = new duckdb.AsyncDuckDB(logger, instanceWorker);
      await instance.instantiate(bundle.mainModule, bundle.pthreadWorker, (progress) => {
        onLoad(progress.bytesLoaded, progress.bytesTotal);
      });
      return instance;
    })().catch((error) => {
      database = null;
      throw error;
    });
  }
  return database;
}

async function columnsOf(connection: duckdb.AsyncDuckDBConnection): Promise<string[]> {
  const table = await connection.query("DESCRIBE SELECT * FROM source");
  return table.toArray().map((row) => String(row.toArray()[0] ?? ""));
}

async function scalar(connection: duckdb.AsyncDuckDBConnection, sql: string): Promise<number> {
  const table = await connection.query(sql);
  const values = table.get(0)?.toArray() ?? [];
  return Number(values[0] ?? 0);
}

function kindsFrom(values: unknown[], count: number): ColumnKind[] {
  const kinds: ColumnKind[] = [];
  for (let index = 0; index < count; index += 1) {
    const base = 1 + index * 3;
    kinds.push(
      kindFromCounts(
        Number(values[base] ?? 0),
        Number(values[base + 1] ?? 0),
        Number(values[base + 2] ?? 0),
      ),
    );
  }
  return kinds;
}

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

async function rowsOf(
  connection: duckdb.AsyncDuckDBConnection,
  output: string,
  header: boolean,
  columns: string[],
): Promise<string[][]> {
  const limit = header ? PREVIEW_ROWS - 1 : PREVIEW_ROWS;
  const table = await connection.query(
    `SELECT * FROM read_csv_auto(${quoteLiteral(output)}, header=${header}, all_varchar=true, delim=',') LIMIT ${limit}`,
  );
  const rows: string[][] = header ? [columns] : [];
  for (const row of table.toArray()) {
    rows.push(row.toArray().map(text));
  }
  return rows;
}

function csvLine(values: unknown[]): string {
  return values
    .map((value) => {
      const cell = text(value);
      return /[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
    })
    .join(",") + "\n";
}

/** Stream the result in chunks instead of writing one 1 GB file into the WASM heap. */
async function streamCsv(
  connection: duckdb.AsyncDuckDBConnection,
  query: string,
  header: boolean,
  columns: string[],
  totalRows: number,
): Promise<string[][]> {
  const stream = await connection.send(query);
  const preview: string[][] = header ? [columns] : [];
  let buffer: string[] = [];
  let buffered = 0;
  let written = 0;
  let first = true;
  for await (const batch of stream) {
    if (first) {
      if (header) buffer.push(csvLine(columns));
      first = false;
    }
    for (const row of batch.toArray()) {
      const values = row.toArray();
      if (preview.length < PREVIEW_ROWS) preview.push(values.map(text));
      buffer.push(csvLine(values));
      buffered += 1;
      written += 1;
      if (buffered >= 20000) {
        scope.postMessage({ type: "chunk", data: buffer.join("") });
        buffer = [];
        buffered = 0;
      }
    }
    report({ done: written, total: totalRows, label: "Writing the result…" });
  }
  if (buffer.length) scope.postMessage({ type: "chunk", data: buffer.join("") });
  report({ done: totalRows, total: totalRows, label: "Writing the result…" });
  return preview;
}

let sequence = 0;

async function run(request: DuckDbTransformRequest): Promise<DuckDbTransformValue> {
  if (!isWholeTableOp(request.op)) throw new Error("Not available yet.");
  report({ done: 0, label: "Loading DuckDB…" });
  const instance = await loadDatabase((done, total) => {
    report({ done, total, label: "Loading DuckDB…" });
  });
  report({ done: 0, label: "Reading the table…" });

  const connection = await instance.connect();
  const stamp = (sequence += 1);
  const input = `input-${stamp}.csv`;
  const output = `result-${stamp}.csv`;
  // Over 128 MB the result is streamed as CSV chunks; the WASM heap cannot hold a 1 GB
  // result next to its query state.
  const streaming = request.file.size > 128 * 1024 * 1024;
  try {
    await instance.registerFileHandle(
      input,
      request.file,
      duckdb.DuckDBDataProtocol.BROWSER_FILEREADER,
      true,
    );
    await connection.query(sourceViewSql(input, request.header, request.delimiter));
    const columns = await columnsOf(connection);
    if (columns.length === 0) throw new Error("This table has no columns.");
    report({ done: 0, label: stageLabel(request.op) });

    let kinds: ColumnKind[] = [];
    let sourceRows: number;
    if (request.op.kind === "sort-rows") {
      const table = await connection.query(kindQuery(columns, request.op.keys));
      const values = table.get(0)?.toArray() ?? [];
      sourceRows = Number(values[0] ?? 0);
      kinds = kindsFrom(values, request.op.keys.length);
    } else {
      sourceRows = await scalar(connection, "SELECT count(*) AS n FROM source");
    }

    const built = bodyQuery(request.op, columns, kinds);
    const totalRows = built.sameRows
      ? sourceRows
      : await scalar(connection, countSql(built.query));
    const changed = built.changed
      ? await scalar(connection, built.changed)
      : Math.max(0, sourceRows - totalRows);
    const summary = summaryFor(request.op, changed);

    report({ done: 0, total: totalRows, label: "Writing the result…" });
    if (streaming) {
      const rows = await streamCsv(connection, built.query, request.header, columns, totalRows);
      return { rows, totalRows, summary };
    }

    await connection.query(copySql(built.query, output, request.header));
    report({ done: totalRows, total: totalRows, label: "Writing the result…" });

    const rows = await rowsOf(connection, output, request.header, columns);
    const bytes = await instance.copyFileToBuffer(output);
    const csv = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? (bytes.buffer as ArrayBuffer)
      : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    return { rows, totalRows, summary, csv };
  } finally {
    await connection.close().catch(() => undefined);
    await instance.dropFile(input).catch(() => undefined);
    if (!streaming) await instance.dropFile(output).catch(() => undefined);
  }
}

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type !== "transform") return;
  void run(message.request).then(
    (result) => scope.postMessage(
      { type: "done", result },
      result.csv instanceof ArrayBuffer ? [result.csv] : [],
    ),
    (error: unknown) => {
      scope.postMessage({
        type: "failed",
        message: error instanceof Error ? error.message : String(error),
      });
    },
  );
};
