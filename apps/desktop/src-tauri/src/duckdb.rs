//! Whole-table sort, filter and dedupe for very large delimited files
//! (docs/LARGE_FILES_PLAN.md Phase 3).
//!
//! The preview grid reads only the first part of a CSV. The Row-by-row edits stream, but
//! these three operations need every row in one place. DuckDB does that out of core, so a
//! 1 GB CSV never becomes a `Vec<Vec<String>>` in the app.
//!
//! The result is written as a new CSV; the source is never touched. Progress goes through
//! the shared `JobEvent` channel and Cancel interrupts the running query.

use crate::files::{available_path, canonical_file, finish_atomic, refuse_same_path, temp_sibling};
use crate::jobs::{Job, JobEvent};
use ::duckdb::{Connection, Error};
use editfiles_core_table::{SortKey, Summary, TableOp, TextTest};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

/// The first rows the panel shows. The same limit the grid preview uses.
const PREVIEW_ROWS: usize = 200;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuckDbResult {
    /// The new CSV, next to the source or at the caller's destination.
    pub path: String,
    /// The first 200 result rows. Includes the header row when `header` was true.
    pub rows: Vec<Vec<String>>,
    /// Every data row in the result, not counting the header.
    pub total_rows: u64,
    pub summary: Summary,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ColumnKind {
    Number,
    Date,
    Text,
}

// ---------- SQL text (pure, unit tested) ----------

fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn quote_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// A delimiter option from the sheet ("\t", "tab", ",", ";") as the one character the CSV
/// reader and writer use. Unknown values fall back to a comma.
fn delimiter_char(delimiter: &str) -> char {
    match delimiter {
        "" | "comma" | "," => ',',
        "tab" | "\\t" | "\t" => '\t',
        "semicolon" | ";" => ';',
        "pipe" | "|" => '|',
        other => other.chars().next().unwrap_or(','),
    }
}

fn column_ref(columns: &[String], index: usize) -> Result<String, String> {
    columns
        .get(index)
        .map(|name| quote_ident(name))
        .ok_or_else(|| "That column is not in this sheet.".to_string())
}

fn value_expr(column: &str) -> String {
    format!("coalesce({column}, '')")
}

fn numeric_expr(column: &str) -> String {
    let value = value_expr(column);
    format!(
        "TRY_CAST(replace(regexp_replace(regexp_replace(trim({value}), '^[$€£¥]', ''), '%$', ''), ',', '') AS DOUBLE)"
    )
}

fn date_expr(column: &str) -> String {
    let value = value_expr(column);
    format!("TRY_CAST(trim({value}) AS TIMESTAMP)")
}

/// Natural order: the leading text, then the first number, then the whole value. That is
/// enough for "file2" before "file10" without a table scan per comparison.
fn natural_exprs(column: &str) -> [String; 3] {
    let value = value_expr(column);
    [
        format!("regexp_extract(lower({value}), '^([^0-9]*)')"),
        format!("coalesce(TRY_CAST(regexp_extract(lower({value}), '([0-9]+)') AS HUGEINT), -1)"),
        format!("lower({value})"),
    ]
}

fn sort_order(
    columns: &[String],
    keys: &[SortKey],
    kinds: &[ColumnKind],
) -> Result<String, String> {
    if keys.is_empty() {
        return Err("Choose a column to sort by.".into());
    }
    let mut parts = Vec::new();
    for (index, key) in keys.iter().enumerate() {
        let column = column_ref(columns, key.column)?;
        let value = value_expr(&column);
        // Empty cells stay at the bottom in both directions, as core-table does.
        parts.push(format!("({value} = '') ASC"));
        let direction = if key.descending { "DESC" } else { "ASC" };
        match kinds.get(index).copied().unwrap_or(ColumnKind::Text) {
            ColumnKind::Number => {
                parts.push(format!("{} {direction} NULLS LAST", numeric_expr(&column)));
            }
            ColumnKind::Date => {
                parts.push(format!("{} {direction} NULLS LAST", date_expr(&column)));
            }
            ColumnKind::Text => {
                for expression in natural_exprs(&column) {
                    parts.push(format!("{expression} {direction}"));
                }
            }
        }
    }
    Ok(parts.join(", "))
}

fn sort_query(order: &str) -> String {
    format!("SELECT * FROM source ORDER BY {order}")
}

/// How many rows changed place. This is the same answer core-table's stable sort reports.
fn sort_changed_query(order: &str) -> String {
    format!(
        "WITH ordered AS (SELECT row_number() OVER () AS __ef_pos, * FROM source), \
         sorted AS (SELECT __ef_pos, row_number() OVER (ORDER BY {order}) AS __ef_new FROM ordered) \
         SELECT count(*) AS n FROM sorted WHERE __ef_pos <> __ef_new"
    )
}

fn filter_predicate(
    columns: &[String],
    column: usize,
    test: TextTest,
    value: &str,
    ignore_case: bool,
) -> Result<String, String> {
    let column = column_ref(columns, column)?;
    let cell = value_expr(&column);
    let predicate = match test {
        TextTest::IsEmpty => format!("trim({cell}) = ''"),
        TextTest::Contains => {
            if ignore_case {
                format!(
                    "contains(lower({cell}), lower({}))",
                    quote_literal(value)
                )
            } else {
                format!("contains({cell}, {})", quote_literal(value))
            }
        }
        TextTest::Equals => {
            let needle = value.trim();
            if ignore_case {
                format!("lower(trim({cell})) = lower({})", quote_literal(needle))
            } else {
                format!("trim({cell}) = {}", quote_literal(needle))
            }
        }
        TextTest::StartsWith => {
            let needle = value.trim_start();
            if ignore_case {
                format!(
                    "starts_with(lower(ltrim({cell})), lower({}))",
                    quote_literal(needle)
                )
            } else {
                format!("starts_with(ltrim({cell}), {})", quote_literal(needle))
            }
        }
    };
    Ok(predicate)
}

fn filter_query(columns: &[String], column: usize, test: TextTest, value: &str, keep: bool, ignore_case: bool) -> Result<String, String> {
    if test != TextTest::IsEmpty && value.is_empty() {
        return Err("Type the text to look for.".into());
    }
    let predicate = filter_predicate(columns, column, test, value, ignore_case)?;
    let predicate = if keep {
        predicate
    } else {
        format!("NOT ({predicate})")
    };
    Ok(format!("SELECT * FROM source WHERE {predicate}"))
}

fn dedupe_query(columns: &[String], selected: &[usize], ignore_case: bool) -> Result<String, String> {
    for column in selected {
        column_ref(columns, *column)?;
    }
    let mut indexes: Vec<usize> = if selected.is_empty() {
        (0..columns.len()).collect()
    } else {
        selected.to_vec()
    };
    indexes.sort_unstable();
    indexes.dedup();
    if indexes.is_empty() {
        return Err("That sheet has no columns.".into());
    }
    let keys: Vec<String> = indexes
        .iter()
        .map(|index| {
            let value = value_expr(&column_ref(columns, *index)?);
            Ok(if ignore_case { format!("lower({value})") } else { value })
        })
        .collect::<Result<_, String>>()?;
    let output = columns
        .iter()
        .map(|name| quote_ident(name))
        .collect::<Vec<_>>()
        .join(", ");
    Ok(format!(
        "SELECT {output} FROM (SELECT row_number() OVER () AS __ef_ord, * FROM source) \
         QUALIFY row_number() OVER (PARTITION BY {} ORDER BY __ef_ord) = 1 \
         ORDER BY __ef_ord",
        keys.join(", ")
    ))
}

/// The aggregate that tells us whether each sort key is numbers, ISO dates or text, plus
/// the source row count so the scan is only paid once.
fn kind_query(columns: &[String], keys: &[SortKey]) -> Result<String, String> {
    let mut selects = vec!["count(*) AS __ef_total".to_string()];
    for (index, key) in keys.iter().enumerate() {
        let column = column_ref(columns, key.column)?;
        let value = value_expr(&column);
        selects.push(format!(
            "count(*) FILTER (WHERE trim({value}) <> '') AS k{index}_non_empty"
        ));
        selects.push(format!(
            "count(*) FILTER (WHERE trim({value}) <> '' AND {} IS NULL) AS k{index}_non_numeric",
            numeric_expr(&column)
        ));
        selects.push(format!(
            "count(*) FILTER (WHERE trim({value}) <> '' AND {} IS NULL) AS k{index}_non_date",
            date_expr(&column)
        ));
    }
    Ok(format!("SELECT {} FROM source", selects.join(", ")))
}

fn kind_from_counts(non_empty: i64, non_numeric: i64, non_date: i64) -> ColumnKind {
    if non_empty == 0 {
        ColumnKind::Text
    } else if non_numeric == 0 {
        ColumnKind::Number
    } else if non_date == 0 {
        ColumnKind::Date
    } else {
        ColumnKind::Text
    }
}

fn source_view_sql(path: &Path, header: bool, delimiter: char) -> String {
    format!(
        "CREATE OR REPLACE VIEW source AS SELECT * FROM read_csv_auto({}, header={header}, delim={}, all_varchar=true, sample_size=-1)",
        quote_literal(&path.to_string_lossy()),
        quote_literal(&delimiter.to_string())
    )
}

fn count_sql(query: &str) -> String {
    format!("SELECT count(*) AS n FROM ({query}) AS result")
}

fn copy_sql(query: &str, destination: &Path, header: bool) -> String {
    let header = if header { "HEADER, " } else { "" };
    format!(
        "COPY ({query}) TO {} (FORMAT CSV, {header}DELIMITER ',')",
        quote_literal(&destination.to_string_lossy())
    )
}

fn summary_for(op: &TableOp, changed: usize) -> Summary {
    let (none, done) = match op {
        TableOp::SortRows { .. } => ("Already in order", "row"),
        TableOp::FilterRows { .. } => ("No rows to remove", "row"),
        TableOp::RemoveDuplicateRows { .. } => ("No duplicate rows", "duplicate row"),
        _ => ("Not available yet.", "row"),
    };
    if changed == 0 {
        return Summary {
            changed: 0,
            message: none.to_string(),
        };
    }
    Summary {
        changed,
        message: format!(
            "{} {}",
            if matches!(op, TableOp::SortRows { .. }) { "Moved" } else { "Removed" },
            plural(changed, done, &format!("{done}s"))
        ),
    }
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!(
        "{} {}",
        group_digits(count),
        if count == 1 { one } else { many }
    )
}

fn group_digits(value: usize) -> String {
    let digits = value.to_string();
    let mut out = String::new();
    for (index, character) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            out.push(',');
        }
        out.push(character);
    }
    out
}

fn is_whole_table_op(op: &TableOp) -> bool {
    matches!(
        op,
        TableOp::SortRows { .. } | TableOp::FilterRows { .. } | TableOp::RemoveDuplicateRows { .. }
    )
}

fn stage_label(op: &TableOp) -> &'static str {
    match op {
        TableOp::SortRows { .. } => "Sorting rows…",
        TableOp::FilterRows { .. } => "Filtering rows…",
        TableOp::RemoveDuplicateRows { .. } => "Removing duplicate rows…",
        _ => "Working…",
    }
}

// ---------- the command ----------

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn duckdb_transform(
    app: AppHandle,
    path: String,
    op: TableOp,
    header: bool,
    delimiter: String,
    destination: Option<String>,
    job: Option<String>,
    on_event: Channel<JobEvent>,
) -> Result<DuckDbResult, String> {
    if !is_whole_table_op(&op) {
        return Err("Not available yet.".into());
    }
    let source = canonical_file(Path::new(&path))?;
    let destination = destination.map(PathBuf::from);
    let job = Arc::new(Job::start(&app, job, Some(on_event))?);
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|_| "The table engine's work folder is unavailable.".to_string())?
        .join("duckdb-temp");
    let shared = job.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let for_body = shared.clone();
        shared.run(move |job| {
            run_transform(
                &source,
                &op,
                header,
                &delimiter,
                destination.as_deref(),
                job,
                &for_body,
                &cache,
            )
        })
    })
    .await
    .map_err(|_| "The transform could not run.".to_string())?
}

/// Keep the engine off the main memory budget: 25% of RAM, between 512 MB and 2 GB.
fn memory_limit_bytes() -> u64 {
    let total = sysinfo::System::new()
        .map(|mut system| {
            system.refresh_memory();
            system.total_memory()
        })
        .unwrap_or(0);
    (total / 4).clamp(512 * 1024 * 1024, 2 * 1024 * 1024 * 1024)
}

fn run_transform(
    source: &Path,
    op: &TableOp,
    header: bool,
    delimiter: &str,
    destination: Option<&Path>,
    job: &Job,
    shared: &Arc<Job>,
    cache: &Path,
) -> Result<DuckDbResult, String> {
    let connection = Connection::open_in_memory()
        .map_err(|_| "The table engine could not start.".to_string())?;
    let memory_limit = memory_limit_bytes();
    let temp_dir = cache.join(format!(
        "job-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0)
    ));
    fs::create_dir_all(&temp_dir)
        .map_err(|_| "The table engine's work folder could not be created.".to_string())?;
    let preserve_order = !matches!(op, TableOp::SortRows { .. });
    if let Err(error) = connection.execute_batch(&format!(
        "SET memory_limit='{}MB'; SET temp_directory='{}'; SET preserve_insertion_order={};",
        memory_limit / (1024 * 1024),
        temp_dir.to_string_lossy().replace('\'', "''"),
        preserve_order
    )) {
        eprintln!("duckdb settings: {error}");
        let _ = fs::remove_dir_all(&temp_dir);
        return Err("The table engine could not start.".into());
    }
    let interrupt = connection.interrupt_handle();
    let stop = Arc::new(AtomicBool::new(false));
    let watcher = {
        let stop = stop.clone();
        let shared = shared.clone();
        let interrupt = interrupt.clone();
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                if shared.is_cancelled() {
                    interrupt.interrupt();
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        })
    };

    let result = (|| {
        job.started(None);
        // Decide where the result goes before any reads, so a bad destination does not
        // cost the user a full pass over a 1 GB file (docs/LARGE_FILES_PLAN.md 3.7).
        let final_path = match destination {
            Some(destination) => {
                if destination.as_os_str().is_empty() {
                    return Err("Choose where to save the result.".into());
                }
                refuse_same_path(source, destination)?;
                destination.to_path_buf()
            }
            None => new_result_path(source, op),
        };
        let temp = temp_sibling(&final_path)?;

        job.progress(0, None, "Reading the table…");
        job.check()?;
        let delimiter = delimiter_char(delimiter);
        connection
            .execute_batch(&source_view_sql(source, header, delimiter))
            .map_err(|error| query_error(job, error))?;
        job.check()?;

        let columns = column_names(&connection, job)?;
        if columns.is_empty() {
            return Err("This table has no columns.".into());
        }
        job.progress(0, None, stage_label(op));
        job.check()?;

        let (query, changed_query) = match op {
            TableOp::SortRows { header: _, keys } => {
                let (source_rows, kinds) = kind_and_total(&connection, &columns, keys, job)?;
                let order = sort_order(&columns, keys, &kinds)?;
                let query = sort_query(&order);
                let changed = count(&connection, &sort_changed_query(&order), job)?;
                (
                    query,
                    Changed::Known(clamp_usize(changed), source_rows),
                )
            }
            TableOp::FilterRows {
                header: _,
                column,
                test,
                value,
                keep,
                ignore_case,
            } => {
                let source_rows = count(&connection, "SELECT count(*) AS n FROM source", job)?;
                let query = filter_query(&columns, *column, *test, value, *keep, *ignore_case)?;
                (query, Changed::Measure(source_rows))
            }
            TableOp::RemoveDuplicateRows {
                header: _,
                columns: selected,
                ignore_case,
            } => {
                let source_rows = count(&connection, "SELECT count(*) AS n FROM source", job)?;
                let query = dedupe_query(&columns, selected, *ignore_case)?;
                (query, Changed::Measure(source_rows))
            }
            _ => return Err("Not available yet.".into()),
        };

        job.check()?;
        let total_rows = match changed_query {
            Changed::Known(_, total) => total,
            Changed::Measure(_) => count(&connection, &count_sql(&query), job)?,
        };
        let changed = match changed_query {
            Changed::Known(changed, _) => changed,
            Changed::Measure(before) => clamp_usize(before.saturating_sub(total_rows)),
        };
        let summary = summary_for(op, changed);

        job.progress(0, Some(total_rows as u64), "Writing the result…");
        job.check()?;
        if let Err(error) = connection.execute_batch(&copy_sql(&query, &temp, header)) {
            let _ = fs::remove_file(&temp);
            return Err(query_error(job, error));
        }
        if let Err(error) = job.check() {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
        job.progress(total_rows as u64, Some(total_rows as u64), "Writing the result…");
        if let Err(error) = finish_atomic(&temp, &final_path) {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }

        let rows = read_preview(&final_path, header)?;
        Ok(DuckDbResult {
            path: final_path.to_string_lossy().to_string(),
            rows,
            total_rows: total_rows as u64,
            summary,
        })
    })();

    stop.store(true, Ordering::Relaxed);
    let _ = watcher.join();
    let _ = fs::remove_dir_all(&temp_dir);
    result
}

enum Changed {
    /// The count is already known, plus the output row count.
    Known(usize, i64),
    /// The output row count still has to be measured against the source count.
    Measure(i64),
}

fn clamp_usize(value: i64) -> usize {
    value.max(0) as usize
}

fn query_error(job: &Job, error: Error) -> String {
    if job.is_cancelled() {
        crate::jobs::CANCELLED.to_string()
    } else {
        let _ = error;
        "The transform could not finish on this file.".to_string()
    }
}

fn column_names(connection: &Connection, job: &Job) -> Result<Vec<String>, String> {
    let mut statement = connection
        .prepare("DESCRIBE SELECT * FROM source")
        .map_err(|error| query_error(job, error))?;
    let mut rows = statement
        .query([])
        .map_err(|error| query_error(job, error))?;
    let mut names = Vec::new();
    while let Some(row) = rows.next().map_err(|error| query_error(job, error))? {
        let name: String = row.get(0).map_err(|error| query_error(job, error))?;
        names.push(name);
    }
    Ok(names)
}

fn kind_and_total(
    connection: &Connection,
    columns: &[String],
    keys: &[SortKey],
    job: &Job,
) -> Result<(i64, Vec<ColumnKind>), String> {
    let sql = kind_query(columns, keys)?;
    let mut kinds = Vec::with_capacity(keys.len());
    let total = connection
        .query_row(&sql, [], |row| {
            let total: i64 = row.get(0)?;
            for index in 0..keys.len() {
                let base = 1 + index * 3;
                let non_empty: i64 = row.get(base)?;
                let non_numeric: i64 = row.get(base + 1)?;
                let non_date: i64 = row.get(base + 2)?;
                kinds.push(kind_from_counts(non_empty, non_numeric, non_date));
            }
            Ok(total)
        })
        .map_err(|error| query_error(job, error))?;
    Ok((total, kinds))
}

fn count(connection: &Connection, sql: &str, job: &Job) -> Result<i64, String> {
    connection
        .query_row(sql, [], |row| row.get::<_, i64>(0))
        .map_err(|error| query_error(job, error))
}

fn new_result_path(source: &Path, op: &TableOp) -> PathBuf {
    let stem = source
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_string())
        .unwrap_or_else(|| "table".into());
    let suffix = match op {
        TableOp::SortRows { .. } => "sorted",
        TableOp::FilterRows { .. } => "filtered",
        TableOp::RemoveDuplicateRows { .. } => "without duplicates",
        _ => "result",
    };
    available_path(&source.with_file_name(format!("{stem} {suffix}.csv")))
}

fn read_preview(path: &Path, header: bool) -> Result<Vec<Vec<String>>, String> {
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(b',')
        .from_path(path)
        .map_err(|_| "The result could not be read.".to_string())?;
    let mut records = reader.records();
    let mut rows = Vec::new();
    let data_rows = if header { PREVIEW_ROWS.saturating_sub(1) } else { PREVIEW_ROWS };
    if header {
        if let Some(record) = records.next() {
            let record = record.map_err(|_| "The result could not be read.".to_string())?;
            rows.push(record.iter().map(str::to_string).collect());
        }
    }
    for record in records.take(data_rows) {
        let record = record.map_err(|_| "The result could not be read.".to_string())?;
        rows.push(record.iter().map(str::to_string).collect());
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn columns(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn quotes_identifiers_and_literals() {
        assert_eq!(quote_ident("Name"), "\"Name\"");
        assert_eq!(quote_ident("a\"b"), "\"a\"\"b\"");
        assert_eq!(quote_literal("O'Brien"), "'O''Brien'");
    }

    #[test]
    fn maps_delimiters() {
        assert_eq!(delimiter_char(","), ',');
        assert_eq!(delimiter_char("tab"), '\t');
        assert_eq!(delimiter_char("\\t"), '\t');
        assert_eq!(delimiter_char("semicolon"), ';');
        assert_eq!(delimiter_char("|"), '|');
        assert_eq!(delimiter_char(""), ',');
    }

    #[test]
    fn rejects_columns_outside_the_sheet() {
        assert_eq!(column_ref(&columns(&["A"]), 0).unwrap(), "\"A\"");
        assert!(column_ref(&columns(&["A"]), 1).is_err());
    }

    #[test]
    fn builds_filter_predicates() {
        let columns = columns(&["City"]);
        assert_eq!(
            filter_predicate(&columns, 0, TextTest::Contains, "oslo", true).unwrap(),
            "contains(lower(coalesce(\"City\", '')), lower('oslo'))"
        );
        assert_eq!(
            filter_predicate(&columns, 0, TextTest::Equals, " Oslo ", false).unwrap(),
            "trim(coalesce(\"City\", '')) = 'Oslo'"
        );
        assert_eq!(
            filter_predicate(&columns, 0, TextTest::StartsWith, " Os", true).unwrap(),
            "starts_with(lower(ltrim(coalesce(\"City\", ''))), lower('Os'))"
        );
        assert_eq!(
            filter_predicate(&columns, 0, TextTest::IsEmpty, "", false).unwrap(),
            "trim(coalesce(\"City\", '')) = ''"
        );
        assert!(filter_query(&columns, 0, TextTest::Contains, "", true, true).is_err());
        assert!(filter_query(&columns, 0, TextTest::Contains, "x", false, true)
            .unwrap()
            .contains("NOT ("));
    }

    #[test]
    #[ignore = "needs EF_DUCKDB_BENCH and a large CSV"]
    fn benchmark_a_large_fixture() {
        use std::sync::Arc as StdArc;
        let path = std::env::var("EF_DUCKDB_BENCH").expect("EF_DUCKDB_BENCH");
        let source = std::path::PathBuf::from(&path);
        let cache = std::env::temp_dir().join("editfiles-duckdb-bench");
        let job = StdArc::new(crate::jobs::Job::for_test());
        let ops = [
            TableOp::SortRows {
                header: true,
                keys: vec![SortKey { column: 0, descending: true }],
            },
            TableOp::FilterRows {
                header: true,
                column: 3,
                test: TextTest::Contains,
                value: "London".into(),
                keep: true,
                ignore_case: true,
            },
            TableOp::RemoveDuplicateRows {
                header: true,
                columns: vec![3],
                ignore_case: true,
            },
        ];
        for op in ops {
            let start = std::time::Instant::now();
            let result = run_transform(&source, &op, true, ",", None, &job, &job, &cache)
                .expect("transform");
            eprintln!(
                "{}: {} ms, {} rows, {:?}",
                match &op {
                    TableOp::SortRows { .. } => "sort",
                    TableOp::FilterRows { .. } => "filter",
                    TableOp::RemoveDuplicateRows { .. } => "dedupe",
                    _ => "op",
                },
                start.elapsed().as_millis(),
                result.total_rows,
                result.path
            );
            let _ = fs::remove_file(&result.path);
        }
        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn keeps_the_engine_memory_between_512_mb_and_2_gb() {
        let limit = super::memory_limit_bytes();
        assert!((512 * 1024 * 1024..=2 * 1024 * 1024 * 1024).contains(&limit));
    }

    #[test]
    fn builds_sort_orders_for_numbers_dates_and_text() {
        let columns = columns(&["N", "D", "T"]);
        let keys = [
            SortKey { column: 0, descending: false },
            SortKey { column: 1, descending: true },
            SortKey { column: 2, descending: false },
        ];
        let kinds = [ColumnKind::Number, ColumnKind::Date, ColumnKind::Text];
        let order = sort_order(&columns, &keys, &kinds).unwrap();
        assert!(order.contains("(coalesce(\"N\", '') = '') ASC"));
        assert!(order.contains("AS DOUBLE) ASC NULLS LAST"));
        assert!(order.contains("AS TIMESTAMP) DESC NULLS LAST"));
        assert!(order.contains("regexp_extract(lower(coalesce(\"T\", '')), '^([^0-9]*)') ASC"));
        assert!(sort_order(&columns, &[], &[]).is_err());
        assert!(sort_order(&columns, &[SortKey { column: 9, descending: false }], &[]).is_err());
    }

    #[test]
    fn builds_the_dedupe_query_keeping_the_first_row() {
        let columns = columns(&["Name", "City"]);
        let query = dedupe_query(&columns, &[], true).unwrap();
        assert!(query.contains("PARTITION BY lower(coalesce(\"Name\", '')), lower(coalesce(\"City\", ''))"));
        assert!(query.contains("ORDER BY __ef_ord"));
        assert!(query.contains("SELECT \"Name\", \"City\""));
        let selected = dedupe_query(&columns, &[1], false).unwrap();
        assert!(selected.contains("PARTITION BY coalesce(\"City\", '')"));
        assert!(dedupe_query(&columns, &[5], false).is_err());
    }

    #[test]
    fn counts_kinds_like_core_table() {
        assert_eq!(kind_from_counts(0, 0, 0), ColumnKind::Text);
        assert_eq!(kind_from_counts(10, 0, 10), ColumnKind::Number);
        assert_eq!(kind_from_counts(10, 3, 0), ColumnKind::Date);
        assert_eq!(kind_from_counts(10, 3, 3), ColumnKind::Text);
    }

    #[test]
    fn reports_the_core_table_messages() {
        let sort = TableOp::SortRows { header: true, keys: vec![SortKey { column: 0, descending: false }] };
        let filter = TableOp::FilterRows {
            header: true,
            column: 0,
            test: TextTest::Contains,
            value: "x".into(),
            keep: true,
            ignore_case: true,
        };
        let dedupe = TableOp::RemoveDuplicateRows {
            header: true,
            columns: Vec::new(),
            ignore_case: false,
        };
        assert_eq!(summary_for(&sort, 0).message, "Already in order");
        assert_eq!(summary_for(&sort, 1204).message, "Moved 1,204 rows");
        assert_eq!(summary_for(&sort, 1).message, "Moved 1 row");
        assert_eq!(summary_for(&filter, 0).message, "No rows to remove");
        assert_eq!(summary_for(&filter, 2).message, "Removed 2 rows");
        assert_eq!(summary_for(&dedupe, 0).message, "No duplicate rows");
        assert_eq!(summary_for(&dedupe, 3).message, "Removed 3 duplicate rows");
    }

    #[test]
    fn builds_the_source_view_and_copy() {
        let view = source_view_sql(Path::new("/tmp/a'b.csv"), true, '\t');
        assert!(view.contains("read_csv_auto('/tmp/a''b.csv'"));
        assert!(view.contains("header=true"));
        assert!(view.contains("delim='\t'"));
        assert!(view.contains("all_varchar=true"));
        let copy = copy_sql("SELECT * FROM source", Path::new("/tmp/out.csv"), true);
        assert!(copy.starts_with("COPY (SELECT * FROM source) TO '/tmp/out.csv'"));
        assert!(copy.contains("HEADER, DELIMITER ','"));
        let bare = copy_sql("SELECT * FROM source", Path::new("/tmp/out.csv"), false);
        assert!(!bare.contains("HEADER"));
    }

    #[test]
    fn only_whole_table_ops_are_supported() {
        assert!(is_whole_table_op(&TableOp::SortRows { header: true, keys: Vec::new() }));
        assert!(!is_whole_table_op(&TableOp::RemoveEmptyRows));
        assert!(!is_whole_table_op(&TableOp::TrimSpaces { collapse: false }));
    }

    #[test]
    fn duckdb_accepts_the_generated_sql() {
        let dir = std::env::temp_dir().join(format!("editfiles-duckdb-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("dir");
        let source = dir.join("people.csv");
        fs::write(&source, "Name,City\nCy,Rome\nAnn,Oslo\nBo,Bergen\nAnn,Oslo\n").expect("csv");
        let connection = Connection::open_in_memory().expect("duckdb");
        connection
            .execute_batch(&source_view_sql(&source, true, ','))
            .expect("view");

        let mut statement = connection.prepare("DESCRIBE SELECT * FROM source").expect("describe");
        let mut described = statement.query([]).expect("query");
        let mut columns = Vec::new();
        while let Some(row) = described.next().expect("row") {
            columns.push(row.get::<_, String>(0).expect("name"));
        }
        drop(described);
        drop(statement);
        assert_eq!(columns, vec!["Name", "City"]);

        let sorted = dir.join("sorted.csv");
        let order = sort_order(
            &columns,
            &[SortKey { column: 0, descending: false }],
            &[ColumnKind::Text],
        )
        .expect("order");
        connection
            .execute_batch(&copy_sql(&sort_query(&order), &sorted, true))
            .expect("sort");
        assert_eq!(
            fs::read_to_string(&sorted).expect("read"),
            "Name,City\nAnn,Oslo\nAnn,Oslo\nBo,Bergen\nCy,Rome\n"
        );

        let deduped = dir.join("deduped.csv");
        connection
            .execute_batch(&copy_sql(
                &dedupe_query(&columns, &[], true).expect("dedupe"),
                &deduped,
                true,
            ))
            .expect("copy dedupe");
        assert_eq!(
            fs::read_to_string(&deduped).expect("read"),
            "Name,City\nCy,Rome\nAnn,Oslo\nBo,Bergen\n"
        );

        let filtered = dir.join("filtered.csv");
        connection
            .execute_batch(&copy_sql(
                &filter_query(&columns, 1, TextTest::Contains, "oslo", true, true)
                    .expect("filter"),
                &filtered,
                true,
            ))
            .expect("copy filter");
        assert_eq!(
            fs::read_to_string(&filtered).expect("read"),
            "Name,City\nAnn,Oslo\nAnn,Oslo\n"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
