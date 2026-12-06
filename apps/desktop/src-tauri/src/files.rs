use crate::documents::inspect_pdf;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static ATOMIC_TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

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
    "txt", "md", "markdown", "log", "json", "xml", "yaml", "yml", "html", "htm", "css", "js",
    "mjs", "ts", "tsx", "jsx", "py", "rs", "go", "java", "c", "h", "cpp", "hpp", "swift", "kt",
    "sql", "toml", "ini", "cfg", "conf", "sh", "zsh", "bash", "env", "gitignore", "csv", "tsv",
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
    if metadata.len() > 2 * 1024 * 1024 * 1024 {
        return Err("This file is larger than the 2 GB import limit.".into());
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
    } else {
        ("other", "Unsupported format".to_string())
    };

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
    if let Some((encoding, bom_len)) = encoding_rs::Encoding::for_bom(bytes) {
        let (decoded, _, _) = encoding.decode(&bytes[bom_len..]);
        return Ok(decoded.into_owned());
    }
    if bytes.iter().take(8192).any(|byte| *byte == 0) {
        return Err("This looks like a binary file, not text.".into());
    }
    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return Ok(utf8.to_string());
    }
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(bytes, true);
    let encoding = detector.guess(None, true);
    let (decoded, _, _) = encoding.decode(bytes);
    Ok(decoded.into_owned())
}

pub fn read_text_file(path: &Path) -> Result<String, String> {
    let canonical = canonical_file(path)?;
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "This file could not be read.".to_string())?;
    if metadata.len() > 8 * 1024 * 1024 {
        return Err("This text file is larger than the 8 MB preview limit.".into());
    }
    let bytes = fs::read(&canonical).map_err(|_| "This file could not be read.".to_string())?;
    decode_text_bytes(&bytes)
}

pub fn refuse_same_path(source: &Path, destination: &Path) -> Result<(), String> {
    let source_canonical = canonical_file(source)?;
    if let Ok(destination_canonical) = fs::canonicalize(destination) {
        if destination_canonical == source_canonical {
            return Err("Choose a new file. The original is never overwritten.".into());
        }
    } else if let (Some(src_name), Some(dst_name), Some(src_parent), Some(dst_parent)) = (
        source_canonical.file_name(),
        destination.file_name(),
        source_canonical.parent(),
        destination.parent(),
    ) {
        if src_name == dst_name {
            if let Ok(dst_parent_canonical) = fs::canonicalize(dst_parent) {
                if dst_parent_canonical == src_parent {
                    return Err("Choose a new file. The original is never overwritten.".into());
                }
            }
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

#[cfg(test)]
mod tests {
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

        let _ = fs::remove_dir_all(&dir);
    }
}
