use crate::documents::inspect_pdf;
use crate::limits;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

static ATOMIC_TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Files the user opened this session. No command may write over one of them, even when
/// the write comes from a working copy in the app cache rather than from the file itself.
static PROTECTED_ORIGINALS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();

fn protected_originals() -> &'static Mutex<HashSet<PathBuf>> {
    PROTECTED_ORIGINALS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Remember an opened file so later exports can never replace it.
pub fn protect_original(path: &Path) {
    if let Ok(canonical) = fs::canonicalize(path) {
        if let Ok(mut set) = protected_originals().lock() {
            set.insert(canonical);
        }
    }
}

#[cfg(unix)]
fn same_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(left), Ok(right)) => left.dev() == right.dev() && left.ino() == right.ino(),
        _ => false,
    }
}

#[cfg(not(unix))]
fn same_file(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(left), Ok(right)) => left == right,
        _ => false,
    }
}

/// True when `destination` would land on `original`: the same file on disk, or (for a
/// destination that does not exist yet) the same folder and the same name ignoring case.
fn lands_on(original: &Path, destination: &Path) -> bool {
    if destination.exists() {
        return same_file(original, destination);
    }
    let (Some(dst_name), Some(dst_parent), Some(src_name), Some(src_parent)) = (
        destination.file_name(),
        destination.parent(),
        original.file_name(),
        original.parent(),
    ) else {
        return false;
    };
    let parent = if dst_parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        dst_parent
    };
    let Ok(dst_parent_canonical) = fs::canonicalize(parent) else {
        return false;
    };
    dst_parent_canonical == src_parent
        && dst_name.to_string_lossy().to_lowercase() == src_name.to_string_lossy().to_lowercase()
}

#[derive(Debug, Clone, Serialize)]
pub struct FileInfo {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub kind: String,
    pub extension: String,
    pub pages: usize,
    pub entries: Vec<String>,
    pub detail: String,
}

const TEXT_EXTENSIONS: &[&str] = &[
    "txt", "md", "markdown", "log",
    "json", "jsonc", "geojson", "ndjson", "jsonl",
    "xml", "yaml", "yml", "toml", "ini", "cfg", "conf", "env", "properties", "plist",
    "html", "htm", "css", "scss", "less",
    "js", "mjs", "cjs", "jsx", "ts", "tsx", "vue", "svelte",
    "sql", "py", "rb", "go", "rs", "java", "kt", "c", "h", "cc", "cpp", "hpp", "cs", "swift",
    "php", "lua", "pl", "r", "dart", "scala",
    "sh", "bash", "zsh", "fish", "ps1", "bat",
    "graphql", "proto", "diff", "patch", "gitignore", "editorconfig", "npmrc", "srt", "vtt", "lock",
    "csv", "tsv",
];
const KNOWN_TEXT_FILENAMES: &[&str] = &[
    "license", "readme", "changelog", "makefile", "dockerfile", "vagrantfile", "procfile",
    "gemfile", "rakefile", "justfile", "brewfile", "authors", "notice", "copying",
];
const KNOWN_TEXT_DOTFILES: &[&str] = &[
    "env", "gitignore", "dockerignore", "npmignore", "prettierrc", "eslintrc", "npmrc",
    "editorconfig", "bashrc", "zshrc", "profile",
];
const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif", "tiff", "tif", "bmp", "svg",
    "ico", "psd",
];
const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma"];
const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "webm", "avi", "mkv", "m4v", "wmv", "flv", "mpeg", "mpg",
];
const ARCHIVE_EXTENSIONS: &[&str] = &["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst"];
const FONT_EXTENSIONS: &[&str] = &["ttf", "otf", "woff", "woff2"];
const DOCUMENT_EXTENSIONS: &[&str] = &[
    "docx", "doc", "odt", "rtf", "epub", "pptx", "ppt", "odp", "numbers", "pages", "key",
    "keynote",
];
const SPREADSHEET_EXTENSIONS: &[&str] = &["xlsx", "xls", "ods"];

fn is_known_text_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if KNOWN_TEXT_FILENAMES.contains(&lower.as_str()) {
        return true;
    }
    if let Some(rest) = lower.strip_prefix('.') {
        let first = rest.split('.').next().unwrap_or("");
        if KNOWN_TEXT_DOTFILES.contains(&first) || TEXT_EXTENSIONS.contains(&rest) {
            return true;
        }
    }
    false
}

/// True when a prefix sample looks like plain text: empty, UTF-8/UTF-16 BOM, or valid UTF-8
/// without NUL bytes and with at most 2% unexpected control bytes.
pub(crate) fn looks_like_text(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return true;
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF])
        || bytes.starts_with(&[0xFF, 0xFE])
        || bytes.starts_with(&[0xFE, 0xFF])
    {
        return true;
    }
    let limit = bytes.len().min(8192);
    let sample = &bytes[..limit];
    let mut suspicious = 0usize;
    for &b in sample {
        if b == 0 {
            return false;
        }
        if b < 0x20 && !matches!(b, b'\t' | b'\n' | 0x0B | 0x0C | b'\r' | 0x1B) {
            suspicious += 1;
        }
    }
    if suspicious > limit / 50 {
        return false;
    }
    match std::str::from_utf8(sample) {
        Ok(_) => true,
        // A fixed-size prefix read can split a multi-byte UTF-8 character at the very end.
        Err(err) => err.error_len().is_none() && bytes.len() >= limit,
    }
}

fn sniff_text_file(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut buf = [0u8; 8192];
    let Ok(read) = file.read(&mut buf) else {
        return false;
    };
    looks_like_text(&buf[..read])
}

pub(crate) fn extension(path: &Path) -> String {
    if let Some(ext) = path.extension().and_then(|extension| extension.to_str()) {
        return ext.to_ascii_lowercase();
    }
    if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
        if let Some(dotfile) = name.strip_prefix('.') {
            if !dotfile.is_empty() && !dotfile.contains('.') {
                let lower = dotfile.to_ascii_lowercase();
                if TEXT_EXTENSIONS.contains(&lower.as_str()) {
                    return lower;
                }
            }
        }
    }
    String::new()
}

pub(crate) fn is_image_extension(extension: &str) -> bool {
    IMAGE_EXTENSIONS.contains(&extension)
}

/// Text and spreadsheet files: what the Text & spreadsheets batch takes.
pub(crate) fn is_data_extension(extension: &str) -> bool {
    TEXT_EXTENSIONS.contains(&extension) || SPREADSHEET_EXTENSIONS.contains(&extension)
}

pub(crate) fn is_media_extension(extension: &str) -> bool {
    AUDIO_EXTENSIONS.contains(&extension) || VIDEO_EXTENSIONS.contains(&extension)
}

pub fn canonical_file(path: &Path) -> Result<PathBuf, String> {
    let canonical = fs::canonicalize(path)
        .map_err(|_| "This file could not be found.".to_string())?;
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "This file could not be read.".to_string())?;
    if !metadata.is_file() {
        return Err("That path is not a file.".into());
    }
    Ok(canonical)
}

fn list_zip_entries(path: &Path) -> Vec<String> {
    let Ok(file) = fs::File::open(path) else {
        return Vec::new();
    };
    let Ok(archive) = zip::ZipArchive::new(file) else {
        return Vec::new();
    };
    archive
        .file_names()
        .filter_map(|name| name.ok())
        .filter(|name| !name.ends_with('/'))
        .take(200)
        .map(|name| name.into_owned())
        .collect()
}

pub fn inspect_file(path: &Path) -> Result<FileInfo, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "This file could not be read.".to_string())?;
    let name = canonical
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("File")
        .to_string();

    if extension == "pdf" {
        let pdf = inspect_pdf(&canonical)?;
        return Ok(FileInfo {
            path: pdf.path,
            name: pdf.name,
            size: pdf.size,
            kind: "pdf".into(),
            extension,
            pages: pdf.pages,
            entries: Vec::new(),
            detail: "PDF document".into(),
        });
    }

    let (kind, detail) = if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        ("image", format!("{} image", extension.to_uppercase()))
    } else if AUDIO_EXTENSIONS.contains(&extension.as_str()) {
        ("media", "Audio file".to_string())
    } else if VIDEO_EXTENSIONS.contains(&extension.as_str()) {
        ("media", "Video file".to_string())
    } else if extension == "csv" {
        ("table", "Comma-separated values".to_string())
    } else if extension == "tsv" {
        ("table", "Tab-separated values".to_string())
    } else if SPREADSHEET_EXTENSIONS.contains(&extension.as_str()) {
        ("table", format!("{} workbook", extension.to_uppercase()))
    } else if TEXT_EXTENSIONS.contains(&extension.as_str()) {
        ("text", format!("{} text", extension.to_uppercase()))
    } else if ARCHIVE_EXTENSIONS.contains(&extension.as_str()) {
        ("archive", "Archive".to_string())
    } else if FONT_EXTENSIONS.contains(&extension.as_str()) {
        ("font", format!("{} font", extension.to_uppercase()))
    } else if DOCUMENT_EXTENSIONS.contains(&extension.as_str()) {
        (
            "document",
            format!("{} document", extension.to_uppercase()),
        )
    } else if is_known_text_filename(&name) || sniff_text_file(&canonical) {
        let label = if extension.is_empty() {
            "Plain text".to_string()
        } else {
            format!("{} text", extension.to_uppercase())
        };
        ("text", label)
    } else {
        ("other", "Unsupported format".to_string())
    };

    // Refuse before any read or decode, with the same words every host uses.
    limits::check_open_file(kind, &extension, "native", metadata.len())?;

    let entries = if kind == "archive" && extension == "zip" {
        list_zip_entries(&canonical)
    } else {
        Vec::new()
    };

    Ok(FileInfo {
        path: canonical.to_string_lossy().to_string(),
        name,
        size: metadata.len(),
        kind: kind.into(),
        extension,
        pages: 0,
        entries,
        detail,
    })
}

pub(crate) fn decode_text_bytes(bytes: &[u8]) -> Result<String, String> {
    editfiles_core_text::decode_text_bytes(bytes)
}

pub fn read_text_file(path: &Path) -> Result<String, String> {
    use std::io::Read;
    let canonical = canonical_file(path)?;
    let file = fs::File::open(&canonical)
        .map_err(|_| "This file could not be read.".to_string())?;
    let metadata = file
        .metadata()
        .map_err(|_| "This file could not be read.".to_string())?;
    let cap = limits::edit_limit("text");
    if let Some(limit) = cap {
        if metadata.len() > limit {
            return Err(limits::read_only_message(metadata.len(), Some(limit)));
        }
    }
    let mut bytes = Vec::with_capacity(metadata.len().min(cap.unwrap_or(u64::MAX)) as usize);
    if let Some(limit) = cap {
        file.take(limit.saturating_add(1))
            .read_to_end(&mut bytes)
            .map_err(|_| "This file could not be read.".to_string())?;
        if (bytes.len() as u64) > limit {
            return Err(limits::read_only_message(bytes.len() as u64, Some(limit)));
        }
    } else {
        let mut reader = file;
        reader
            .read_to_end(&mut bytes)
            .map_err(|_| "This file could not be read.".to_string())?;
    }
    decode_text_bytes(&bytes)
}

pub fn refuse_same_path(source: &Path, destination: &Path) -> Result<(), String> {
    const REFUSAL: &str = "Choose a new file. The original is never overwritten.";
    let source_canonical = canonical_file(source)?;
    if lands_on(&source_canonical, destination) {
        return Err(REFUSAL.into());
    }
    if let Ok(set) = protected_originals().lock() {
        if set.iter().any(|original| lands_on(original, destination)) {
            return Err(REFUSAL.into());
        }
    }
    Ok(())
}

pub fn temp_sibling(destination: &Path) -> Result<PathBuf, String> {
    let ext = destination
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("tmp");
    temp_sibling_with_ext(destination, ext)
}

pub fn temp_sibling_with_ext(destination: &Path, extension: &str) -> Result<PathBuf, String> {
    let parent = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.is_dir() {
        return Err("The output folder does not exist.".into());
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = ATOMIC_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let clean_ext = extension.trim_start_matches('.');
    let suffix = if clean_ext.is_empty() { "tmp" } else { clean_ext };
    Ok(parent.join(format!(
        ".editfiles-tmp-{}-{stamp}-{seq}.{suffix}",
        std::process::id()
    )))
}

pub fn finish_atomic(temp: &Path, destination: &Path) -> Result<u64, String> {
    if let Err(_) = fs::rename(temp, destination) {
        let _ = fs::remove_file(temp);
        return Err("The output file could not be finalized.".into());
    }
    fs::metadata(destination)
        .map_err(|_| "The output size could not be read.".to_string())
        .map(|metadata| metadata.len())
}

pub fn write_atomic(destination: &Path, bytes: &[u8]) -> Result<u64, String> {
    use std::io::Write;

    let mut attempts = 0;
    loop {
        let temp = temp_sibling(destination)?;
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
        {
            Ok(mut file) => {
                if file.write_all(bytes).is_err() || file.flush().is_err() {
                    let _ = fs::remove_file(&temp);
                    return Err("The output file could not be written.".into());
                }
                drop(file);
                return finish_atomic(&temp, destination);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && attempts < 8 => {
                attempts += 1;
            }
            Err(_) => return Err("The output file could not be written.".into()),
        }
    }
}

pub fn copy_file(source: &Path, destination: &Path) -> Result<u64, String> {
    let source = canonical_file(source)?;
    refuse_same_path(&source, destination)?;
    let temp = temp_sibling(destination)?;
    if let Err(_) = fs::copy(&source, &temp) {
        let _ = fs::remove_file(&temp);
        return Err("The copy could not be written.".into());
    }
    finish_atomic(&temp, destination)
}

/// `path` if nothing is there yet, else "<stem> 2.<ext>", "<stem> 3.<ext>"… in the same folder.
pub fn available_path(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let stem = path.file_stem().map(|stem| stem.to_string_lossy().to_string()).unwrap_or_default();
    let ext = path.extension().map(|ext| format!(".{}", ext.to_string_lossy())).unwrap_or_default();
    let folder = path.parent().map(Path::to_path_buf).unwrap_or_default();
    (2..)
        .map(|n| folder.join(format!("{stem} {n}{ext}")))
        .find(|candidate| !candidate.exists())
        .expect("an unused name")
}

/// A name for a new file that leaves every existing file alone.
#[tauri::command]
pub fn available_file_path(path: String) -> String {
    available_path(Path::new(&path)).to_string_lossy().to_string()
}

#[cfg(test)]
mod tests {

    #[test]
    fn available_path_skips_existing_names() {
        let dir = std::env::temp_dir().join(format!("editfiles-available-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let first = dir.join("Book Sheet1.csv");
        assert_eq!(available_path(&first), first);
        fs::write(&first, "a").unwrap();
        assert_eq!(available_path(&first), dir.join("Book Sheet1 2.csv"));
        fs::write(dir.join("Book Sheet1 2.csv"), "a").unwrap();
        assert_eq!(available_path(&first), dir.join("Book Sheet1 3.csv"));
        let _ = fs::remove_dir_all(&dir);
    }
    use super::*;

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample-3-page.pdf")
    }

    #[test]
    fn detects_the_pdf_fixture() {
        let info = inspect_file(&fixture()).expect("fixture");
        assert_eq!(info.kind, "pdf");
        assert_eq!(info.pages, 3);
        assert_eq!(info.extension, "pdf");
    }

    #[test]
    fn rejects_missing_files() {
        assert!(inspect_file(Path::new("/definitely/missing/file.png")).is_err());
    }

    #[test]
    fn atomic_write_and_refuse_same_path() {
        let dir = std::env::temp_dir().join(format!("editfiles-files-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let target = dir.join("atomic.txt");
        let bytes = write_atomic(&target, b"local-first").expect("atomic write");
        assert_eq!(bytes, 11);
        assert_eq!(fs::read_to_string(&target).expect("read"), "local-first");
        assert!(refuse_same_path(&target, &target).is_err());
        let upper = target.with_file_name(
            target.file_name().unwrap().to_string_lossy().to_uppercase(),
        );
        if !upper.exists() {
            // Not-yet-existing destinations are compared by folder and case-folded name.
            assert!(refuse_same_path(&target, &upper).is_err());
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_writes_over_protected_originals_from_any_source() {
        let dir = std::env::temp_dir().join(format!("editfiles-protect-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let original = dir.join("photo.jpg");
        let working = dir.join("working-copy.jpg");
        fs::write(&original, b"original").expect("original");
        fs::write(&working, b"edited").expect("working");
        assert!(refuse_same_path(&working, &original).is_ok());
        protect_original(&original);
        assert!(refuse_same_path(&working, &original).is_err());
        assert!(copy_file(&working, &original).is_err());
        assert_eq!(fs::read(&original).expect("read"), b"original");
        assert!(refuse_same_path(&working, &dir.join("photo-edited.jpg")).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn decodes_utf16_and_windows1252_text() {
        // UTF-16LE with BOM ("Hi")
        let utf16 = [0xFF, 0xFE, b'H', 0x00, b'i', 0x00];
        assert_eq!(decode_text_bytes(&utf16).expect("utf16"), "Hi");

        // Windows-1252 ("café — 12€")
        let win1252 = b"caf\xe9 \x97 12\x80";
        let decoded = decode_text_bytes(win1252).expect("win1252");
        assert!(decoded.contains("café"), "got: {decoded}");
        assert!(decoded.contains('€'), "got: {decoded}");

        // Binary with NUL byte and no UTF-16 BOM must still be rejected
        assert!(decode_text_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00").is_err());
    }

    #[test]
    fn recognizes_dotfiles_as_text() {
        let dir = std::env::temp_dir().join(format!(
            "editfiles-dotfiles-test-{}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&dir);
        let env_file = dir.join(".env");
        let ignore_file = dir.join(".gitignore");
        fs::write(&env_file, "KEY=value\n").expect("write .env");
        fs::write(&ignore_file, "target/\n").expect("write .gitignore");

        let env_info = inspect_file(&env_file).expect("inspect .env");
        assert_eq!(env_info.kind, "text");
        assert_eq!(env_info.extension, "env");

        let ignore_info = inspect_file(&ignore_file).expect("inspect .gitignore");
        assert_eq!(ignore_info.kind, "text");
        assert_eq!(ignore_info.extension, "gitignore");

        let env_local = dir.join(".env.local");
        fs::write(&env_local, "PORT=3000\n").expect("write .env.local");
        assert_eq!(inspect_file(&env_local).expect("inspect .env.local").kind, "text");

        let license = dir.join("LICENSE");
        fs::write(&license, "GNU GENERAL PUBLIC LICENSE\n").expect("write LICENSE");
        let license_info = inspect_file(&license).expect("inspect LICENSE");
        assert_eq!(license_info.kind, "text");
        assert_eq!(license_info.detail, "Plain text");

        let custom = dir.join("settings.customconf");
        fs::write(&custom, "theme = dark\n").expect("write custom");
        assert_eq!(inspect_file(&custom).expect("inspect custom").kind, "text");

        let binary = dir.join("blob.bin");
        fs::write(&binary, b"\x00\x01\x02\x03binary\x00data").expect("write binary");
        assert_eq!(inspect_file(&binary).expect("inspect binary").kind, "other");

        let _ = fs::remove_dir_all(&dir);
    }
}
