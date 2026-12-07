use crate::files::{available_path, canonical_file, finish_atomic, refuse_same_path, temp_sibling, write_atomic};
use crate::limits;
use editfiles_core_table::{
    CombineOp, CombineResult, MAX_DELIMITED_READ_BYTES, OtherTable, combine, read_first_sheet as read_first_sheet_bytes,
    write_combine_outputs, MAX_EXPORT_DELIMITED_BYTES, MAX_WORKBOOK_BYTES, Summary, TableOp,
    current_rows as current_rows_bytes, preview_rows, read_table as read_table_bytes,
    rows_for_export as rows_for_export_bytes, transform_rows,
};
use serde::Serialize;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::fs::{self, File};
use std::io::{BufWriter, Read};
use std::path::Path;

pub use editfiles_core_table::TableData;

pub fn read_table(path: &Path) -> Result<TableData, String> {
    let canonical = canonical_file(path)?;
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let metadata =
        fs::metadata(&canonical).map_err(|_| "The table could not be opened.".to_string())?;

    let bytes = if extension == "csv" || extension == "tsv" {
        let limit = (MAX_DELIMITED_READ_BYTES + 1) as u64;
        let file =
            File::open(&canonical).map_err(|_| "The table could not be opened.".to_string())?;
        let mut bytes = Vec::new();
        file.take(limit)
            .read_to_end(&mut bytes)
            .map_err(|_| "The table could not be read.".to_string())?;
        bytes
    } else {
        limits::check_operation("table.workbook", "native", metadata.len())?;
        fs::read(&canonical).map_err(|_| "The workbook could not be read.".to_string())?
    };

    read_table_bytes(&bytes, &extension)
}

/// Rows to export for `sheet` of the table at `source`, keeping everything the preview
/// did not load.
pub fn rows_for_export(
    source: &Path,
    sheet: usize,
    edited: &[Vec<String>],
) -> Result<Vec<Vec<String>>, String> {
    let canonical = canonical_file(source)?;
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let limit = if extension == "csv" || extension == "tsv" {
        MAX_EXPORT_DELIMITED_BYTES
    } else {
        MAX_WORKBOOK_BYTES
    };
    let metadata =
        fs::metadata(&canonical).map_err(|_| "The table could not be opened.".to_string())?;
    if metadata.len() > limit as u64 {
        return Err("This table is too large to export in full.".into());
    }
    let bytes = fs::read(&canonical).map_err(|_| "The table could not be read.".to_string())?;
    rows_for_export_bytes(&bytes, &extension, sheet, edited)
}

// ---------- transforms (docs/REDESIGN.md 9.2) ----------
//
// A transform runs on the whole sheet. When its result is larger than the grid's preview,
// the full rows are kept in the app cache as the sheet's "base", by id; Undo steps, Save and
// Export refer to it. Old bases are removed after two days.

const BASE_MAX_AGE: Duration = Duration::from_secs(2 * 24 * 60 * 60);

fn base_dir(cache: &Path) -> PathBuf {
    cache.join("table-work")
}

fn base_path(cache: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || !id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-') {
        return Err("The transformed sheet could not be found.".into());
    }
    Ok(base_dir(cache).join(format!("{id}.json")))
}

fn load_base(cache: &Path, id: &str) -> Result<Vec<Vec<String>>, String> {
    let bytes = fs::read(base_path(cache, id)?)
        .map_err(|_| "The transformed sheet is no longer available. Use Revert to Original and try again.".to_string())?;
    serde_json::from_slice(&bytes).map_err(|_| "The transformed sheet could not be read.".to_string())
}

fn keep_base(cache: &Path, rows: &[Vec<String>]) -> Result<String, String> {
    let directory = base_dir(cache);
    fs::create_dir_all(&directory).map_err(|_| "The table work folder could not be created.".to_string())?;
    if let Ok(entries) = fs::read_dir(&directory) {
        for entry in entries.flatten() {
            let old = entry
                .metadata()
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|modified| modified.elapsed().ok())
                .is_some_and(|age| age > BASE_MAX_AGE);
            if old {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let id = format!("t{}-{stamp}", std::process::id());
    let bytes = serde_json::to_vec(rows).map_err(|_| "The transformed sheet could not be kept.".to_string())?;
    fs::write(base_path(cache, &id)?, bytes).map_err(|_| "The transformed sheet could not be kept.".to_string())?;
    Ok(id)
}

/// The rows to write for `sheet`: the edited preview merged with the sheet's base (an
/// earlier transform's full rows) or, without one, with the source when it was truncated.
pub fn rows_to_write(
    cache: &Path,
    source: &Path,
    sheet: Option<usize>,
    base: Option<&str>,
    edited: Vec<Vec<String>>,
) -> Result<Vec<Vec<String>>, String> {
    match (base, sheet) {
        (Some(id), _) => current_rows_bytes(&[], "", 0, Some(load_base(cache, id)?), &edited),
        (None, Some(sheet)) => rows_for_export(source, sheet, &edited),
        (None, None) => Ok(edited),
    }
}

#[derive(Debug, Serialize)]
pub struct TableTransformResult {
    pub rows: Vec<Vec<String>>,
    pub truncated: bool,
    pub base: Option<String>,
    pub summary: Summary,
}

/// Run `op` on the whole of `sheet`. `truncated` says the preview leaves rows or columns
/// out; then the edits are merged with `base` or the source first. A dry run keeps nothing.
#[allow(clippy::too_many_arguments)]
pub fn transform_table(
    cache: &Path,
    source: &Path,
    sheet: usize,
    rows: Vec<Vec<String>>,
    truncated: bool,
    base: Option<&str>,
    op: &TableOp,
    dry_run: bool,
) -> Result<TableTransformResult, String> {
    let current = if truncated || base.is_some() {
        rows_to_write(cache, source, Some(sheet), base, rows)?
    } else {
        rows
    };
    let (full, summary) = transform_rows(current, op)?;
    let (preview, truncated) = preview_rows(&full);
    let base = if truncated && !dry_run { Some(keep_base(cache, &full)?) } else { None };
    Ok(TableTransformResult { rows: preview, truncated, base, summary })
}

// ---------- Combine (docs/REDESIGN.md 9.3) ----------

fn file_name(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_else(|| "table.csv".into())
}

/// Every row of the first sheet of another file, for Append and Merge.
pub fn read_first_sheet(path: &Path) -> Result<Vec<Vec<String>>, String> {
    let canonical = canonical_file(path)?;
    let extension = canonical.extension().and_then(|value| value.to_str()).unwrap_or_default().to_ascii_lowercase();
    let limit = if extension == "csv" || extension == "tsv" { MAX_EXPORT_DELIMITED_BYTES } else { MAX_WORKBOOK_BYTES };
    let metadata = fs::metadata(&canonical).map_err(|_| "That file could not be opened.".to_string())?;
    if metadata.len() > limit as u64 {
        return Err(format!("{} is too large to combine.", file_name(&canonical)));
    }
    let bytes = fs::read(&canonical).map_err(|_| "That file could not be read.".to_string())?;
    read_first_sheet_bytes(&bytes, &extension)
}

/// Run a Combine job on the whole of `sheet` and the files at `others`.
#[allow(clippy::too_many_arguments)]
pub fn combine_job(
    cache: &Path,
    source: &Path,
    sheet: usize,
    rows: Vec<Vec<String>>,
    truncated: bool,
    base: Option<&str>,
    header: bool,
    others: &[String],
    op: &CombineOp,
) -> Result<CombineResult, String> {
    let current = if truncated || base.is_some() { rows_to_write(cache, source, Some(sheet), base, rows)? } else { rows };
    let others = others
        .iter()
        .map(|path| Ok(OtherTable { name: file_name(Path::new(path)), rows: read_first_sheet(Path::new(path))? }))
        .collect::<Result<Vec<_>, String>>()?;
    combine(current, &file_name(source), header, &others, op)
}

#[derive(Debug, Serialize)]
pub struct CombineWritten {
    /// The new folder a split wrote into.
    pub folder: Option<String>,
    pub files: Vec<String>,
}

/// Write a Combine job's outputs: one file to `destination`, or for several, a new
/// "<name> parts" folder next to the source.
pub fn write_combined(source: &Path, result: &CombineResult, op: &CombineOp, header: bool, destination: Option<&Path>) -> Result<CombineWritten, String> {
    let outputs = write_combine_outputs(result, op, &file_name(source), header)?;
    if let (Some(destination), [(_, bytes)]) = (destination, outputs.as_slice()) {
        if let Ok(canonical) = fs::canonicalize(source) {
            refuse_same_path(&canonical, destination)?;
        }
        write_atomic(destination, bytes)?;
        return Ok(CombineWritten { folder: None, files: vec![destination.to_string_lossy().to_string()] });
    }
    let parent = source.parent().ok_or_else(|| "The folder next to the file could not be found.".to_string())?;
    let stem = source.file_stem().map(|stem| stem.to_string_lossy().to_string()).unwrap_or_else(|| "table".into());
    let folder = available_path(&parent.join(format!("{stem} parts")));
    fs::create_dir(&folder).map_err(|_| "The folder for the new files could not be made.".to_string())?;
    let mut files = Vec::new();
    for (name, bytes) in &outputs {
        let path = available_path(&folder.join(name));
        write_atomic(&path, bytes)?;
        files.push(path.to_string_lossy().to_string());
    }
    Ok(CombineWritten { folder: Some(folder.to_string_lossy().to_string()), files })
}

/// Write `rows` to `path` as delimited text (comma for CSV, tab for TSV).
pub fn write_delimited(path: &Path, rows: &[Vec<String>], delimiter: u8) -> Result<(), String> {
    let file = File::create(path).map_err(|_| "The table could not be written.".to_string())?;
    let mut writer = csv::WriterBuilder::new()
        .has_headers(false)
        .delimiter(delimiter)
        .from_writer(BufWriter::new(file));
    for row in rows {
        writer
            .write_record(row)
            .map_err(|_| "A table row could not be written.".to_string())?;
    }
    writer
        .flush()
        .map_err(|_| "The table could not be finalized.".to_string())
}

pub fn write_table_csv(destination: &Path, rows: &[Vec<String>]) -> Result<u64, String> {
    let temp = temp_sibling(destination)?;
    let write_result = write_delimited(&temp, rows, b',');

    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

    finish_atomic(&temp, destination)
}


// ---------- Phase 3 stubs (owned here, registered now) ----------

#[tauri::command]
pub async fn table_open() -> Result<(), String> {
    Err("Not available yet.".into())
}

#[tauri::command]
pub async fn table_rows() -> Result<(), String> {
    Err("Not available yet.".into())
}

#[tauri::command]
pub async fn table_save_patch() -> Result<(), String> {
    Err("Not available yet.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use editfiles_core_table::MAX_ROWS;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample.csv")
    }

    fn temp_path() -> std::path::PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "editfiles-table-{}-{stamp}.csv",
            std::process::id()
        ))
    }

    #[test]
    fn transforms_keep_a_base_for_large_sheets() {
        let path = temp_path();
        let cache = std::env::temp_dir().join(format!("editfiles-table-cache-{}", std::process::id()));
        let mut text = String::new();
        for row in 0..600 {
            text.push_str(if row % 3 == 0 { ",\n" } else { " a ,b\n" });
        }
        fs::write(&path, text).expect("write");
        let preview = read_table(&path).expect("read").sheets[0].rows.clone();
        let result = transform_table(&cache, &path, 0, preview, true, None, &TableOp::RemoveEmptyRows, false).expect("transform");
        assert_eq!(result.summary.changed, 200);
        let base = result.base.clone().expect("base kept");
        assert_eq!(result.rows.len(), MAX_ROWS);
        let rows = rows_to_write(&cache, &path, Some(0), Some(&base), result.rows).expect("rows");
        assert_eq!(rows.len(), 400);
        let dry = transform_table(&cache, &path, 0, rows[..MAX_ROWS].to_vec(), true, Some(&base), &TableOp::TrimSpaces { collapse: false }, true).expect("dry");
        assert_eq!(dry.summary.changed, 400);
        assert!(dry.base.is_none());
        assert!(base_path(&cache, "../x").is_err());
        let _ = fs::remove_file(&path);
        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn combine_appends_and_splits_into_a_folder() {
        let dir = std::env::temp_dir().join(format!("editfiles-combine-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("dir");
        let source = dir.join("Sales.csv");
        let other = dir.join("More.csv");
        fs::write(&source, "Region,Total\nNorth,1\nSouth,2\n").expect("write");
        fs::write(&other, "Total,Region\n3,North\n").expect("write");
        let rows = read_table(&source).expect("read").sheets[0].rows.clone();
        let append = CombineOp::Append { source_column: false };
        let result = combine_job(&dir, &source, 0, rows.clone(), false, None, true, &[other.to_string_lossy().to_string()], &append).expect("append");
        let target = dir.join("out.csv");
        write_combined(&source, &result, &append, true, Some(&target)).expect("write one");
        assert_eq!(fs::read_to_string(&target).expect("read"), "Region,Total\nNorth,1\nSouth,2\nNorth,3\n");
        let split = CombineOp::Split { by: editfiles_core_table::SplitBy::Column, column: 0, every: 0 };
        let result = combine_job(&dir, &source, 0, rows, false, None, true, &[], &split).expect("split");
        let written = write_combined(&source, &result, &split, true, None).expect("write parts");
        assert!(written.folder.as_deref().is_some_and(|folder| folder.ends_with("Sales parts")));
        assert_eq!(written.files.len(), 2);
        assert_eq!(fs::read_to_string(&written.files[0]).expect("part"), "Region,Total\nNorth,1\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_a_blank_new_spreadsheet() {
        // What File > New > Spreadsheet writes: three empty rows of three columns.
        let path = temp_path();
        fs::write(&path, ",,\n,,\n,,\n").expect("write");
        let table = read_table(&path).expect("blank csv");
        let _ = fs::remove_file(&path);
        assert_eq!(table.sheets[0].rows.len(), 3);
        assert_eq!(table.sheets[0].rows[0].len(), 3);
    }

    #[test]
    fn reads_csv_rows() {
        let table = read_table(&fixture()).expect("csv");
        let sheet = &table.sheets[0];
        assert_eq!(table.format, "CSV");
        assert!(sheet.rows.len() > 90);
        assert_eq!(sheet.rows[0][0], "Name");
        assert_eq!(sheet.rows[0].len(), 4);
    }

    #[test]
    fn reads_xlsx_sheets() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.xlsx");
        let table = read_table(&fixture).expect("xlsx");
        assert_eq!(table.format, "XLSX");
        assert_eq!(table.sheets.len(), 2);
        assert_eq!(table.sheets[0].name, "People");
        assert_eq!(table.sheets[0].rows[0][0], "Name");
        assert_eq!(table.sheets[1].name, "Totals");
    }

    #[test]
    fn reads_xls_sheets() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.xls");
        let table = read_table(&fixture).expect("xls");
        assert_eq!(table.format, "XLS");
        assert_eq!(table.sheets.len(), 1);
        assert_eq!(table.sheets[0].name, "People");
        assert_eq!(table.sheets[0].rows[0], vec!["Name", "Role", "Projects"]);
        assert_eq!(table.sheets[0].rows[1][0], "Avery Morgan");
        assert_eq!(table.sheets[0].rows[1][2], "12");
        assert_eq!(table.sheets[0].rows[2][0], "Sam Reed");
        assert_eq!(table.sheets[0].rows[2][2], "9");
    }

    #[test]
    fn writes_csv_rows() {
        let destination = temp_path();
        let rows = vec![
            vec!["A".to_string(), "B".to_string()],
            vec!["1".to_string(), "2".to_string()],
        ];
        let bytes = write_table_csv(&destination, &rows).expect("write");
        assert!(bytes > 0);
        let text = fs::read_to_string(&destination).expect("read");
        assert!(text.contains("A,B"));
        let _ = fs::remove_file(destination);
    }

    #[test]
    fn exact_max_rows_csv_is_not_marked_truncated() {
        let exact_path = temp_path();
        let mut exact_content = String::new();
        for index in 0..MAX_ROWS {
            exact_content.push_str(&format!("row{index},val{index}\n"));
        }
        fs::write(&exact_path, &exact_content).expect("write 200 rows");
        let exact = read_table(&exact_path).expect("read 200 rows");
        assert_eq!(exact.sheets[0].rows.len(), MAX_ROWS);
        assert!(!exact.sheets[0].truncated);
        let _ = fs::remove_file(&exact_path);

        let over_path = temp_path();
        exact_content.push_str("row200,val200\n");
        fs::write(&over_path, &exact_content).expect("write 201 rows");
        let over = read_table(&over_path).expect("read 201 rows");
        assert_eq!(over.sheets[0].rows.len(), MAX_ROWS);
        assert!(over.sheets[0].truncated);
        let _ = fs::remove_file(&over_path);
    }
}
