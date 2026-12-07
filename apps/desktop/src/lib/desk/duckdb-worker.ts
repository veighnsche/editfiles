// DuckDB runs here, never on the page (docs/LARGE_FILES_PLAN.md Phase 3). The core only
// creates this worker on the first whole-table sort, filter or dedupe, so a desk that never
// uses those operations never downloads the 39 MB WASM bundle.

import * as duckdb from "@duckdb/duckdb-wasm";
import { wasmAssetUrl } from "./wasm";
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
/** Whether the database writes its files to OPFS instead of the WASM heap. */
let opfsDatabase = false;

function loadDatabase(onLoad: (done: number, total: number) => void): Promise<duckdb.AsyncDuckDB> {
  if (!database) {
    database = (async () => {
      const bundles: duckdb.DuckDBBundles = {
        mvp: {
          mainModule: wasmAssetUrl("desk-assets/duckdb/duckdb-mvp.wasm"),
          mainWorker: wasmAssetUrl("desk-assets/duckdb/duckdb-browser-mvp.worker.js"),
        },
        eh: {
          mainModule: wasmAssetUrl("desk-assets/duckdb/duckdb-eh.wasm"),
          mainWorker: wasmAssetUrl("desk-assets/duckdb/duckdb-browser-eh.worker.js"),
        },
      };
      const bundle = await duckdb.selectBundle(bundles);
      const instanceWorker = new Worker(bundle.mainWorker!);
      const logger = new duckdb.ConsoleLogger();
      const instance = new duckdb.AsyncDuckDB(logger, instanceWorker);
      await instance.instantiate(bundle.mainModule, bundle.pthreadWorker, (progress) => {
        onLoad(progress.bytesLoaded, progress.bytesTotal);
      });
      // A 1 GB result does not fit in the 32-bit WASM heap next to its query state.
      // Keep the database and its result files in OPFS, which the browser stores on disk.
      try {
        await instance.open({
          path: "opfs://editfiles-duckdb",
          accessMode: duckdb.DuckDBAccessMode.READ_WRITE,
          opfs: { fileHandling: "manual" },
        });
        opfsDatabase = true;
      } catch {
        opfsDatabase = false;
      }
      return instance;
    })().catch((error) => {
      database = null;
      throw error;
    });
  }
  return database;
}

/** Read a result DuckDB wrote to OPFS, without copying it through the WASM heap. */
async function readOpfsResult(name: string): Promise<Blob> {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(name);
  const file = await handle.getFile();
  // The File stays readable after the entry is removed; keeping the bytes out of OPFS
  // avoids leaving a second 1 GB copy behind.
  await root.removeEntry(name).catch(() => undefined);
  return file;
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
  // A large result goes to OPFS, which is on disk; the WASM heap cannot hold a 1 GB
  // result next to its query state.
  const useOpfs = opfsDatabase && request.file.size > 128 * 1024 * 1024;
  const outputName = `editfiles-result-${stamp}.csv`;
  const output = useOpfs ? `opfs://${outputName}` : `result-${stamp}.csv`;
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
    if (useOpfs) {
      // Register an empty OPFS file before COPY writes into it. Manual handling keeps
      // DuckDB from dropping the file when the statement finishes.
      const root = await navigator.storage.getDirectory();
      await root.getFileHandle(outputName, { create: true });
      await instance.registerOPFSFileName(`opfs://${outputName}`);
    }
    await connection.query(copySql(built.query, output, request.header));
    report({ done: totalRows, total: totalRows, label: "Writing the result…" });

    const rows = await rowsOf(connection, output, request.header, columns);
    // Free the query's working memory before the result is copied out. A 1 GB result
    // otherwise pushes the 32-bit WASM heap over its limit.
    await connection.query("DROP VIEW IF EXISTS source").catch(() => undefined);
    await connection.close().catch(() => undefined);
    await instance.dropFile(input).catch(() => undefined);
    let csv: ArrayBuffer | Blob;
    if (useOpfs) {
      csv = await readOpfsResult(outputName);
    } else {
      const bytes = await instance.copyFileToBuffer(output);
      csv = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    }
    return { rows, totalRows, summary, csv };
  } finally {
    await connection.close().catch(() => undefined);
    await instance.dropFile(input).catch(() => undefined);
    if (!useOpfs) await instance.dropFile(output).catch(() => undefined);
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
