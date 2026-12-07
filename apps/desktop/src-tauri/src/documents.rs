use crate::jobs::{Job, JobEvent};
use crate::limits;
use editfiles_core_pdf as pdf_core;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
pub struct PdfInfo {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub pages: usize,
}

pub fn canonical_pdf(path: &Path) -> Result<PathBuf, String> {
    let canonical = fs::canonicalize(path)
        .map_err(|_| "This file could not be found.".to_string())?;
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "This file could not be read.".to_string())?;
    if !metadata.is_file() {
        return Err("That path is not a file.".into());
    }
    let is_pdf = canonical
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false);
    if !is_pdf {
        return Err("This operation requires a PDF file.".into());
    }
    limits::check_open("pdf", "native", metadata.len())?;
    Ok(canonical)
}

pub fn inspect_pdf(path: &Path) -> Result<PdfInfo, String> {
    let canonical = canonical_pdf(path)?;
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "This file could not be read.".to_string())?;

    // Metadata only: reads the page tree without building the whole document (N3).
    let pdf_metadata = lopdf::Document::load_metadata(&canonical).map_err(|error| {
        let message = error.to_string().to_lowercase();
        if message.contains("encrypt") || message.contains("password") {
            "This PDF is password-protected. Unlock it first.".to_string()
        } else {
            "Could not read this PDF. It may be damaged or use an unsupported format.".to_string()
        }
    })?;

    if pdf_metadata.encrypted {
        return Err("This PDF is password-protected. Unlock it first.".into());
    }

    let pages = pdf_metadata.page_count as usize;
    if pages == 0 {
        return Err("This PDF has no pages.".into());
    }

    let name = canonical
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Document.pdf")
        .to_string();

    Ok(PdfInfo {
        path: canonical.to_string_lossy().to_string(),
        name,
        size: metadata.len(),
        pages,
    })
}

pub fn label_for_path(path: &str) -> String {
    let digest = Sha256::digest(path.as_bytes());
    let mut label = String::with_capacity(20);
    label.push_str("doc-");
    for byte in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(label, "{byte:02x}");
    }
    label
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_stable_and_unique() {
        let first = label_for_path("/tmp/a.pdf");
        let second = label_for_path("/tmp/a.pdf");
        let third = label_for_path("/tmp/b.pdf");
        assert_eq!(first, second);
        assert_ne!(first, third);
        assert!(first.starts_with("doc-"));
        assert_eq!(first.len(), 20);
    }

    #[test]
    fn reads_the_fixture_page_count() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample-3-page.pdf");
        let info = inspect_pdf(&fixture).expect("fixture should parse");
        assert_eq!(info.pages, 3);
        assert!(info.size > 0);
        assert_eq!(info.name, "sample-3-page.pdf");
    }
}

fn read_pdf_bytes_at(source: &Path) -> Result<Vec<u8>, String> {
    let canonical = canonical_pdf(source)?;
    fs::read(&canonical).map_err(|_| "This PDF could not be read from disk.".to_string())
}

fn write_pdf_bytes(destination: &Path, bytes: &[u8]) -> Result<u64, String> {
    let temp = crate::files::temp_sibling(destination)?;
    if fs::write(&temp, bytes).is_err() {
        let _ = fs::remove_file(&temp);
        return Err("The PDF copy could not be written.".to_string());
    }
    crate::files::finish_atomic(&temp, destination)
}

pub fn extract_pdf_pages_to(
    source: &Path,
    destination: &Path,
    pages: &[u32],
) -> Result<u64, String> {
    let bytes = read_pdf_bytes_at(source)?;
    let output = pdf_core::extract_pdf_pages(&bytes, pages)?;
    write_pdf_bytes(destination, &output)
}

pub fn merge_pdfs_to<P: AsRef<Path>>(sources: &[P], destination: &Path) -> Result<(usize, u64), String> {
    let mut documents = Vec::with_capacity(sources.len());
    for source in sources {
        documents.push(read_pdf_bytes_at(source.as_ref())?);
    }
    let (output, pages) = pdf_core::merge_pdfs(&documents)?;
    let bytes = write_pdf_bytes(destination, &output)?;
    Ok((pages, bytes))
}

pub fn rotate_pdf_pages_to(
    source: &Path,
    destination: &Path,
    pages: &[u32],
    degrees: i64,
) -> Result<u64, String> {
    let bytes = read_pdf_bytes_at(source)?;
    let output = pdf_core::rotate_pdf_pages(&bytes, pages, degrees)?;
    write_pdf_bytes(destination, &output)
}

pub fn split_pdf_to(source: &Path, destination: &Path) -> Result<(usize, u64), String> {
    let bytes = read_pdf_bytes_at(source)?;
    let pages = pdf_core::split_pdf(&bytes)?;
    if pages.is_empty() {
        return Err("This PDF has no pages.".into());
    }
    fs::create_dir_all(destination)
        .map_err(|_| "The output folder could not be created.".to_string())?;
    let stem = source
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("document");
    let width = pages.len().to_string().len().max(2);
    let mut written = 0;
    for (index, page) in pages.iter().enumerate() {
        let number = index + 1;
        let base = format!("{stem}-page-{number:0width$}");
        let mut path = destination.join(format!("{base}.pdf"));
        let mut suffix = 2;
        while path.exists() {
            path = destination.join(format!("{base}-{suffix}.pdf"));
            suffix += 1;
        }
        written += write_pdf_bytes(&path, page)?;
    }
    Ok((pages.len(), written))
}

// ---------- commands ----------
//
// Every command that touches file contents runs off the main thread, so a long PDF
// operation never freezes the other windows (docs/LARGE_FILES_PLAN.md 3.1).

pub(crate) fn copy_pdf_blocking(source: &Path, destination: &Path) -> Result<u64, String> {
    let source_path = canonical_pdf(source)?;
    crate::files::refuse_same_path(&source_path, destination)?;
    let temp = crate::files::temp_sibling(destination)?;
    if std::fs::copy(&source_path, &temp).is_err() {
        let _ = std::fs::remove_file(&temp);
        return Err("The PDF copy could not be written.".into());
    }
    crate::files::finish_atomic(&temp, destination)
}

pub(crate) fn compress_pdf_blocking(source: &Path, destination: &Path) -> Result<(u64, u64), String> {
    let source_path = canonical_pdf(source)?;
    crate::files::refuse_same_path(&source_path, destination)?;

    let before = fs::metadata(&source_path)
        .map_err(|_| "The source size could not be read.".to_string())?
        .len();
    limits::check_operation("pdf.compress", "native", before)?;

    let bytes = fs::read(&source_path)
        .map_err(|_| "This PDF could not be read for compression.".to_string())?;
    let compressed = pdf_core::compress_pdf(&bytes)?;
    let temp = crate::files::temp_sibling(destination)?;
    if fs::write(&temp, &compressed).is_err() {
        let _ = fs::remove_file(&temp);
        return Err("The compressed copy could not be written.".into());
    }
    let after = crate::files::finish_atomic(&temp, destination)?;
    Ok((before, after))
}

#[tauri::command]
pub async fn copy_pdf(source: String, destination: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        copy_pdf_blocking(Path::new(&source), Path::new(&destination))
    })
    .await
    .map_err(|_| "The PDF copy stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn compress_pdf(source: String, destination: String) -> Result<(u64, u64), String> {
    tauri::async_runtime::spawn_blocking(move || {
        compress_pdf_blocking(Path::new(&source), Path::new(&destination))
    })
    .await
    .map_err(|_| "The compression stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn merge_pdfs(sources: Vec<String>, destination: String) -> Result<(usize, u64), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let destination_path = Path::new(&destination);
        let mut canonical_sources = Vec::with_capacity(sources.len());
        for source in &sources {
            let canonical = canonical_pdf(Path::new(source))?;
            crate::files::refuse_same_path(&canonical, destination_path)?;
            canonical_sources.push(canonical);
        }
        merge_pdfs_to(&canonical_sources, destination_path)
    })
    .await
    .map_err(|_| "Combine PDFs stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn extract_pdf_pages(
    source: String,
    destination: String,
    pages: Vec<u32>,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source_path = canonical_pdf(Path::new(&source))?;
        let destination_path = Path::new(&destination);
        crate::files::refuse_same_path(&source_path, destination_path)?;
        extract_pdf_pages_to(&source_path, destination_path, &pages)
    })
    .await
    .map_err(|_| "The page extraction stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn rotate_pdf(
    source: String,
    destination: String,
    pages: Vec<u32>,
    degrees: i64,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source_path = canonical_pdf(Path::new(&source))?;
        let destination_path = Path::new(&destination);
        crate::files::refuse_same_path(&source_path, destination_path)?;
        rotate_pdf_pages_to(&source_path, destination_path, &pages, degrees)
    })
    .await
    .map_err(|_| "The page rotation stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn split_pdf(source: String, destination: String) -> Result<(usize, u64), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source_path = canonical_pdf(Path::new(&source))?;
        split_pdf_to(&source_path, Path::new(&destination))
    })
    .await
    .map_err(|_| "Splitting the PDF stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn read_pdf_bytes(path: String) -> Result<Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let canonical = canonical_pdf(Path::new(&path))?;
        fs::read(&canonical).map_err(|_| "This PDF could not be read from disk.".to_string())
    })
    .await
    .map_err(|_| "Reading the PDF stopped unexpectedly.".to_string())??;
    Ok(Response::new(bytes))
}

// ---------- page edits by path ----------
//
// An edit never sends the PDF over IPC. The command takes the document's path and a small
// page operation; the edited version is written under the app cache and the viewer reloads
// it through the asset protocol (docs/LARGE_FILES_PLAN.md 3.2).
//
// Version 0 is the original file. Each edit writes <n>.pdf under
// app_cache_dir/pdf-versions/<doc-hash>/, and Undo/Redo only move the version pointer. The
// pointer lives for this session, so a reopened document always starts from its file on disk.

/// One page edit from `PdfPageOp` in contracts.ts. No bytes: the document stays on disk.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PdfOp {
    Rotate {
        #[serde(default)]
        pages: Vec<u32>,
        #[serde(default)]
        degrees: i64,
    },
    Delete {
        pages: Vec<u32>,
    },
    Move {
        from: u32,
        to: u32,
    },
    Insert {
        to: u32,
        source: String,
    },
    Undo,
    Redo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfOpResult {
    pub pages: usize,
    pub version: u32,
    /// The current version's file: the original at version 0, otherwise a cache copy.
    pub path: String,
}

/// An `onEvent` channel that a caller may leave out. Tauri resolves `Channel` from the
/// command payload, so a plain `Option<Channel>` cannot be deserialized; this checks the key
/// first and only asks `Channel` for its id when it is present.
pub struct OptionalChannel(pub Option<Channel<JobEvent>>);

impl<'de, R: tauri::Runtime> tauri::ipc::CommandArg<'de, R> for OptionalChannel {
    fn from_command(
        command: tauri::ipc::CommandItem<'de, R>,
    ) -> Result<Self, tauri::ipc::InvokeError> {
        let present = matches!(
            command.message.payload(),
            tauri::ipc::InvokeBody::Json(value) if value.get(command.key).is_some()
        );
        if !present {
            return Ok(Self(None));
        }
        <Channel<JobEvent> as tauri::ipc::CommandArg<'de, R>>::from_command(command)
            .map(|channel| Self(Some(channel)))
    }
}

#[derive(Debug, Clone)]
struct VersionEntry {
    version: u32,
    /// Page count by version number. Index 0 describes the original.
    pages: Vec<usize>,
}

const VERSION_RETENTION: Duration = Duration::from_secs(24 * 60 * 60);

static VERSIONS: OnceLock<Mutex<HashMap<PathBuf, VersionEntry>>> = OnceLock::new();
static VERSION_LOCK: Mutex<()> = Mutex::new(());

fn versions() -> &'static Mutex<HashMap<PathBuf, VersionEntry>> {
    VERSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn versions_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|directory| directory.join("pdf-versions"))
        .map_err(|_| "The PDF work folder is unavailable.".to_string())
}

fn versions_folder(root: &Path, document: &Path) -> PathBuf {
    root.join(label_for_path(&document.to_string_lossy()))
}

fn version_file(folder: &Path, document: &Path, version: u32) -> PathBuf {
    if version == 0 {
        document.to_path_buf()
    } else {
        folder.join(format!("{version}.pdf"))
    }
}

fn reset_versions_folder(folder: &Path) -> Result<(), String> {
    if folder.exists() {
        fs::remove_dir_all(folder)
            .map_err(|_| "The old PDF versions could not be cleared.".to_string())?;
    }
    fs::create_dir_all(folder)
        .map_err(|_| "The PDF versions folder could not be created.".to_string())
}

fn remove_versions_from(folder: &Path, first: u32) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_pdf = path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(|extension| extension.eq_ignore_ascii_case("pdf"))
            .unwrap_or(false);
        if !is_pdf {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };
        let Ok(number) = stem.parse::<u32>() else {
            continue;
        };
        if number >= first {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Remove version folders left by earlier sessions, like the media working cache.
fn prune_version_folders(root: &Path, keep: Option<&Path>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if keep == Some(path.as_path()) {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|time| now.duration_since(time).ok())
            .map(|age| age > VERSION_RETENTION)
            .unwrap_or(false);
        if old {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn page_count_file(path: &Path) -> Result<usize, String> {
    let metadata = lopdf::Document::load_metadata(path).map_err(|error| {
        let message = error.to_string().to_lowercase();
        if message.contains("encrypt") || message.contains("password") {
            "This PDF is password-protected. Unlock it first.".to_string()
        } else {
            "Could not read this PDF. It may be damaged or use an unsupported format.".to_string()
        }
    })?;
    if metadata.encrypted {
        return Err("This PDF is password-protected. Unlock it first.".into());
    }
    Ok(metadata.page_count as usize)
}

fn entry_for(folder: &Path, document: &Path) -> Result<VersionEntry, String> {
    let mut map = versions()
        .lock()
        .map_err(|_| "The PDF versions are unavailable.".to_string())?;
    if let Some(entry) = map.get(document) {
        return Ok(entry.clone());
    }
    // A new session for this document starts at its file on disk, not at an old cache copy.
    reset_versions_folder(folder)?;
    let pages = page_count_file(document)?;
    let entry = VersionEntry {
        version: 0,
        pages: vec![pages],
    };
    map.insert(document.to_path_buf(), entry.clone());
    Ok(entry)
}

fn store_entry(document: &Path, entry: &VersionEntry) -> Result<(), String> {
    versions()
        .lock()
        .map_err(|_| "The PDF versions are unavailable.".to_string())?
        .insert(document.to_path_buf(), entry.clone());
    Ok(())
}

fn pages_at(entry: &VersionEntry, folder: &Path, document: &Path, version: u32) -> Result<usize, String> {
    if let Some(pages) = entry.pages.get(version as usize).copied() {
        if pages > 0 {
            return Ok(pages);
        }
    }
    page_count_file(&version_file(folder, document, version))
}

fn apply_pdf_edit(
    op: &PdfOp,
    bytes: &[u8],
    current_pages: usize,
    job: Option<&Job>,
) -> Result<(Vec<u8>, usize), String> {
    let check = |done: usize, total: usize, label: &str| -> Result<(), String> {
        if let Some(job) = job {
            job.check()?;
            job.progress(done as u64, Some(total as u64), label);
        }
        Ok(())
    };
    match op {
        PdfOp::Rotate { pages, degrees } => {
            let output = pdf_core::rotate_pdf_pages_checked(bytes, pages, *degrees, |done, total| {
                check(done, total, "Rotating pages…")
            })?;
            Ok((output, current_pages))
        }
        PdfOp::Delete { pages } => {
            let keep = pdf_core::pages_without(current_pages, pages)?;
            let output = pdf_core::write_pages_checked(bytes, &keep, |done, total| {
                check(done, total, "Deleting pages…")
            })?;
            Ok((output, keep.len()))
        }
        PdfOp::Move { from, to } => {
            let order = pdf_core::pages_moved(current_pages, *from, *to)?;
            let output = pdf_core::write_pages_checked(bytes, &order, |done, total| {
                check(done, total, "Moving pages…")
            })?;
            Ok((output, order.len()))
        }
        PdfOp::Insert { to, source } => {
            if let Some(job) = job {
                job.check()?;
            }
            let source_bytes = read_pdf_bytes_at(Path::new(source))?;
            let result = pdf_core::insert_pdf_pages(bytes, &source_bytes, *to);
            if let Some(job) = job {
                job.check()?;
            }
            result
        }
        PdfOp::Undo | PdfOp::Redo => unreachable!("Undo and Redo move the version pointer"),
    }
}

pub(crate) fn apply_pdf_op_in(
    root: &Path,
    path: &Path,
    op: &PdfOp,
    job: Option<&Job>,
) -> Result<PdfOpResult, String> {
    let _guard = VERSION_LOCK
        .lock()
        .map_err(|_| "The PDF edit is unavailable.".to_string())?;
    let document = canonical_pdf(path)?;
    let folder = versions_folder(root, &document);
    prune_version_folders(root, Some(&folder));
    let mut entry = entry_for(&folder, &document)?;

    match op {
        PdfOp::Undo => {
            if entry.version == 0 {
                return Err("There is nothing to undo.".into());
            }
            let version = entry.version - 1;
            let pages = pages_at(&entry, &folder, &document, version)?;
            entry.version = version;
            if entry.pages.len() <= version as usize {
                entry.pages.resize(version as usize + 1, 0);
            }
            entry.pages[version as usize] = pages;
            store_entry(&document, &entry)?;
            let path = version_file(&folder, &document, version);
            return Ok(PdfOpResult {
                pages,
                version,
                path: path.to_string_lossy().to_string(),
            });
        }
        PdfOp::Redo => {
            let version = entry.version + 1;
            let path = version_file(&folder, &document, version);
            if !path.is_file() {
                return Err("There is nothing to redo.".into());
            }
            let pages = pages_at(&entry, &folder, &document, version)?;
            entry.version = version;
            if entry.pages.len() <= version as usize {
                entry.pages.resize(version as usize + 1, 0);
            }
            entry.pages[version as usize] = pages;
            store_entry(&document, &entry)?;
            return Ok(PdfOpResult {
                pages,
                version,
                path: path.to_string_lossy().to_string(),
            });
        }
        _ => {}
    }

    let current_file = version_file(&folder, &document, entry.version);
    let bytes = fs::read(&current_file)
        .map_err(|_| "This PDF could not be read for editing.".to_string())?;
    let current_pages = pages_at(&entry, &folder, &document, entry.version)?;
    let (output, pages) = apply_pdf_edit(op, &bytes, current_pages, job)?;

    let version = entry.version + 1;
    remove_versions_from(&folder, version);
    let destination = version_file(&folder, &document, version);
    write_pdf_bytes(&destination, &output)?;

    entry.version = version;
    entry.pages.truncate(version as usize);
    entry.pages.push(pages);
    store_entry(&document, &entry)?;

    Ok(PdfOpResult {
        pages,
        version,
        path: destination.to_string_lossy().to_string(),
    })
}

pub(crate) fn pdf_versions_clear_in(root: &Path, path: &Path) -> Result<(), String> {
    let _guard = VERSION_LOCK
        .lock()
        .map_err(|_| "The PDF versions are unavailable.".to_string())?;
    let document = canonical_pdf(path)?;
    let folder = versions_folder(root, &document);
    versions()
        .lock()
        .map_err(|_| "The PDF versions are unavailable.".to_string())?
        .remove(&document);
    if folder.exists() {
        fs::remove_dir_all(&folder)
            .map_err(|_| "The PDF versions could not be cleared.".to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn pdf_apply_op(
    app: AppHandle,
    path: String,
    op: PdfOp,
    job: Option<String>,
    on_event: OptionalChannel,
) -> Result<PdfOpResult, String> {
    let job = Job::start(&app, job, on_event.0)?;
    tauri::async_runtime::spawn_blocking(move || {
        job.run(|job| {
            job.started(None);
            job.check()?;
            let root = versions_root(&app)?;
            let result = apply_pdf_op_in(&root, Path::new(&path), &op, Some(job))?;
            let _ = app.asset_protocol_scope().allow_file(Path::new(&result.path));
            job.progress(
                result.pages as u64,
                Some(result.pages as u64),
                "Pages updated.",
            );
            Ok(result)
        })
    })
    .await
    .map_err(|_| "Changing the PDF stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn pdf_versions_clear(app: AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = versions_root(&app)?;
        pdf_versions_clear_in(&root, Path::new(&path))
    })
    .await
    .map_err(|_| "Clearing the PDF versions stopped unexpectedly.".to_string())?
}

// ---------- raw file writes ----------
//
// Canvas output, generated files and PDF versions go back to Rust as a raw request body.
// The path travels in a small ASCII header (percent-encoded so it can hold any name), so
// no bytes are base64-encoded and nothing large is serialized (docs/LARGE_FILES_PLAN.md 3.2).

const DESTINATION_HEADER: &str = "x-editfiles-destination";
const SOURCE_HEADER: &str = "x-editfiles-source";

fn percent_decode(value: &str) -> Result<String, String> {
    let bytes = value.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return Err("The file path header is invalid.".into());
            }
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3])
                .map_err(|_| "The file path header is invalid.".to_string())?;
            let byte = u8::from_str_radix(hex, 16)
                .map_err(|_| "The file path header is invalid.".to_string())?;
            output.push(byte);
            index += 3;
        } else {
            output.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(output).map_err(|_| "The file path header is invalid.".to_string())
}

fn header_path(headers: &tauri::http::HeaderMap, name: &str) -> Result<Option<PathBuf>, String> {
    let Some(value) = headers.get(name) else {
        return Ok(None);
    };
    let value = value
        .to_str()
        .map_err(|_| format!("The {name} header is invalid."))?;
    let decoded = percent_decode(value)?;
    if decoded.is_empty() {
        return Ok(None);
    }
    Ok(Some(PathBuf::from(decoded)))
}

fn write_raw_file(
    destination: PathBuf,
    source: Option<PathBuf>,
    bytes: Vec<u8>,
) -> Result<u64, String> {
    if destination.as_os_str().is_empty() {
        return Err("Choose where to save this file.".into());
    }
    if let Some(parent) = destination.parent() {
        if !parent.as_os_str().is_empty() && !parent.is_dir() {
            fs::create_dir_all(parent)
                .map_err(|_| "The output folder could not be created.".to_string())?;
        }
    }
    if let Some(source) = source {
        if let Ok(canonical) = fs::canonicalize(&source) {
            crate::files::refuse_same_path(&canonical, &destination)?;
        }
    }
    crate::files::write_atomic(&destination, &bytes)
}

#[tauri::command]
pub async fn write_file(request: tauri::ipc::Request<'_>) -> Result<u64, String> {
    let destination = header_path(request.headers(), DESTINATION_HEADER)?
        .ok_or_else(|| "The destination is missing.".to_string())?;
    let source = header_path(request.headers(), SOURCE_HEADER)?;
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("This command takes raw file bytes.".into())
        }
    };
    tauri::async_runtime::spawn_blocking(move || write_raw_file(destination, source, bytes))
        .await
        .map_err(|_| "Writing the file stopped unexpectedly.".to_string())?
}

#[cfg(test)]
mod page_operation_tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample-3-page.pdf")
    }

    fn temp_dir() -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "editfiles-pdf-{}-{stamp}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("temp dir");
        path
    }

    #[test]
    fn extracts_pages_in_requested_order() {
        let directory = temp_dir();
        let destination = directory.join("two-pages.pdf");
        let bytes = extract_pdf_pages_to(&fixture(), &destination, &[2, 1]).expect("extract");
        assert!(bytes > 0);
        let info = inspect_pdf(&destination).expect("inspect extracted");
        assert_eq!(info.pages, 2);
        let document = lopdf::Document::load(&destination).expect("load extracted");
        assert_eq!(document.get_pages().len(), 2);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn merges_two_pdfs() {
        let directory = temp_dir();
        let destination = directory.join("merged.pdf");
        let sources = vec![
            fixture().to_string_lossy().to_string(),
            fixture().to_string_lossy().to_string(),
        ];
        let (pages, bytes) = merge_pdfs_to(&sources, &destination).expect("merge");
        assert_eq!(pages, 6);
        assert!(bytes > 0);
        assert_eq!(inspect_pdf(&destination).expect("inspect merged").pages, 6);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rotates_one_page() {
        let directory = temp_dir();
        let destination = directory.join("rotated.pdf");
        let bytes = rotate_pdf_pages_to(&fixture(), &destination, &[1], 90).expect("rotate");
        assert!(bytes > 0);
        let document = lopdf::Document::load(&destination).expect("load rotated");
        let page_id = *document.get_pages().get(&1).expect("page 1");
        let rotation = document
            .get_dictionary(page_id)
            .expect("page dict")
            .get(b"Rotate")
            .and_then(|value| value.as_i64())
            .unwrap_or(0);
        assert_eq!(rotation, 90);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn splits_every_page() {
        let directory = temp_dir();
        let (count, bytes) = split_pdf_to(&fixture(), &directory).expect("split");
        assert_eq!(count, 3);
        assert!(bytes > 0);
        for number in 1..=3 {
            let page = directory.join(format!("sample-3-page-page-{number:02}.pdf"));
            assert!(page.exists(), "missing {page:?}");
            assert_eq!(inspect_pdf(&page).expect("inspect page").pages, 1);
        }
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn extract_does_not_leak_unselected_pages_and_sets_valid_parent() {
        let directory = temp_dir();
        let source_path = directory.join("two-page-secret.pdf");
        let extracted_path = directory.join("only-page-1.pdf");

        let mut doc = lopdf::Document::with_version("1.5");
        let catalog_id = doc.new_object_id(); // (1, 0) in source!
        let pages_id = doc.new_object_id();
        let content1 = doc.add_object(lopdf::Stream::new(
            lopdf::Dictionary::new(),
            b"BT (PUBLIC-PAGE-1) Tj ET".to_vec(),
        ));
        let content2 = doc.add_object(lopdf::Stream::new(
            lopdf::Dictionary::new(),
            b"BT (CONFIDENTIAL-PAGE-2) Tj ET".to_vec(),
        ));
        let mut p1 = lopdf::Dictionary::new();
        p1.set("Type", "Page");
        p1.set("Parent", pages_id);
        p1.set("MediaBox", vec![0.into(), 0.into(), 612.into(), 792.into()]);
        p1.set("Contents", content1);
        let p1_id = doc.add_object(p1);

        let mut p2 = lopdf::Dictionary::new();
        p2.set("Type", "Page");
        p2.set("Parent", pages_id);
        p2.set("MediaBox", vec![0.into(), 0.into(), 612.into(), 792.into()]);
        p2.set("Contents", content2);
        let p2_id = doc.add_object(p2);

        let mut pages = lopdf::Dictionary::new();
        pages.set("Type", "Pages");
        pages.set("Kids", vec![p1_id.into(), p2_id.into()]);
        pages.set("Count", 2);
        doc.objects.insert(pages_id, lopdf::Object::Dictionary(pages));

        let mut catalog = lopdf::Dictionary::new();
        catalog.set("Type", "Catalog");
        catalog.set("Pages", pages_id);
        doc.objects.insert(catalog_id, lopdf::Object::Dictionary(catalog));
        doc.trailer.set("Root", catalog_id);
        doc.save(&source_path).expect("save source");

        extract_pdf_pages_to(&source_path, &extracted_path, &[1]).expect("extract page 1");

        let extracted = lopdf::Document::load(&extracted_path).expect("load extracted");
        assert_eq!(extracted.get_pages().len(), 1);
        let root_pages = extracted
            .catalog()
            .expect("catalog")
            .get(b"Pages")
            .expect("Pages ref")
            .as_reference()
            .expect("ref");
        let extracted_page_id = *extracted.get_pages().get(&1).expect("page 1");
        let page_parent = extracted
            .get_dictionary(extracted_page_id)
            .expect("page dict")
            .get(b"Parent")
            .expect("Parent")
            .as_reference()
            .expect("parent ref");
        assert_eq!(page_parent, root_pages);

        // Verify page 2's content stream was never cloned into the extracted PDF.
        for object in extracted.objects.values() {
            if let lopdf::Object::Stream(stream) = object {
                let raw = stream
                    .decompressed_content()
                    .unwrap_or_else(|_| stream.content.clone());
                let text = String::from_utf8_lossy(&raw);
                assert!(
                    !text.contains("CONFIDENTIAL-PAGE-2"),
                    "unselected page content leaked into extracted PDF"
                );
            }
        }
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rotate_inherits_parent_rotation_and_deduplicates_pages() {
        let directory = temp_dir();
        let source_path = directory.join("inherited-rotate.pdf");
        let rotated_path = directory.join("rotated.pdf");

        let mut doc = lopdf::Document::load(fixture()).expect("load fixture");
        let pages_id = doc
            .catalog()
            .expect("catalog")
            .get(b"Pages")
            .expect("pages")
            .as_reference()
            .expect("ref");
        doc.get_object_mut(pages_id)
            .expect("pages obj")
            .as_dict_mut()
            .expect("pages dict")
            .set("Rotate", 90);
        doc.save(&source_path).expect("save inherited");

        rotate_pdf_pages_to(&source_path, &rotated_path, &[1, 1], 90).expect("rotate");
        let rotated = lopdf::Document::load(&rotated_path).expect("load rotated");
        let page_id = *rotated.get_pages().get(&1).expect("page 1");
        let angle = rotated
            .get_dictionary(page_id)
            .expect("page dict")
            .get(b"Rotate")
            .and_then(|value| value.as_i64())
            .unwrap_or(0);
        assert_eq!(angle, 180);
        let _ = fs::remove_dir_all(directory);
    }

    fn version_fixture() -> (PathBuf, PathBuf, PathBuf) {
        let root = temp_dir();
        let document = root.join("document.pdf");
        fs::copy(fixture(), &document).expect("copy fixture");
        let document = fs::canonicalize(&document).expect("canonical fixture");
        let cache = root.join("cache");
        (root, document, cache)
    }

    fn folder_for(cache: &Path, document: &Path) -> PathBuf {
        versions_folder(cache, document)
    }

    fn apply_test(root: &Path, path: &Path, op: &PdfOp) -> Result<PdfOpResult, String> {
        apply_pdf_op_in(root, path, op, None)
    }

    #[test]
    fn edits_write_version_files_and_undo_redo_move_the_pointer() {
        let (root, document, cache) = version_fixture();
        let folder = folder_for(&cache, &document);

        let rotated = apply_test(
            &cache,
            &document,
            &PdfOp::Rotate {
                pages: vec![1, 2, 3],
                degrees: 90,
            },
        )
        .expect("rotate");
        assert_eq!(rotated.version, 1);
        assert_eq!(rotated.pages, 3);
        assert_eq!(Path::new(&rotated.path), folder.join("1.pdf"));

        let deleted = apply_test(&cache, &document, &PdfOp::Delete { pages: vec![2] })
            .expect("delete");
        assert_eq!(deleted.version, 2);
        assert_eq!(deleted.pages, 2);
        assert_eq!(Path::new(&deleted.path), folder.join("2.pdf"));
        assert_eq!(page_count_file(Path::new(&deleted.path)).expect("pages"), 2);

        let undone = apply_test(&cache, &document, &PdfOp::Undo).expect("undo");
        assert_eq!(undone.version, 1);
        assert_eq!(undone.pages, 3);
        assert_eq!(Path::new(&undone.path), folder.join("1.pdf"));

        let redone = apply_test(&cache, &document, &PdfOp::Redo).expect("redo");
        assert_eq!(redone.version, 2);
        assert_eq!(redone.pages, 2);

        let undone_again = apply_test(&cache, &document, &PdfOp::Undo).expect("undo");
        assert_eq!(undone_again.version, 1);
        let original = apply_test(&cache, &document, &PdfOp::Undo).expect("undo to original");
        assert_eq!(original.version, 0);
        assert_eq!(original.pages, 3);
        assert_eq!(Path::new(&original.path), document);
        assert!(apply_test(&cache, &document, &PdfOp::Undo).is_err());

        let redone_original = apply_test(&cache, &document, &PdfOp::Redo).expect("redo");
        assert_eq!(redone_original.version, 1);
        assert_eq!(Path::new(&redone_original.path), folder.join("1.pdf"));

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_new_edit_after_undo_drops_the_redo_branch() {
        let (root, document, cache) = version_fixture();
        let folder = folder_for(&cache, &document);

        apply_test(
            &cache,
            &document,
            &PdfOp::Rotate {
                pages: vec![1],
                degrees: 90,
            },
        )
        .expect("rotate");
        apply_test(&cache, &document, &PdfOp::Delete { pages: vec![3] }).expect("delete");
        apply_test(&cache, &document, &PdfOp::Undo).expect("undo");

        let replaced = apply_test(
            &cache,
            &document,
            &PdfOp::Rotate {
                pages: vec![1],
                degrees: 180,
            },
        )
        .expect("rotate again");
        assert_eq!(replaced.version, 2);
        assert_eq!(replaced.pages, 3);
        assert!(folder.join("1.pdf").is_file());
        assert!(folder.join("2.pdf").is_file());
        assert!(!folder.join("3.pdf").exists());
        assert!(apply_test(&cache, &document, &PdfOp::Redo).is_err());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn moves_and_inserts_pages_into_the_version_files() {
        let (root, document, cache) = version_fixture();
        let source = root.join("source.pdf");
        fs::copy(fixture(), &source).expect("copy source");
        let source = fs::canonicalize(&source).expect("canonical source");

        let moved = apply_test(
            &cache,
            &document,
            &PdfOp::Move { from: 1, to: 3 },
        )
        .expect("move");
        assert_eq!(moved.version, 1);
        assert_eq!(moved.pages, 3);

        let inserted = apply_test(
            &cache,
            &document,
            &PdfOp::Insert {
                to: 2,
                source: source.to_string_lossy().to_string(),
            },
        )
        .expect("insert");
        assert_eq!(inserted.version, 2);
        assert_eq!(inserted.pages, 6);
        assert_eq!(page_count_file(Path::new(&inserted.path)).expect("pages"), 6);

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn clearing_versions_removes_the_folder_and_starts_again_at_one() {
        let (root, document, cache) = version_fixture();
        let folder = folder_for(&cache, &document);

        apply_test(
            &cache,
            &document,
            &PdfOp::Rotate {
                pages: vec![],
                degrees: 90,
            },
        )
        .expect("rotate");
        assert!(folder.join("1.pdf").is_file());

        pdf_versions_clear_in(&cache, &document).expect("clear");
        assert!(!folder.exists());

        let again = apply_test(
            &cache,
            &document,
            &PdfOp::Rotate {
                pages: vec![],
                degrees: 90,
            },
        )
        .expect("rotate after clear");
        assert_eq!(again.version, 1);

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn page_operation_inputs_are_small_paths_not_documents() {
        // The edit itself is a path plus a tiny operation: no Vec<u8> and nothing large.
        assert!(std::mem::size_of::<PdfOp>() < 256);
        assert!(std::mem::size_of::<PdfOpResult>() < 256);

        let (root, document, cache) = version_fixture();
        let result = apply_test(&cache, &document, &PdfOp::Delete { pages: vec![1] })
            .expect("delete");
        assert!(Path::new(&result.path).is_file());
        assert!(Path::new(&result.path).starts_with(folder_for(&cache, &document)));
        assert!(
            fs::metadata(&result.path).expect("metadata").len() < 1024 * 1024,
            "the edit's result is a path, not the document itself"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn writes_raw_bytes_atomically_and_refuses_the_source() {
        let directory = temp_dir();
        let source = directory.join("source.pdf");
        fs::write(&source, b"%PDF-source").expect("source");
        let destination = directory.join("written.pdf");

        let written = write_raw_file(
            destination.clone(),
            Some(source.clone()),
            b"hello from editfiles".to_vec(),
        )
        .expect("write");
        assert_eq!(written, 20);
        assert_eq!(fs::read(&destination).expect("read"), b"hello from editfiles");

        assert!(write_raw_file(source.clone(), Some(source.clone()), b"x".to_vec()).is_err());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn decodes_percent_encoded_paths() {
        assert_eq!(percent_decode("a%20b%2Fc.pdf").expect("space"), "a b/c.pdf");
        assert_eq!(
            percent_decode("caf%C3%A9.pdf").expect("unicode"),
            "café.pdf"
        );
        assert!(percent_decode("%zz").is_err());
    }
}
