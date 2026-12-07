use crate::files::{available_path, canonical_file, finish_atomic, refuse_same_path, temp_sibling, write_atomic};
use crate::jobs::{Job, JobEvent};
use crate::limits;
use editfiles_core_table::index::RecordIndex;
use editfiles_core_table::{
    CombineOp, CombineResult, MAX_COLUMNS, MAX_DELIMITED_READ_BYTES, MAX_ROWS, OtherTable, combine,
    read_first_sheet as read_first_sheet_bytes, write_combine_outputs, MAX_EXPORT_DELIMITED_BYTES, MAX_WORKBOOK_BYTES,
    Summary, TableOp, current_rows as current_rows_bytes, preview_rows, read_table as read_table_bytes,
    rows_for_export as rows_for_export_bytes, transform_rows,
};
use editfiles_core_text::encoding::{detect_encoding, TextEncoding};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom};
use std::path::Path;
use tauri::ipc::Channel;
use tauri::AppHandle;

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


// ---------- large-table sessions (docs/LARGE_FILES_PLAN.md 3.4 and Phase 3B) ----------
//
// A delimited file gets one session per open: a sparse `RecordIndex` built in 4 MB chunks.
// A page is read from the nearest sparse offset with the csv reader, so a 2 GB CSV never
// becomes a `Vec<Vec<String>>`. Workbooks keep the bounded first-sheet preview; they are
// not streamed here because the app crate cannot reach calamine's streaming reader.

/// A session is dropped after this long without a read.
const SESSION_MAX_AGE: Duration = Duration::from_secs(30 * 60);
const MAX_SESSIONS: usize = 8;
const INDEX_CHUNK: usize = 4 * 1024 * 1024;
const HEAD_BYTES: u64 = 64 * 1024;
/// The most rows one `table_rows` call returns.
const MAX_PAGE_ROWS: usize = 5000;
/// Progress is reported after this many records written.
const SAVE_PROGRESS_ROWS: u64 = 4096;

enum TableKind {
    Delimited { delimiter: u8, crlf: bool },
    /// A workbook: the preview is bounded and saving in place is not supported.
    Workbook,
}

struct TableSession {
    path: PathBuf,
    kind: TableKind,
    encoding: &'static encoding_rs::Encoding,
    index: Option<RecordIndex>,
    /// The first rows, for a session with no usable index (a workbook or UTF-16 CSV).
    preview: Vec<Vec<String>>,
    row_count: u64,
    column_count: usize,
    touched: Instant,
}

static TABLE_SESSIONS: OnceLock<Mutex<HashMap<String, TableSession>>> = OnceLock::new();

fn table_sessions() -> &'static Mutex<HashMap<String, TableSession>> {
    TABLE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn table_session_state_error() -> String {
    "The spreadsheet sessions are unavailable.".into()
}

fn missing_table_session() -> String {
    "This spreadsheet is no longer open for reading.".into()
}

fn new_table_session_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    format!(
        "table-{}-{stamp}-{}",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    )
}

fn prune_table_sessions(map: &mut HashMap<String, TableSession>, path: &Path) {
    map.retain(|_, session| session.touched.elapsed() < SESSION_MAX_AGE && session.path != path);
    while map.len() >= MAX_SESSIONS {
        let Some(oldest) = map
            .iter()
            .min_by_key(|(_, session)| session.touched)
            .map(|(id, _)| id.clone())
        else {
            break;
        };
        map.remove(&oldest);
    }
}

/// A UTF-8 sample that may end inside a multi-byte character is cut back to the last
/// complete character before the encoding is guessed.
fn detection_sample(head: &[u8]) -> &[u8] {
    match std::str::from_utf8(head) {
        Ok(_) => head,
        Err(error) if error.error_len().is_none() => &head[..error.valid_up_to()],
        Err(_) => head,
    }
}

fn encoding_rs_for(encoding: TextEncoding) -> &'static encoding_rs::Encoding {
    match encoding {
        TextEncoding::Utf8 { .. } => encoding_rs::UTF_8,
        TextEncoding::Utf16 { little_endian: true } => encoding_rs::UTF_16LE,
        TextEncoding::Utf16 { little_endian: false } => encoding_rs::UTF_16BE,
        TextEncoding::Legacy(encoding) => encoding,
    }
}

fn read_head(file: &mut File, total: u64) -> Result<Vec<u8>, String> {
    let want = total.min(HEAD_BYTES) as usize;
    let mut head = vec![0u8; want];
    let mut done = 0usize;
    while done < want {
        let read = file
            .read(&mut head[done..])
            .map_err(|_| "The table could not be read.".to_string())?;
        if read == 0 {
            break;
        }
        done += read;
    }
    head.truncate(done);
    Ok(head)
}

/// Build the sparse record index for a delimited file, reporting bytes and checking Cancel.
fn build_record_index(path: &Path, delimiter: u8, job: Option<&Job>) -> Result<RecordIndex, String> {
    let mut file = File::open(path).map_err(|_| "The table could not be opened.".to_string())?;
    let total = file
        .metadata()
        .map_err(|_| "The table could not be opened.".to_string())?
        .len();
    let mut index = RecordIndex::new(delimiter);
    let mut buffer = vec![0u8; INDEX_CHUNK];
    let mut position = 0u64;
    while position < total {
        if let Some(job) = job {
            job.check()?;
        }
        let want = ((total - position) as usize).min(INDEX_CHUNK);
        let read = file
            .read(&mut buffer[..want])
            .map_err(|_| "The table could not be read.".to_string())?;
        if read == 0 {
            break;
        }
        index.push(&buffer[..read]);
        position += read as u64;
        if let Some(job) = job {
            job.progress(
                position,
                Some(total),
                format!("Indexing… {} rows", group_digits(index.record_count())),
            );
        }
    }
    index.finish();
    Ok(index)
}

/// A decoded view over raw bytes, so the csv reader understands a legacy encoding and a
/// positional read can start at a byte offset.
struct DecodedReader<R: Read> {
    inner: R,
    decoder: encoding_rs::Decoder,
    input: Vec<u8>,
    input_start: usize,
    input_end: usize,
    output: String,
    output_pos: usize,
    done: bool,
    flushed: bool,
}

impl<R: Read> DecodedReader<R> {
    fn new(inner: R, encoding: &'static encoding_rs::Encoding, at_start: bool) -> Self {
        Self {
            inner,
            decoder: if at_start {
                encoding.new_decoder()
            } else {
                encoding.new_decoder_without_bom_handling()
            },
            input: vec![0u8; 64 * 1024],
            input_start: 0,
            input_end: 0,
            output: String::new(),
            output_pos: 0,
            done: false,
            flushed: false,
        }
    }
}

impl<R: Read> Read for DecodedReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        loop {
            if self.output_pos < self.output.len() {
                let bytes = self.output.as_bytes();
                let count = (bytes.len() - self.output_pos).min(buffer.len());
                buffer[..count].copy_from_slice(&bytes[self.output_pos..self.output_pos + count]);
                self.output_pos += count;
                return Ok(count);
            }
            self.output.clear();
            self.output_pos = 0;

            if self.input_start == self.input_end {
                if self.done {
                    if !self.flushed {
                        self.flushed = true;
                        let _ = self.decoder.decode_to_string(&[], &mut self.output, true);
                        if !self.output.is_empty() {
                            continue;
                        }
                    }
                    return Ok(0);
                }
                self.input_end = self.inner.read(&mut self.input)?;
                self.input_start = 0;
                if self.input_end == 0 {
                    self.done = true;
                    continue;
                }
            }

            loop {
                let source = &self.input[self.input_start..self.input_end];
                let spare = self
                    .decoder
                    .max_utf8_buffer_length(source.len())
                    .unwrap_or_else(|| source.len().saturating_mul(3).saturating_add(16));
                self.output.reserve(spare.max(16));
                let (result, used, _) = self.decoder.decode_to_string(source, &mut self.output, self.done);
                self.input_start += used;
                match result {
                    encoding_rs::CoderResult::InputEmpty => break,
                    encoding_rs::CoderResult::OutputFull => {
                        if used == 0 {
                            return Err(std::io::Error::new(
                                std::io::ErrorKind::InvalidData,
                                "The table could not be read.",
                            ));
                        }
                    }
                }
            }
            self.input_start = self.input_end;
        }
    }
}

/// `count` records from the byte offset `offset`, skipping `skip` records first. The read
/// stays inside one row, so the result is bounded by the page size.
fn read_page(
    path: &Path,
    encoding: &'static encoding_rs::Encoding,
    delimiter: u8,
    offset: u64,
    skip: u64,
    count: usize,
) -> Result<Vec<Vec<String>>, String> {
    let mut file = File::open(path).map_err(|_| "The table could not be opened.".to_string())?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|_| "The table could not be read.".to_string())?;
    let reader = DecodedReader::new(file, encoding, offset == 0);
    let mut csv_reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(reader);
    let mut rows = Vec::with_capacity(count.min(1024));
    let mut record = csv::StringRecord::new();
    let mut index = 0u64;
    loop {
        match csv_reader.read_record(&mut record) {
            Ok(true) => {
                if index >= skip {
                    rows.push(record.iter().map(str::to_string).collect());
                    if rows.len() >= count {
                        break;
                    }
                }
                index += 1;
            }
            Ok(false) => break,
            Err(_) => return Err("The table could not be parsed.".to_string()),
        }
    }
    Ok(rows)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableOpenSheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column_count: Option<usize>,
}

/// `TableData` plus the session id and delimiter the host keeps for `table_rows` and
/// `table_save_patch`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableOpenInfo {
    pub session: String,
    pub format: String,
    pub sheets: Vec<TableOpenSheet>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delimiter: Option<String>,
}

/// The first cells of an XLSX sheet, read from the sheet XML stream instead of loading the
/// whole workbook (docs/LARGE_FILES_PLAN.md 3.4). The declared range gives the sheet size
/// without touching every cell.
fn read_xlsx_preview(path: &Path) -> Result<(String, Vec<Vec<String>>, bool), String> {
    use calamine::{DataRef, Reader, Xlsx};

    let file = File::open(path).map_err(|_| "The workbook could not be read.".to_string())?;
    let mut workbook = Xlsx::new(BufReader::new(file))
        .map_err(|_| "The workbook could not be read.".to_string())?;
    let names = workbook.sheet_names().to_owned();
    let name = names.first().cloned().unwrap_or_else(|| "Sheet1".into());
    let mut reader = workbook
        .worksheet_cells_reader(&name)
        .map_err(|_| "The workbook could not be read.".to_string())?;
    let dimensions = reader.dimensions();
    let start = dimensions.start;
    let row_total = (dimensions.end.0.saturating_sub(start.0) + 1) as usize;
    let column_total = (dimensions.end.1.saturating_sub(start.1) + 1) as usize;
    let mut rows: Vec<Vec<String>> = Vec::new();
    while let Some(cell) = reader
        .next_cell()
        .map_err(|_| "The workbook could not be read.".to_string())?
    {
        let (row, column) = cell.get_position();
        if row < start.0 {
            continue;
        }
        let row = (row - start.0) as usize;
        let column = (column - start.1) as usize;
        if row >= MAX_ROWS {
            break;
        }
        if column >= MAX_COLUMNS {
            continue;
        }
        if rows.len() <= row {
            rows.resize(row + 1, Vec::new());
        }
        if rows[row].len() <= column {
            rows[row].resize(column + 1, String::new());
        }
        rows[row][column] = match cell.get_value() {
            DataRef::Int(value) => value.to_string(),
            DataRef::Float(value) => value.to_string(),
            DataRef::String(value) => value.clone(),
            DataRef::SharedString(value) => (*value).to_string(),
            DataRef::Bool(value) => value.to_string(),
            DataRef::DateTime(value) => value.to_string(),
            DataRef::DateTimeIso(value) => value.clone(),
            DataRef::DurationIso(value) => value.clone(),
            DataRef::Error(value) => value.to_string(),
            DataRef::Empty => String::new(),
        };
    }
    let width = rows.iter().map(Vec::len).max().unwrap_or(0).min(MAX_COLUMNS);
    for row in &mut rows {
        row.resize(width, String::new());
    }
    while rows.len() < row_total.min(MAX_ROWS) {
        rows.push(vec![String::new(); width]);
    }
    let truncated = row_total > MAX_ROWS || column_total > MAX_COLUMNS;
    Ok((name, rows, truncated))
}

fn open_table(path: &str, job: Option<&Job>) -> Result<TableOpenInfo, String> {
    let canonical = canonical_file(Path::new(path))?;
    let extension = crate::files::extension(&canonical);
    let total = fs::metadata(&canonical)
        .map_err(|_| "The table could not be opened.".to_string())?
        .len();
    if total == 0 {
        return Err("This file is empty.".into());
    }
    if let Some(job) = job {
        job.started(Some(total));
    }

    let session = new_table_session_id();
    let info = if extension == "csv" || extension == "tsv" {
        let delimiter = if extension == "tsv" { b'\t' } else { b',' };
        let mut file = File::open(&canonical).map_err(|_| "The table could not be opened.".to_string())?;
        let head = read_head(&mut file, total)?;
        let detected = detect_encoding(detection_sample(&head));

        if matches!(detected, TextEncoding::Utf16 { .. }) {
            // A record index scans for the comma and newline bytes, which UTF-16 stores in
            // two bytes. Keep the bounded preview instead of showing wrong rows.
            let table = read_table_bytes_from_path(&canonical, &extension)?;
            let sheet = table.sheets.into_iter().next().ok_or_else(|| "This table has no sheets.".to_string())?;
            let column_count = sheet.rows.iter().map(Vec::len).max().unwrap_or(0);
            let preview = sheet.rows.iter().take(MAX_ROWS).map(|row| row.iter().take(MAX_COLUMNS).cloned().collect()).collect();
            {
                let mut map = table_sessions().lock().map_err(|_| table_session_state_error())?;
                prune_table_sessions(&mut map, &canonical);
                map.insert(
                    session.clone(),
                    TableSession {
                        path: canonical.clone(),
                        kind: TableKind::Delimited { delimiter, crlf: crate::text_view::line_ending_of(&head, detected) == "CRLF" },
                        encoding: encoding_rs_for(detected),
                        index: None,
                        preview,
                        row_count: 0,
                        column_count,
                        touched: Instant::now(),
                    },
                );
            }
            TableOpenInfo {
                session,
                format: table.format,
                sheets: vec![TableOpenSheet {
                    name: sheet.name,
                    rows: sheet.rows.into_iter().map(|row| row.into_iter().take(MAX_COLUMNS).collect()).collect(),
                    truncated: sheet.truncated,
                    row_count: None,
                    column_count: None,
                }],
                delimiter: Some(if delimiter == b'\t' { "\t".into() } else { ",".into() }),
            }
        } else {
            let encoding = encoding_rs_for(detected);
            let crlf = crate::text_view::line_ending_of(&head, detected) == "CRLF";
            let index = build_record_index(&canonical, delimiter, job)?;
            let row_count = index.record_count();
            let column_count = index.columns();
            let rows = read_page(&canonical, encoding, delimiter, 0, 0, MAX_ROWS)?
                .into_iter()
                .map(|row| row.into_iter().take(MAX_COLUMNS).collect())
                .collect::<Vec<_>>();
            let truncated = row_count > MAX_ROWS as u64 || column_count > MAX_COLUMNS;
            {
                let mut map = table_sessions().lock().map_err(|_| table_session_state_error())?;
                prune_table_sessions(&mut map, &canonical);
                map.insert(
                    session.clone(),
                    TableSession {
                        path: canonical.clone(),
                        kind: TableKind::Delimited { delimiter, crlf },
                        encoding,
                        index: Some(index),
                        preview: rows.clone(),
                        row_count,
                        column_count,
                        touched: Instant::now(),
                    },
                );
            }
            TableOpenInfo {
                session,
                format: extension.to_uppercase(),
                sheets: vec![TableOpenSheet {
                    name: "Data".into(),
                    rows,
                    truncated,
                    row_count: Some(row_count),
                    column_count: Some(column_count),
                }],
                delimiter: Some(if delimiter == b'\t' { "\t".into() } else { ",".into() }),
            }
        }
    } else if extension == "xlsx" {
        limits::check_operation("table.workbook", "native", total)?;
        if let Some(job) = job {
            job.progress(0, Some(total), "Reading the workbook…".to_string());
        }
        let (name, rows, truncated) = read_xlsx_preview(&canonical)?;
        if let Some(job) = job {
            job.progress(total, Some(total), "Reading the workbook…".to_string());
        }
        let column_count = rows.iter().map(Vec::len).max().unwrap_or(0);
        {
            let mut map = table_sessions().lock().map_err(|_| table_session_state_error())?;
            prune_table_sessions(&mut map, &canonical);
            map.insert(
                session.clone(),
                TableSession {
                    path: canonical.clone(),
                    kind: TableKind::Workbook,
                    encoding: encoding_rs::UTF_8,
                    index: None,
                    preview: rows.clone(),
                    row_count: 0,
                    column_count,
                    touched: Instant::now(),
                },
            );
        }
        TableOpenInfo {
            session,
            format: "XLSX".into(),
            sheets: vec![TableOpenSheet {
                name,
                rows,
                truncated,
                row_count: None,
                column_count: None,
            }],
            delimiter: None,
        }
    } else if matches!(extension.as_str(), "xls" | "ods") {
        limits::check_operation("table.workbook", "native", total)?;
        let bytes = fs::read(&canonical).map_err(|_| "The workbook could not be read.".to_string())?;
        let table = read_table_bytes(&bytes, &extension)?;
        if let Some(job) = job {
            job.progress(total, Some(total), "Reading the workbook…".to_string());
        }
        let preview = table
            .sheets
            .first()
            .map(|sheet| {
                sheet
                    .rows
                    .iter()
                    .take(MAX_ROWS)
                    .map(|row| row.iter().take(MAX_COLUMNS).cloned().collect())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let column_count = preview.iter().map(Vec::len).max().unwrap_or(0);
        {
            let mut map = table_sessions().lock().map_err(|_| table_session_state_error())?;
            prune_table_sessions(&mut map, &canonical);
            map.insert(
                session.clone(),
                TableSession {
                    path: canonical.clone(),
                    kind: TableKind::Workbook,
                    encoding: encoding_rs::UTF_8,
                    index: None,
                    preview,
                    row_count: 0,
                    column_count,
                    touched: Instant::now(),
                },
            );
        }
        let format = table.format;
        TableOpenInfo {
            session,
            format,
            sheets: table
                .sheets
                .into_iter()
                .map(|sheet| TableOpenSheet {
                    name: sheet.name,
                    rows: sheet.rows,
                    truncated: sheet.truncated,
                    row_count: None,
                    column_count: None,
                })
                .collect(),
            delimiter: None,
        }
    } else {
        return Err("This spreadsheet format is not supported yet.".into());
    };
    Ok(info)
}

/// The bounded preview read the old `read_table` command used, without opening the file again.
fn read_table_bytes_from_path(path: &Path, extension: &str) -> Result<TableData, String> {
    let file = File::open(path).map_err(|_| "The table could not be opened.".to_string())?;
    let mut bytes = Vec::new();
    file.take((MAX_DELIMITED_READ_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "The table could not be read.".to_string())?;
    read_table_bytes(&bytes, extension)
}

fn rows_for_session(session: &str, from: u64, count: usize) -> Result<Vec<Vec<String>>, String> {
    let count = count.min(MAX_PAGE_ROWS);
    let (path, encoding, plan, preview) = {
        let mut map = table_sessions().lock().map_err(|_| table_session_state_error())?;
        let entry = map.get_mut(session).ok_or_else(missing_table_session)?;
        entry.touched = Instant::now();
        let plan = match &entry.kind {
            TableKind::Delimited { delimiter, .. } => entry.index.as_ref().map(|index| {
                let (offset, skip) = index.nearest_offset(from);
                (offset, skip, *delimiter)
            }),
            TableKind::Workbook => None,
        };
        if plan.is_some() && from >= entry.row_count {
            return Ok(Vec::new());
        }
        (entry.path.clone(), entry.encoding, plan, entry.preview.clone())
    };
    match plan {
        Some((offset, skip, delimiter)) => read_page(&path, encoding, delimiter, offset, skip, count),
        None => Ok(preview.into_iter().skip(from as usize).take(count).collect()),
    }
}

/// Parse `"row:column"` patch keys into the cells each row has to replace.
fn parse_patch(patch: &HashMap<String, String>) -> Result<HashMap<u64, Vec<(usize, String)>>, String> {
    let mut rows: HashMap<u64, Vec<(usize, String)>> = HashMap::new();
    for (key, value) in patch {
        let (row, column) = key
            .split_once(':')
            .ok_or_else(|| "The edit could not be applied.".to_string())?;
        let row: u64 = row.parse().map_err(|_| "The edit could not be applied.".to_string())?;
        let column: usize = column.parse().map_err(|_| "The edit could not be applied.".to_string())?;
        rows.entry(row).or_default().push((column, value.clone()));
    }
    Ok(rows)
}

/// Stream the source through the csv reader and writer, replacing the patched cells, into
/// `temp`. Returns the number of records written.
fn stream_patch(
    source: &Path,
    temp: &Path,
    delimiter: u8,
    crlf: bool,
    encoding: &'static encoding_rs::Encoding,
    patch: &HashMap<u64, Vec<(usize, String)>>,
    total: u64,
    job: Option<&Job>,
) -> Result<u64, String> {
    let input = File::open(source).map_err(|_| "The table could not be opened.".to_string())?;
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(DecodedReader::new(input, encoding, true));
    let output = File::create(temp).map_err(|_| "The table could not be written.".to_string())?;
    let mut writer = csv::WriterBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .terminator(if crlf { csv::Terminator::CRLF } else { csv::Terminator::Any(b'\n') })
        .from_writer(BufWriter::new(output));

    let mut record = csv::StringRecord::new();
    let mut row = 0u64;
    loop {
        if let Some(job) = job {
            job.check()?;
        }
        match reader.read_record(&mut record) {
            Ok(true) => {
                let mut fields: Vec<String> = record.iter().map(str::to_string).collect();
                if let Some(cells) = patch.get(&row) {
                    for (column, value) in cells {
                        if *column >= fields.len() {
                            fields.resize(column + 1, String::new());
                        }
                        fields[*column] = value.clone();
                    }
                }
                writer
                    .write_record(&fields)
                    .map_err(|_| "A table row could not be written.".to_string())?;
                row += 1;
                if let Some(job) = job {
                    if row % SAVE_PROGRESS_ROWS == 0 {
                        let done = reader.position().byte().min(total);
                        job.progress(done, Some(total), format!("Saving… {} rows", group_digits(row)));
                    }
                }
            }
            Ok(false) => break,
            Err(_) => return Err("The table could not be parsed.".to_string()),
        }
    }
    writer.flush().map_err(|_| "The table could not be finalized.".to_string())?;
    drop(writer);
    Ok(row)
}

fn save_patch(session: &str, patch: &HashMap<String, String>, app: &AppHandle, job: Option<&Job>) -> Result<u64, String> {
    let (path, delimiter, crlf, encoding) = {
        let mut map = table_sessions().lock().map_err(|_| table_session_state_error())?;
        let entry = map.get_mut(session).ok_or_else(missing_table_session)?;
        let (delimiter, crlf) = match &entry.kind {
            TableKind::Delimited { delimiter, crlf } => (*delimiter, *crlf),
            TableKind::Workbook => {
                return Err("This spreadsheet format can't be saved in place. Use Export… instead.".into());
            }
        };
        entry.touched = Instant::now();
        (entry.path.clone(), delimiter, crlf, entry.encoding)
    };
    let patch = parse_patch(patch)?;
    let total = fs::metadata(&path)
        .map_err(|_| "The table could not be opened.".to_string())?
        .len();
    let temp = temp_sibling(&path)?;
    if let Err(error) = stream_patch(&path, &temp, delimiter, crlf, encoding, &patch, total, job) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    let bytes = crate::save_in_place::replace_keeping_original(app, &path, &temp)?;

    // The file changed, so its byte offsets did. Rebuild the index so paging stays exact;
    // Cancel is not checked here because the write has already happened.
    if let Ok(index) = build_record_index(&path, delimiter, None) {
        if let Ok(mut map) = table_sessions().lock() {
            if let Some(entry) = map.get_mut(session) {
                if entry.path == path {
                    entry.encoding = encoding_rs::UTF_8;
                    entry.kind = TableKind::Delimited { delimiter, crlf };
                    entry.row_count = index.record_count();
                    entry.column_count = index.columns();
                    entry.index = Some(index);
                    entry.touched = Instant::now();
                }
            }
        }
    } else if let Ok(mut map) = table_sessions().lock() {
        if let Some(entry) = map.get_mut(session) {
            entry.index = None;
        }
    }

    Ok(bytes)
}

/// Open a table as a session: index a CSV/TSV, or show the bounded workbook preview.
#[tauri::command]
pub async fn table_open(
    app: AppHandle,
    path: String,
    job: Option<String>,
    on_event: Channel<JobEvent>,
) -> Result<TableOpenInfo, String> {
    let job = Job::start(&app, job, Some(on_event))?;
    tauri::async_runtime::spawn_blocking(move || job.run(|job| open_table(&path, Some(job))))
        .await
        .map_err(|_| "Opening the spreadsheet stopped unexpectedly.".to_string())?
}

/// `count` rows from row `from` (0-based) of the open sheet.
#[tauri::command]
pub async fn table_rows(session: String, from: u64, count: usize) -> Result<Vec<Vec<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || rows_for_session(&session, from, count))
        .await
        .map_err(|_| "Reading the spreadsheet stopped unexpectedly.".to_string())?
}

/// Save the edited cells by streaming the source into a new file, keeping the original for
/// Revert. Resolves the size written.
#[tauri::command]
pub async fn table_save_patch(
    app: AppHandle,
    session: String,
    patch: HashMap<String, String>,
    job: Option<String>,
    on_event: Channel<JobEvent>,
) -> Result<u64, String> {
    let job = Job::start(&app, job, Some(on_event))?;
    tauri::async_runtime::spawn_blocking(move || {
        job.run(|job| save_patch(&session, &patch, &app, Some(job)))
    })
    .await
    .map_err(|_| "Saving the spreadsheet stopped unexpectedly.".to_string())?
}

/// Release an open session when the window closes.
#[tauri::command]
pub fn table_close(session: String) -> Result<(), String> {
    if let Ok(mut map) = table_sessions().lock() {
        map.remove(&session);
    }
    Ok(())
}

fn group_digits(value: u64) -> String {
    let digits = value.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, character) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 {
            out.push(',');
        }
        out.push(character);
    }
    out
}

#[cfg(test)]
mod session_tests {
    use super::*;
    use editfiles_core_table::index::STRIDE;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        let dir = std::env::temp_dir().join(format!("editfiles-tableview-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn indexes_quoted_newlines_and_pages_from_offsets() {
        let dir = temp_dir("pages");
        let file = dir.join("orders.csv");
        let mut text = String::from("Name,Notes\n");
        for index in 0..(STRIDE + 20) {
            if index % 2 == 0 {
                text.push_str(&format!("row {index},\"two\nlines\"\n"));
            } else {
                text.push_str(&format!("row {index},plain\n"));
            }
        }
        fs::write(&file, text).unwrap();

        let index = build_record_index(&file, b',', None).expect("index");
        assert_eq!(index.record_count(), STRIDE + 21);
        assert_eq!(index.columns(), 2);
        let rows = read_page(&file, encoding_rs::UTF_8, b',', 0, 0, 3).expect("first page");
        assert_eq!(rows[0], vec!["Name", "Notes"]);
        assert_eq!(rows[1], vec!["row 0", "two\nlines"]);
        assert_eq!(rows[2], vec!["row 1", "plain"]);

        let (offset, skip) = index.nearest_offset(STRIDE + 10);
        let rows = read_page(&file, encoding_rs::UTF_8, b',', offset, skip, 3).expect("later page");
        assert_eq!(rows[0], vec![format!("row {}", STRIDE + 9), "plain".to_string()]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_patch_changes_only_that_cell() {
        let dir = temp_dir("patch");
        let file = dir.join("people.csv");
        let source = "Name,Role\nAvery,Design\nSam,Engineering\n";
        fs::write(&file, source).unwrap();
        let temp = dir.join("patched.csv");

        let mut patch: HashMap<u64, Vec<(usize, String)>> = HashMap::new();
        patch.insert(2, vec![(1, "Product".to_string())]);
        let rows = stream_patch(&file, &temp, b',', false, encoding_rs::UTF_8, &patch, source.len() as u64, None)
            .expect("patch");
        assert_eq!(rows, 3);
        assert_eq!(fs::read_to_string(&temp).unwrap(), "Name,Role\nAvery,Design\nSam,Product\n");

        let mut parsed = HashMap::new();
        parsed.insert("2:1".to_string(), "Product".to_string());
        assert_eq!(parse_patch(&parsed).unwrap(), patch);
        assert!(parse_patch(&HashMap::from([("bad".to_string(), "x".to_string())])).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn keeps_crlf_and_quoted_fields() {
        let dir = temp_dir("crlf");
        let file = dir.join("windows.csv");
        let source = "A,B\r\n\"one, two\",\"say \"\"hi\"\"\"\r\n";
        fs::write(&file, source).unwrap();
        let temp = dir.join("out.csv");
        let patch = HashMap::new();
        stream_patch(&file, &temp, b',', true, encoding_rs::UTF_8, &patch, source.len() as u64, None).expect("write");
        let text = fs::read_to_string(&temp).unwrap();
        assert!(text.starts_with("A,B\r\n"));
        assert!(text.contains("\"one, two\",\"say \"\"hi\"\"\"\r\n"));
        let _ = fs::remove_dir_all(dir);
    }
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
