//! Save writes the edits back into the open file (docs/REDESIGN.md 2.2).
//!
//! Before the first in-place save of a file in this session, the version that was opened
//! is copied into the app's data folder, so Revert to Original always works and nothing is
//! lost by saving. Kept versions are removed 7 days after they were made.

use crate::files::{canonical_file, finish_atomic, temp_sibling, write_atomic};
use crate::tables;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const KEEP_FOR: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// Opened file → its kept last-opened version, for files saved in place this session.
static KEPT: OnceLock<Mutex<HashMap<PathBuf, PathBuf>>> = OnceLock::new();

fn kept() -> &'static Mutex<HashMap<PathBuf, PathBuf>> {
    KEPT.get_or_init(|| Mutex::new(HashMap::new()))
}

fn kept_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("kept-originals"))
        .map_err(|_| "The app data folder is unavailable.".to_string())
}

/// Copy the opened version of `path` aside, once per session.
fn keep_original(root: &Path, path: &Path) -> Result<(), String> {
    let mut map = kept().lock().map_err(|_| "Saving is unavailable.".to_string())?;
    if let Some(existing) = map.get(path) {
        if existing.exists() {
            return Ok(());
        }
    }
    let digest = Sha256::digest(path.to_string_lossy().as_bytes());
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let hex: String = digest.iter().take(12).map(|byte| format!("{byte:02x}")).collect();
    let folder = root.join(format!("{hex}-{stamp}"));
    fs::create_dir_all(&folder).map_err(|_| "The original could not be kept, so nothing was saved.".to_string())?;
    let name = path.file_name().ok_or("This file has no name.")?;
    let target = folder.join(name);
    fs::copy(path, &target).map_err(|_| "The original could not be kept, so nothing was saved.".to_string())?;
    map.insert(path.to_path_buf(), target);
    Ok(())
}

/// Keep the original, then move `temp` (already written beside `path`) over it.
fn replace(root: &Path, path: &Path, temp: &Path) -> Result<u64, String> {
    if let Err(error) = keep_original(root, path) {
        let _ = fs::remove_file(temp);
        return Err(error);
    }
    finish_atomic(temp, path)
}

/// Keep the opened version and move `temp` over `path`. The streamed table save (`tables.rs`)
/// uses this so Revert to Original still works, and a failed keep removes the temp file.
pub fn replace_keeping_original(app: &tauri::AppHandle, path: &Path, temp: &Path) -> Result<u64, String> {
    replace(&kept_root(app)?, path, temp)
}

fn write_replacing(root: &Path, path: &Path, bytes: &[u8]) -> Result<u64, String> {
    keep_original(root, path)?;
    write_atomic(path, bytes)
}

/// Remove kept versions older than 7 days. Best effort.
pub fn clean_kept(app: &tauri::AppHandle) {
    let Ok(root) = kept_root(app) else { return };
    let Ok(entries) = fs::read_dir(&root) else { return };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .map(|modified| now.duration_since(modified).unwrap_or_default() > KEEP_FOR)
            .unwrap_or(false);
        if old {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

// ---------- text ----------

use editfiles_core_text::encoding::{TextEncoding, detect_encoding, encode_with, uses_crlf};

/// Encode `text` the way `original` was encoded: same encoding, byte-order mark and line
/// endings. Returns the bytes and whether the encoding had to change to UTF-8.
#[cfg(test)]
fn encode_like(original: &[u8], text: &str) -> (Vec<u8>, bool) {
    encode_with(original, text, false, None)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    bytes: u64,
    /// True when the file had to change to UTF-8 to hold every character.
    converted_to_utf8: bool,
}

/// How a text file is stored, for the text window's status bar: its encoding and line endings.
/// Save keeps both (see `encode_like`).
#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TextDescription {
    encoding: String,
    line_ending: &'static str,
}

fn describe_text_bytes(bytes: &[u8]) -> TextDescription {
    let encoding = match detect_encoding(bytes) {
        TextEncoding::Utf8 { bom: false } => "UTF-8".to_string(),
        TextEncoding::Utf8 { bom: true } => "UTF-8 with BOM".to_string(),
        TextEncoding::Utf16 { little_endian: true } => "UTF-16 LE".to_string(),
        TextEncoding::Utf16 { little_endian: false } => "UTF-16 BE".to_string(),
        TextEncoding::Legacy(encoding) => encoding.name().to_string(),
    };
    let line_ending = if uses_crlf(bytes) { "CRLF" } else { "LF" };
    TextDescription { encoding, line_ending }
}

#[tauri::command]
pub async fn describe_text_file(path: String) -> Result<TextDescription, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = canonical_file(Path::new(&path))?;
        let bytes = fs::read(&path).map_err(|_| "This file could not be read.".to_string())?;
        Ok(describe_text_bytes(&bytes))
    })
    .await
    .map_err(|_| "Reading the text file stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn save_text_in_place(
    app: tauri::AppHandle,
    path: String,
    text: String,
    utf8: Option<bool>,
    line_ending: Option<String>,
) -> Result<SaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_text_in_place_blocking(app, path, text, utf8, line_ending)
    })
    .await
    .map_err(|_| "Saving the text file stopped unexpectedly.".to_string())?
}

fn save_text_in_place_blocking(
    app: tauri::AppHandle,
    path: String,
    text: String,
    utf8: Option<bool>,
    line_ending: Option<String>,
) -> Result<SaveResult, String> {
    let path = canonical_file(Path::new(&path))?;
    let original = fs::read(&path).map_err(|_| "This file could not be read.".to_string())?;
    let (bytes, converted) = encode_with(&original, &text, utf8.unwrap_or(false), line_ending.as_deref());
    let written = write_replacing(&kept_root(&app)?, &path, &bytes)?;
    Ok(SaveResult { bytes: written, converted_to_utf8: converted })
}

// ---------- PDF ----------

/// Save the page edits of an open PDF (rotate, delete, reorder, insert) back into it.
#[tauri::command]
pub async fn save_pdf_in_place(app: tauri::AppHandle, path: String, data: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || save_pdf_in_place_blocking(app, path, data))
        .await
        .map_err(|_| "Saving the PDF stopped unexpectedly.".to_string())?
}

fn save_pdf_in_place_blocking(app: tauri::AppHandle, path: String, data: String) -> Result<u64, String> {
    use base64::Engine;
    let path = canonical_file(Path::new(&path))?;
    if crate::files::extension(&path) != "pdf" {
        return Err("Only a PDF can be saved this way.".into());
    }
    if data.len() > 400 * 1024 * 1024 {
        return Err("This PDF is too large to save safely.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "The edited PDF was invalid, so nothing was saved.".to_string())?;
    if !bytes.starts_with(b"%PDF") {
        return Err("The edited PDF was invalid, so nothing was saved.".into());
    }
    write_replacing(&kept_root(&app)?, &path, &bytes)
}

// ---------- tables ----------

#[tauri::command]
pub async fn save_table_in_place(
    app: tauri::AppHandle,
    path: String,
    rows: Vec<Vec<String>>,
    sheet: Option<usize>,
    base: Option<String>,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_table_in_place_blocking(app, path, rows, sheet, base)
    })
    .await
    .map_err(|_| "Saving the spreadsheet stopped unexpectedly.".to_string())?
}

fn save_table_in_place_blocking(
    app: tauri::AppHandle,
    path: String,
    rows: Vec<Vec<String>>,
    sheet: Option<usize>,
    base: Option<String>,
) -> Result<u64, String> {
    let path = canonical_file(Path::new(&path))?;
    let extension = crate::files::extension(&path);
    let delimiter = match extension.as_str() {
        "csv" => b',',
        "tsv" => b'\t',
        _ => return Err("This spreadsheet format can't be saved in place. Use Export… instead.".into()),
    };
    // A partly loaded sheet keeps every row and column the preview never loaded.
    use tauri::Manager;
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|_| "The table work folder is unavailable.".to_string())?;
    let rows = tables::rows_to_write(&cache, &path, sheet, base.as_deref(), rows)?;
    let temp = temp_sibling(&path)?;
    if let Err(error) = tables::write_delimited(&temp, &rows, delimiter) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    replace(&kept_root(&app)?, &path, &temp)
}

/// One sheet of a workbook being saved: its edited preview, and what it needs to be
/// merged with (`sheet` when only part of it was loaded, `base` after a transform).
#[derive(serde::Deserialize)]
pub struct WorkbookSheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    pub sheet: Option<usize>,
    pub base: Option<String>,
}

/// A sheet's name and every one of its rows.
pub type NamedRows = (String, Vec<Vec<String>>);

/// The whole of every sheet, as `(name, rows)` for the XLSX writer.
pub fn workbook_rows(app: &tauri::AppHandle, source: &Path, sheets: Vec<WorkbookSheet>) -> Result<Vec<NamedRows>, String> {
    use tauri::Manager;
    let cache = app.path().app_cache_dir().map_err(|_| "The table work folder is unavailable.".to_string())?;
    sheets
        .into_iter()
        .map(|item| Ok((item.name, tables::rows_to_write(&cache, source, item.sheet, item.base.as_deref(), item.rows)?)))
        .collect()
}

/// Save an opened XLSX in place as values-only XLSX (docs/REDESIGN.md 9.3). The opened
/// version is kept, so Revert to Original still brings back formulas and formatting.
#[tauri::command]
pub async fn save_workbook_in_place(
    app: tauri::AppHandle,
    path: String,
    sheets: Vec<WorkbookSheet>,
    options: editfiles_core_table::WriteOptions,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_workbook_in_place_blocking(app, path, sheets, options)
    })
    .await
    .map_err(|_| "Saving the workbook stopped unexpectedly.".to_string())?
}

fn save_workbook_in_place_blocking(
    app: tauri::AppHandle,
    path: String,
    sheets: Vec<WorkbookSheet>,
    options: editfiles_core_table::WriteOptions,
) -> Result<u64, String> {
    let path = canonical_file(Path::new(&path))?;
    if crate::files::extension(&path) != "xlsx" {
        return Err("Only XLSX files are saved in place. Use Save As XLSX… for this workbook.".into());
    }
    let sheets = workbook_rows(&app, &path, sheets)?;
    let bytes = editfiles_core_table::write_workbook(&sheets, &options)?;
    let temp = temp_sibling(&path)?;
    if fs::write(&temp, &bytes).is_err() {
        let _ = fs::remove_file(&temp);
        return Err("The workbook could not be written.".into());
    }
    replace(&kept_root(&app)?, &path, &temp)
}

// ---------- images and media ----------

fn same_format(a: &str, b: &str) -> bool {
    let norm = |ext: &str| match ext {
        "jpeg" | "jpe" => "jpg".to_string(),
        "tif" => "tiff".to_string(),
        other => other.to_string(),
    };
    norm(a) == norm(b)
}

/// Put the working file `source` (same format) in place of the opened file `path`.
#[tauri::command]
pub async fn replace_with_working(app: tauri::AppHandle, path: String, source: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || replace_with_working_blocking(app, path, source))
        .await
        .map_err(|_| "Saving the edited file stopped unexpectedly.".to_string())?
}

fn replace_with_working_blocking(app: tauri::AppHandle, path: String, source: String) -> Result<u64, String> {
    let path = canonical_file(Path::new(&path))?;
    let source = canonical_file(Path::new(&source))?;
    if source == path {
        return Ok(fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0));
    }
    let (from, to) = (crate::files::extension(&source), crate::files::extension(&path));
    if !same_format(&from, &to) {
        return Err(format!(
            "The edited file is {}, not {}. Use Export… to choose a format.",
            from.to_uppercase(),
            to.to_uppercase()
        ));
    }
    let temp = temp_sibling(&path)?;
    if fs::copy(&source, &temp).is_err() {
        let _ = fs::remove_file(&temp);
        return Err("The edited file could not be written.".into());
    }
    replace(&kept_root(&app)?, &path, &temp)
}

// ---------- revert ----------

/// Put the last-opened version back. Returns false when the file was never saved in place
/// this session, so the file on disk already is the opened version.
#[tauri::command]
pub async fn revert_to_original(path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || revert_to_original_blocking(path))
        .await
        .map_err(|_| "Reverting stopped unexpectedly.".to_string())?
}

pub(crate) fn revert_to_original_blocking(path: String) -> Result<bool, String> {
    let path = canonical_file(Path::new(&path))?;
    let kept_path = kept()
        .lock()
        .map_err(|_| "Revert is unavailable.".to_string())?
        .get(&path)
        .cloned();
    let Some(kept_path) = kept_path else { return Ok(false) };
    let bytes = fs::read(&kept_path).map_err(|_| "The opened version is no longer available.".to_string())?;
    write_atomic(&path, &bytes)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    #[test]
    fn describes_encoding_and_line_endings() {
        let plain = super::describe_text_bytes(b"one\ntwo\n");
        assert_eq!((plain.encoding.as_str(), plain.line_ending), ("UTF-8", "LF"));
        let windows = super::describe_text_bytes(b"\xEF\xBB\xBFone\r\ntwo\r\n");
        assert_eq!((windows.encoding.as_str(), windows.line_ending), ("UTF-8 with BOM", "CRLF"));
        let utf16 = super::describe_text_bytes(&[0xFF, 0xFE, b'a', 0]);
        assert_eq!(utf16.encoding, "UTF-16 LE");
    }

    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("editfiles-save-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn keeps_encoding_bom_and_line_endings() {
        let (bytes, converted) = encode_like(b"\xEF\xBB\xBFa\r\nb\r\n", "a\nb\nc\n");
        assert_eq!(bytes, b"\xEF\xBB\xBFa\r\nb\r\nc\r\n");
        assert!(!converted);

        let (bytes, _) = encode_like(b"a\nb\n", "a\r\nb\n");
        assert_eq!(bytes, b"a\nb\n");

        let utf16 = [0xFF, 0xFE, b'h', 0, b'i', 0];
        let (bytes, _) = encode_like(&utf16, "ok");
        assert_eq!(bytes, vec![0xFF, 0xFE, b'o', 0, b'k', 0]);

        let latin = encoding_rs::WINDOWS_1252.encode("café crème déjà vu à la française").0.into_owned();
        let (bytes, converted) = encode_like(&latin, "café");
        assert_eq!(bytes, vec![b'c', b'a', b'f', 0xE9]);
        assert!(!converted);
        let (bytes, converted) = encode_like(&latin, "日本");
        assert!(converted);
        assert_eq!(bytes, "日本".as_bytes());

        // Convert to UTF-8 and the line-ending items replace what the file had.
        assert_eq!(encode_with(&latin, "café\n", true, Some("CRLF")).0, "café\r\n".as_bytes());
        assert_eq!(encode_with(&utf16, "a\nb", true, Some("LF")).0, b"a\nb");
        assert_eq!(encode_with(b"\xEF\xBB\xBFa\r\n", "a\n", true, Some("LF")).0, b"\xEF\xBB\xBFa\n");
    }

    #[test]
    fn saves_in_place_keeps_the_original_and_reverts() {
        let dir = temp_dir("roundtrip");
        let root = dir.join("kept");
        let file = dir.join("notes.txt");
        fs::write(&file, "first").unwrap();
        let file = fs::canonicalize(&file).unwrap();

        write_replacing(&root, &file, b"second").unwrap();
        write_replacing(&root, &file, b"third").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "third");

        assert!(revert_to_original_blocking(file.to_string_lossy().to_string()).unwrap());
        assert_eq!(fs::read_to_string(&file).unwrap(), "first");

        let other = dir.join("never-saved.txt");
        fs::write(&other, "x").unwrap();
        assert!(!revert_to_original_blocking(other.to_string_lossy().to_string()).unwrap());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn same_format_treats_jpeg_spellings_alike() {
        assert!(same_format("jpeg", "jpg"));
        assert!(same_format("tif", "tiff"));
        assert!(!same_format("png", "jpg"));
    }
}
