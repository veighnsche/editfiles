//! Batch for text and spreadsheet files (docs/REDESIGN.md 9.5). The engines are the shared
//! crates; this picks one per file the way the web build does (workspaces/batch/dataBatch.ts)
//! and writes "<name>-<suffix>.<ext>" without replacing anything.

use crate::files::{canonical_file, write_atomic};
use crate::limits;
use crate::media_jobs::{JobHandle, emit_batch_progress, validate_job};
use editfiles_core_table::batch::{TableBatchOp, batch_table};
use editfiles_core_text::batch::{TextBatchOp, batch_text};
use editfiles_core_text::{DataFormat, data_format_for};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

const TABLE_EXTENSIONS: &[&str] = &["csv", "tsv", "xlsx", "xls", "ods"];
const WORKBOOKS: &[&str] = &["xlsx", "xls", "ods"];

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DataBatchOp {
    Utf8,
    Lf,
    Crlf,
    Trim,
    RemoveEmpty,
    PrettyJson,
    CsvTsv,
    ToJson,
    ToXlsx,
}

impl DataBatchOp {
    fn suffix(self) -> &'static str {
        match self {
            DataBatchOp::Utf8 => "utf8",
            DataBatchOp::Lf => "lf",
            DataBatchOp::Crlf => "crlf",
            DataBatchOp::Trim => "trimmed",
            DataBatchOp::RemoveEmpty => "no-empty",
            DataBatchOp::PrettyJson => "pretty",
            DataBatchOp::CsvTsv | DataBatchOp::ToJson | DataBatchOp::ToXlsx => "converted",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataBatchRequest {
    pub sources: Vec<String>,
    pub destination_directory: String,
    pub operation: DataBatchOp,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DataBatchItem {
    pub source: String,
    pub path: Option<String>,
    pub error: Option<String>,
    pub skipped: bool,
    pub bytes: u64,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataBatchOutcome {
    pub items: Vec<DataBatchItem>,
    pub canceled: bool,
}

/// The new file's bytes, extension and what changed; `None` bytes when nothing changed.
fn convert(bytes: &[u8], ext: &str, op: DataBatchOp) -> Result<(Option<Vec<u8>>, String, String), String> {
    let table = TABLE_EXTENSIONS.contains(&ext);
    // A file the change doesn't apply to is skipped, not failed.
    let skip = |message: &str| Ok((None, ext.to_string(), message.to_string()));
    let table_op = match op {
        DataBatchOp::CsvTsv if ext != "csv" && ext != "tsv" => return skip("Not a CSV or TSV file"),
        DataBatchOp::CsvTsv | DataBatchOp::ToJson | DataBatchOp::ToXlsx if !table => return skip("Not a spreadsheet file"),
        DataBatchOp::CsvTsv => Some(TableBatchOp::CsvTsv),
        DataBatchOp::ToJson => Some(TableBatchOp::ToJson),
        DataBatchOp::ToXlsx => Some(TableBatchOp::ToXlsx),
        DataBatchOp::Trim if table => Some(TableBatchOp::Trim),
        DataBatchOp::RemoveEmpty if table => Some(TableBatchOp::RemoveEmpty),
        _ => None,
    };
    if let Some(table_op) = table_op {
        let out = batch_table(bytes, ext, table_op)?;
        return Ok(((out.changed > 0).then_some(out.bytes), out.extension, out.message));
    }
    if WORKBOOKS.contains(&ext) {
        return skip("Workbooks have no encoding or line endings to change");
    }
    if op == DataBatchOp::PrettyJson && data_format_for(ext) != Some(DataFormat::Json) {
        return skip("Not a JSON file");
    }
    let text_op = match op {
        DataBatchOp::Utf8 => TextBatchOp::Utf8,
        DataBatchOp::Lf => TextBatchOp::Lf,
        DataBatchOp::Crlf => TextBatchOp::Crlf,
        DataBatchOp::Trim => TextBatchOp::Trim,
        DataBatchOp::RemoveEmpty => TextBatchOp::RemoveEmpty,
        _ => TextBatchOp::PrettyJson,
    };
    let out = batch_text(bytes, ext, text_op)?;
    Ok(((out.changed > 0).then_some(out.bytes), out.extension, out.message))
}

fn unique_destination(directory: &Path, stem: &str, suffix: &str, extension: &str) -> PathBuf {
    let base = format!("{stem}-{suffix}");
    let mut candidate = directory.join(format!("{base}.{extension}"));
    let mut counter = 2;
    while candidate.exists() {
        candidate = directory.join(format!("{base}-{counter}.{extension}"));
        counter += 1;
    }
    candidate
}

/// The limits.json entry that holds this file's cap; CSV and TSV count as spreadsheets.
fn limit_kind(extension: &str) -> &'static str {
    if TABLE_EXTENSIONS.contains(&extension) {
        "spreadsheet"
    } else {
        "text"
    }
}

fn process(source: &str, directory: &Path, op: DataBatchOp) -> DataBatchItem {
    let mut item = DataBatchItem { source: source.to_string(), path: None, error: None, skipped: false, bytes: 0, message: String::new() };
    let result = (|| -> Result<(), String> {
        let path = canonical_file(Path::new(source))?;
        let ext = crate::files::extension(&path);
        // Check the size before reading: a batch item over its kind's cap is refused,
        // never loaded and then refused.
        let metadata = fs::metadata(&path).map_err(|_| "This file could not be read.".to_string())?;
        if let Some(cap) = limits::open_limit(limit_kind(&ext), "native") {
            if metadata.len() > cap {
                return Err(limits::too_large_at_open(
                    limit_kind(&ext),
                    "native",
                    metadata.len(),
                ));
            }
        }
        let bytes = fs::read(&path).map_err(|_| "This file could not be read.".to_string())?;
        let (output, extension, message) = convert(&bytes, &ext, op)?;
        item.message = message;
        let Some(output) = output else {
            item.skipped = true;
            return Ok(());
        };
        let stem = path.file_stem().and_then(|stem| stem.to_str()).unwrap_or("file");
        let target = unique_destination(directory, stem, op.suffix(), &extension);
        item.bytes = write_atomic(&target, &output)?;
        item.path = Some(target.to_string_lossy().to_string());
        Ok(())
    })();
    if let Err(error) = result {
        item.error = Some(error);
    }
    item
}

fn run(app: &AppHandle, job: &str, request: &DataBatchRequest) -> Result<DataBatchOutcome, String> {
    validate_job(job)?;
    if request.sources.is_empty() {
        return Err("Add at least one file.".into());
    }
    let directory = PathBuf::from(&request.destination_directory);
    fs::create_dir_all(&directory).map_err(|_| "The output folder could not be created.".to_string())?;
    let handle = JobHandle::start(app, job)?;
    let total = request.sources.len() as u32;
    let mut items = Vec::new();
    for (index, source) in request.sources.iter().enumerate() {
        if handle.is_cancelled() {
            return Ok(DataBatchOutcome { items, canceled: true });
        }
        let label = Path::new(source).file_name().and_then(|name| name.to_str()).unwrap_or("file").to_string();
        emit_batch_progress(app, job, Some(index as f64 / total as f64 * 100.0), index as u32, total, label);
        items.push(process(source, &directory, request.operation));
    }
    emit_batch_progress(app, job, Some(100.0), total.saturating_sub(1), total, String::new());
    Ok(DataBatchOutcome { items, canceled: false })
}

#[tauri::command]
pub async fn batch_data(app: AppHandle, job: String, request: DataBatchRequest) -> Result<DataBatchOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || run(&app, &job, &request))
        .await
        .map_err(|_| "The batch stopped unexpectedly.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_new_files_beside_and_skips_files_with_nothing_to_change() {
        let root = std::env::temp_dir().join(format!("editfiles-batch-data-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let notes = root.join("notes.txt");
        fs::write(&notes, b"a\r\nb\r\n").unwrap();
        let lf = root.join("unix.txt");
        fs::write(&lf, b"a\n").unwrap();
        let sheet = root.join("people.csv");
        fs::write(&sheet, b"a,b\n1,2\n").unwrap();

        let item = process(notes.to_str().unwrap(), &root, DataBatchOp::Lf);
        assert_eq!(fs::read(root.join("notes-lf.txt")).unwrap(), b"a\nb\n");
        assert_eq!(item.message, "2 line endings to LF");
        assert_eq!(fs::read(&notes).unwrap(), b"a\r\nb\r\n");
        // Running again names the next output "-2", never replacing the first.
        process(notes.to_str().unwrap(), &root, DataBatchOp::Lf);
        assert!(root.join("notes-lf-2.txt").exists());

        let skipped = process(lf.to_str().unwrap(), &root, DataBatchOp::Lf);
        assert!(skipped.skipped && skipped.path.is_none() && skipped.error.is_none());

        process(sheet.to_str().unwrap(), &root, DataBatchOp::CsvTsv);
        assert_eq!(fs::read(root.join("people-converted.tsv")).unwrap(), b"a\tb\n1\t2\n");
        let refused = process(notes.to_str().unwrap(), &root, DataBatchOp::ToXlsx);
        assert!(refused.skipped && refused.error.is_none());
        assert_eq!(refused.message, "Not a spreadsheet file");
        assert!(process(notes.to_str().unwrap(), &root, DataBatchOp::PrettyJson).skipped);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_an_over_cap_file_before_reading_it() {
        let root = std::env::temp_dir().join(format!(
            "editfiles-batch-data-large-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let big = root.join("big.csv");
        let file = fs::File::create(&big).unwrap();
        // Sparse: the size is real, the disk cost is not.
        file.set_len(65 * 1024 * 1024).unwrap();
        let item = process(big.to_str().unwrap(), &root, DataBatchOp::Lf);
        let error = item.error.expect("over the cap");
        assert!(error.contains("spreadsheet"), "unexpected error: {error}");
        assert!(item.path.is_none() && item.bytes == 0);
        fs::remove_dir_all(root).unwrap();
    }
}
