use crate::files::canonical_file;
use flate2::read::GzDecoder;
use serde::Serialize;
use std::fs::{self, File};
use std::io::{BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};

const MAX_ENTRIES: usize = 1000;

#[derive(Debug, Clone, Serialize)]
pub struct ArchiveEntry {
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ArchiveData {
    pub format: String,
    pub entries: Vec<ArchiveEntry>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExtractResult {
    pub destination: String,
    pub files: usize,
    pub bytes: u64,
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn safe_relative(path: &Path) -> Option<PathBuf> {
    let mut safe = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(value) => safe.push(value),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if safe.as_os_str().is_empty() {
        None
    } else {
        Some(safe)
    }
}

fn safe_destination(root: &Path, relative: &Path) -> Option<PathBuf> {
    let relative = safe_relative(relative)?;
    let target = root.join(relative);
    if target.starts_with(root) {
        Some(target)
    } else {
        None
    }
}

fn list_zip(path: &Path) -> Result<Vec<ArchiveEntry>, String> {
    let file = File::open(path).map_err(|_| "The archive could not be opened.".to_string())?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| "The ZIP could not be read.".to_string())?;
    let mut entries = Vec::new();
    for index in 0..archive.len().min(MAX_ENTRIES) {
        let entry = archive
            .by_index(index)
            .map_err(|_| "A ZIP entry could not be read.".to_string())?;
        let name = entry
            .enclosed_name()
            .map(|path| path.to_string_lossy().to_string())
            .or_else(|| entry.name().ok().map(|name| name.to_string()))
            .unwrap_or_else(|| "Unnamed entry".into());
        entries.push(ArchiveEntry {
            name,
            size: entry.size(),
            is_dir: entry.is_dir(),
        });
    }
    Ok(entries)
}

fn list_tar(reader: impl Read) -> Result<Vec<ArchiveEntry>, String> {
    let mut archive = tar::Archive::new(reader);
    let mut entries = Vec::new();
    let iterator = archive
        .entries()
        .map_err(|_| "The TAR could not be read.".to_string())?;
    for entry in iterator.take(MAX_ENTRIES) {
        let entry = entry.map_err(|_| "A TAR entry could not be read.".to_string())?;
        let path = entry
            .path()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_else(|_| "Unnamed entry".into());
        let is_dir = entry.header().entry_type().is_dir();
        let size = entry.header().size().unwrap_or(0);
        entries.push(ArchiveEntry {
            name: path,
            size,
            is_dir,
        });
    }
    Ok(entries)
}

pub fn list_archive(path: &Path) -> Result<ArchiveData, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);

    let entries = match extension.as_str() {
        "zip" => list_zip(&canonical)?,
        "tar" => {
            let file = File::open(&canonical)
                .map_err(|_| "The archive could not be opened.".to_string())?;
            list_tar(BufReader::new(file))?
        }
        "tgz" => {
            let file = File::open(&canonical)
                .map_err(|_| "The archive could not be opened.".to_string())?;
            list_tar(GzDecoder::new(BufReader::new(file)))?
        }
        "gz" => {
            let size = fs::metadata(&canonical).map(|meta| meta.len()).unwrap_or(0);
            vec![ArchiveEntry {
                name: canonical
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .unwrap_or("Decompressed file")
                    .to_string(),
                size,
                is_dir: false,
            }]
        }
        "7z" => return Err("7Z listing needs the optional 7Z engine.".into()),
        "rar" => {
            return Err(
                "RAR needs the optional unrar engine because of its license.".into(),
            )
        }
        _ => return Err("This archive format is not supported yet.".into()),
    };

    Ok(ArchiveData {
        format: extension.to_uppercase(),
        truncated: entries.len() >= MAX_ENTRIES,
        entries,
    })
}

fn extract_zip(path: &Path, destination: &Path) -> Result<ExtractResult, String> {
    let file = File::open(path).map_err(|_| "The archive could not be opened.".to_string())?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| "The ZIP could not be read.".to_string())?;
    fs::create_dir_all(destination)
        .map_err(|_| "The output folder could not be created.".to_string())?;

    let mut files = 0;
    let mut bytes = 0;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| "A ZIP entry could not be read.".to_string())?;
        let relative = match entry.enclosed_name() {
            Some(path) => path,
            None => continue,
        };
        let target = match safe_destination(destination, &relative) {
            Some(path) => path,
            None => continue,
        };
        if entry.is_dir() {
            let _ = fs::create_dir_all(&target);
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| "An archive folder could not be created.".to_string())?;
        }
        let mut output = File::create(&target)
            .map_err(|_| "An archive file could not be written.".to_string())?;
        let copied = std::io::copy(&mut entry, &mut output)
            .map_err(|_| "An archive file could not be written.".to_string())?;
        files += 1;
        bytes += copied;
    }

    Ok(ExtractResult {
        destination: destination.to_string_lossy().to_string(),
        files,
        bytes,
    })
}

fn extract_tar(reader: impl Read, destination: &Path) -> Result<ExtractResult, String> {
    let mut archive = tar::Archive::new(reader);
    fs::create_dir_all(destination)
        .map_err(|_| "The output folder could not be created.".to_string())?;
    let mut files = 0;
    let mut bytes = 0;

    let entries = archive
        .entries()
        .map_err(|_| "The TAR could not be read.".to_string())?;
    for entry in entries {
        let mut entry = entry.map_err(|_| "A TAR entry could not be read.".to_string())?;
        let relative = entry
            .path()
            .map_err(|_| "A TAR entry path could not be read.".to_string())?
            .to_path_buf();
        let target = match safe_destination(destination, &relative) {
            Some(path) => path,
            None => continue,
        };
        if entry.header().entry_type().is_dir() {
            let _ = fs::create_dir_all(&target);
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| "An archive folder could not be created.".to_string())?;
        }
        let mut output = File::create(&target)
            .map_err(|_| "An archive file could not be written.".to_string())?;
        let copied = std::io::copy(&mut entry, &mut output)
            .map_err(|_| "An archive file could not be written.".to_string())?;
        files += 1;
        bytes += copied;
    }

    Ok(ExtractResult {
        destination: destination.to_string_lossy().to_string(),
        files,
        bytes,
    })
}

pub fn extract_archive(path: &Path, destination: &Path) -> Result<ExtractResult, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);

    match extension.as_str() {
        "zip" => extract_zip(&canonical, destination),
        "tar" => {
            let file = File::open(&canonical)
                .map_err(|_| "The archive could not be opened.".to_string())?;
            extract_tar(BufReader::new(file), destination)
        }
        "tgz" => {
            let file = File::open(&canonical)
                .map_err(|_| "The archive could not be opened.".to_string())?;
            extract_tar(GzDecoder::new(BufReader::new(file)), destination)
        }
        "gz" => {
            fs::create_dir_all(destination)
                .map_err(|_| "The output folder could not be created.".to_string())?;
            let file = File::open(&canonical)
                .map_err(|_| "The archive could not be opened.".to_string())?;
            let mut decoder = GzDecoder::new(BufReader::new(file));
            let name = canonical
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or("decompressed");
            let target = destination.join(name);
            let mut output = File::create(&target)
                .map_err(|_| "The decompressed file could not be written.".to_string())?;
            let bytes = std::io::copy(&mut decoder, &mut output)
                .map_err(|_| "The decompressed file could not be written.".to_string())?;
            Ok(ExtractResult {
                destination: destination.to_string_lossy().to_string(),
                files: 1,
                bytes,
            })
        }
        "7z" => Err("7Z extraction needs the optional 7Z engine.".into()),
        "rar" => Err("RAR extraction needs the optional unrar engine and its license.".into()),
        _ => Err("This archive format is not supported yet.".into()),
    }
}

fn add_zip_path(
    writer: &mut zip::ZipWriter<File>,
    source: &Path,
    name: &Path,
    options: zip::write::SimpleFileOptions,
) -> Result<(), String> {
    if source.is_dir() {
        writer
            .add_directory(name.to_string_lossy().replace('\\', "/"), options)
            .map_err(|_| "The ZIP folder could not be written.".to_string())?;
        let entries = fs::read_dir(source)
            .map_err(|_| "A folder could not be read for ZIP creation.".to_string())?;
        for entry in entries {
            let entry = entry.map_err(|_| "A folder entry could not be read.".to_string())?;
            let child_name = name.join(entry.file_name());
            add_zip_path(writer, &entry.path(), &child_name, options)?;
        }
    } else {
        let bytes = fs::read(source).map_err(|_| "A file could not be read for ZIP creation.".to_string())?;
        writer
            .start_file(name.to_string_lossy().replace('\\', "/"), options)
            .map_err(|_| "The ZIP entry could not be created.".to_string())?;
        writer
            .write_all(&bytes)
            .map_err(|_| "The ZIP entry could not be written.".to_string())?;
    }
    Ok(())
}

pub fn create_zip(sources: &[String], destination: &Path) -> Result<u64, String> {
    let file =
        File::create(destination).map_err(|_| "The ZIP could not be created.".to_string())?;
    let mut writer = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let destination_canonical = fs::canonicalize(destination).ok();

    for source in sources {
        let source_path = canonical_file(Path::new(source))?;
        if destination_canonical.as_ref() == Some(&source_path) {
            continue;
        }
        let name = source_path
            .file_name()
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("file"));
        add_zip_path(&mut writer, &source_path, &name, options)?;
    }

    let file = writer
        .finish()
        .map_err(|_| "The ZIP could not be finalized.".to_string())?;
    file.sync_all()
        .map_err(|_| "The ZIP could not be flushed.".to_string())?;
    fs::metadata(destination)
        .map_err(|_| "The ZIP size could not be read.".to_string())
        .map(|metadata| metadata.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample.zip")
    }

    fn temp_dir() -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "editfiles-archive-{}-{stamp}-{sequence}",
            std::process::id()
        ));
        let _ = fs::create_dir_all(&path);
        path
    }

    #[test]
    fn lists_and_extracts_zip() {
        let data = list_archive(&fixture()).expect("list");
        assert_eq!(data.format, "ZIP");
        assert!(data.entries.len() >= 3);
        let destination = temp_dir();
        let result = extract_archive(&fixture(), &destination).expect("extract");
        assert!(result.files >= 3);
        assert!(destination.join("sample.md").exists());
        let _ = fs::remove_dir_all(destination);
    }

    #[test]
    fn creates_zip() {
        let destination = temp_dir().join("created.zip");
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.md")
            .to_string_lossy()
            .to_string();
        let bytes = create_zip(&[source], &destination).expect("create");
        assert!(bytes > 0);
        let data = list_archive(&destination).expect("list created");
        assert!(data.entries.iter().any(|entry| entry.name.ends_with("sample.md")));
        let _ = fs::remove_file(destination);
    }
}
