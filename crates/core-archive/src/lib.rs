//! Byte/stream-oriented archive core shared by the native app and the web build.
//!
//! The core never sees filesystem paths. Native callers pass `File` readers and
//! writers; the browser passes `Cursor` values. Extraction goes through a sink
//! so neither platform has to buffer the whole archive output.

use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use serde::Serialize;
use std::io::{Read, Seek, SeekFrom, Write};
use tar::Archive as TarArchive;
use tar::Builder as TarBuilder;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[cfg(target_arch = "wasm32")]
mod wasm;

pub const MAX_ENTRIES: usize = 1000;
pub const MAX_EXTRACT_FILES: usize = 50_000;
pub const MAX_EXTRACT_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const MAX_CREATE_BYTES: u64 = 4 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveFormat {
    Zip,
    SevenZ,
    Tar,
    TarGz,
    Gz,
    Rar,
}

impl ArchiveFormat {
    pub fn label(self) -> &'static str {
        match self {
            Self::Zip => "ZIP",
            Self::SevenZ => "7Z",
            Self::Tar => "TAR",
            Self::TarGz => "TGZ",
            Self::Gz => "GZ",
            Self::Rar => "RAR",
        }
    }
}

pub fn detect_format(name: &str) -> Option<ArchiveFormat> {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        Some(ArchiveFormat::TarGz)
    } else if lower.ends_with(".zip") {
        Some(ArchiveFormat::Zip)
    } else if lower.ends_with(".7z") {
        Some(ArchiveFormat::SevenZ)
    } else if lower.ends_with(".tar") {
        Some(ArchiveFormat::Tar)
    } else if lower.ends_with(".gz") {
        Some(ArchiveFormat::Gz)
    } else if lower.ends_with(".rar") {
        Some(ArchiveFormat::Rar)
    } else {
        None
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ArchiveEntry {
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ArchiveData {
    pub format: String,
    pub entries: Vec<ArchiveEntry>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct ExtractLimits {
    pub max_files: usize,
    pub max_bytes: u64,
}

impl Default for ExtractLimits {
    fn default() -> Self {
        Self {
            max_files: MAX_EXTRACT_FILES,
            max_bytes: MAX_EXTRACT_BYTES,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ExtractSummary {
    pub files: usize,
    pub bytes: u64,
    pub skipped: usize,
}

pub trait ExtractSink {
    fn directory(&mut self, name: &str) -> Result<(), String>;
    fn file(&mut self, name: &str, reader: &mut dyn Read, limit: u64) -> Result<u64, String>;
}

/// Validate an archive entry name. Returns a normalized relative path.
pub fn safe_entry_name(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.starts_with('/') || raw.contains('\0') || raw.contains('\\') {
        return None;
    }
    let mut parts = Vec::new();
    for part in raw.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return None;
        }
        if part.contains(':') {
            return None;
        }
        parts.push(part);
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn gz_stem(name: &str) -> String {
    let base = name.rsplit('/').next().unwrap_or(name);
    let lower = base.to_ascii_lowercase();
    if lower.ends_with(".tar.gz") {
        base[..base.len() - 7].to_string()
    } else if lower.ends_with(".tgz") {
        base[..base.len() - 4].to_string()
    } else if lower.ends_with(".gz") {
        base[..base.len() - 3].to_string()
    } else {
        format!("{base}.out")
    }
}

fn zip_name<R: Read + Seek>(entry: &mut zip::read::ZipFile<'_, R>) -> Option<String> {
    entry
        .enclosed_name()
        .map(|path| path.to_string_lossy().to_string())
        .or_else(|| entry.name().ok().map(|name| name.to_string()))
}

fn list_zip<R: Read + Seek>(reader: R) -> Result<Vec<ArchiveEntry>, String> {
    let mut archive =
        ZipArchive::new(reader).map_err(|_| "The ZIP could not be read.".to_string())?;
    let mut entries = Vec::new();
    for index in 0..archive.len().min(MAX_ENTRIES) {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| "A ZIP entry could not be read.".to_string())?;
        entries.push(ArchiveEntry {
            name: zip_name(&mut entry).unwrap_or_else(|| "Unnamed entry".into()),
            size: entry.size(),
            is_dir: entry.is_dir(),
        });
    }
    Ok(entries)
}

fn list_tar(reader: impl Read) -> Result<Vec<ArchiveEntry>, String> {
    let mut archive = TarArchive::new(reader);
    let entries = archive
        .entries()
        .map_err(|_| "The TAR could not be read.".to_string())?;
    let mut output = Vec::new();
    for entry in entries.take(MAX_ENTRIES) {
        let entry = entry.map_err(|_| "A TAR entry could not be read.".to_string())?;
        output.push(ArchiveEntry {
            name: entry
                .path()
                .map(|path| path.to_string_lossy().to_string())
                .unwrap_or_else(|_| "Unnamed entry".into()),
            size: entry.header().size().unwrap_or(0),
            is_dir: entry.header().entry_type().is_dir(),
        });
    }
    Ok(output)
}

fn list_7z(reader: impl Read + Seek) -> Result<Vec<ArchiveEntry>, String> {
    let archive = sevenz_rust2::ArchiveReader::new(reader, sevenz_rust2::Password::empty())
        .map_err(|error| {
            if error.to_string().to_lowercase().contains("password") {
                "This 7Z is password-protected. Unlock it first.".to_string()
            } else {
                "The 7Z could not be read.".to_string()
            }
        })?;
    Ok(archive
        .archive()
        .files
        .iter()
        .take(MAX_ENTRIES)
        .map(|entry| ArchiveEntry {
            name: entry.name().to_string(),
            size: entry.size(),
            is_dir: entry.is_directory(),
        })
        .collect())
}

pub fn list_archive<R: Read + Seek>(mut reader: R, name: &str) -> Result<ArchiveData, String> {
    let format = detect_format(name)
        .ok_or_else(|| "This archive format is not supported yet.".to_string())?;
    let gz_size = if format == ArchiveFormat::Gz {
        let size = reader.seek(SeekFrom::End(0)).unwrap_or(0);
        let _ = reader.seek(SeekFrom::Start(0));
        size
    } else {
        0
    };
    let entries = match format {
        ArchiveFormat::Zip => list_zip(reader)?,
        ArchiveFormat::SevenZ => list_7z(reader)?,
        ArchiveFormat::Tar => list_tar(reader)?,
        ArchiveFormat::TarGz => list_tar(GzDecoder::new(reader))?,
        ArchiveFormat::Gz => vec![ArchiveEntry {
            name: gz_stem(name),
            size: gz_size,
            is_dir: false,
        }],
        ArchiveFormat::Rar => {
            return Err("RAR listing is handled by libarchive.".into());
        }
    };
    let truncated = entries.len() >= MAX_ENTRIES;
    let label = if format == ArchiveFormat::TarGz && name.to_ascii_lowercase().ends_with(".tar.gz")
    {
        "TAR.GZ"
    } else {
        format.label()
    };
    Ok(ArchiveData {
        format: label.to_string(),
        entries,
        truncated,
    })
}

fn extract_file<S: ExtractSink>(
    sink: &mut S,
    name: &str,
    entry: &mut dyn Read,
    size: u64,
    files: &mut usize,
    bytes: &mut u64,
    limits: ExtractLimits,
) -> Result<(), String> {
    if *files >= limits.max_files {
        return Err("This archive exceeds the extraction file limit.".into());
    }
    let remaining = limits.max_bytes.saturating_sub(*bytes);
    if remaining == 0 {
        return Err("This archive exceeds the extraction size limit.".into());
    }
    let copied = sink.file(name, entry, remaining)?;
    if size > 0 && copied > size {
        return Err("An archive entry is larger than it declared.".into());
    }
    *files += 1;
    *bytes += copied;
    Ok(())
}

pub fn extract_archive<R: Read + Seek, S: ExtractSink>(
    reader: R,
    name: &str,
    limits: ExtractLimits,
    sink: &mut S,
) -> Result<ExtractSummary, String> {
    let format = detect_format(name)
        .ok_or_else(|| "This archive format is not supported yet.".to_string())?;
    let mut files = 0usize;
    let mut bytes = 0u64;
    let mut skipped = 0usize;

    match format {
        ArchiveFormat::Zip => {
            let mut archive =
                ZipArchive::new(reader).map_err(|_| "The ZIP could not be read.".to_string())?;
            for index in 0..archive.len() {
                let mut entry = archive
                    .by_index(index)
                    .map_err(|_| "A ZIP entry could not be read.".to_string())?;
                let Some(safe) = zip_name(&mut entry).and_then(|name| safe_entry_name(&name))
                else {
                    skipped += 1;
                    continue;
                };
                if entry.is_dir() {
                    sink.directory(&safe).map_err(|error| error)?;
                    continue;
                }
                if entry.is_symlink() {
                    skipped += 1;
                    continue;
                }
                let size = entry.size();
                extract_file(
                    sink, &safe, &mut entry, size, &mut files, &mut bytes, limits,
                )?;
            }
        }
        ArchiveFormat::SevenZ => {
            let mut archive =
                sevenz_rust2::ArchiveReader::new(reader, sevenz_rust2::Password::empty())
                    .map_err(|_| "The 7Z could not be read.".to_string())?;
            let mut limit_error = None;
            archive
                .for_each_entries(|entry, input| {
                    let Some(safe) = safe_entry_name(entry.name()) else {
                        skipped += 1;
                        return Ok(true);
                    };
                    if entry.is_directory() {
                        if let Err(error) = sink.directory(&safe) {
                            limit_error = Some(error);
                            return Ok(false);
                        }
                        return Ok(true);
                    }
                    match extract_file(
                        sink,
                        &safe,
                        input,
                        entry.size(),
                        &mut files,
                        &mut bytes,
                        limits,
                    ) {
                        Ok(()) => Ok(true),
                        Err(error) => {
                            limit_error = Some(error);
                            Ok(false)
                        }
                    }
                })
                .map_err(|_| "The 7Z could not be extracted.".to_string())?;
            if let Some(error) = limit_error {
                return Err(error);
            }
        }
        ArchiveFormat::Tar => {
            extract_tar(reader, limits, sink, &mut files, &mut bytes, &mut skipped)?;
        }
        ArchiveFormat::TarGz => {
            extract_tar(
                GzDecoder::new(reader),
                limits,
                sink,
                &mut files,
                &mut bytes,
                &mut skipped,
            )?;
        }
        ArchiveFormat::Gz => {
            let entry_name = gz_stem(name);
            let mut decoder = GzDecoder::new(reader);
            extract_file(
                sink,
                &entry_name,
                &mut decoder,
                0,
                &mut files,
                &mut bytes,
                limits,
            )?;
        }
        ArchiveFormat::Rar => return Err("RAR extraction is handled by libarchive.".into()),
    }

    Ok(ExtractSummary {
        files,
        bytes,
        skipped,
    })
}

fn extract_tar<R: Read, S: ExtractSink>(
    reader: R,
    limits: ExtractLimits,
    sink: &mut S,
    files: &mut usize,
    bytes: &mut u64,
    skipped: &mut usize,
) -> Result<(), String> {
    let mut archive = TarArchive::new(reader);
    let entries = archive
        .entries()
        .map_err(|_| "The TAR could not be read.".to_string())?;
    for entry in entries {
        let mut entry = entry.map_err(|_| "A TAR entry could not be read.".to_string())?;
        let entry_type = entry.header().entry_type();
        if !entry_type.is_dir() && !entry_type.is_file() {
            *skipped += 1;
            continue;
        }
        let Some(safe) = entry
            .path()
            .ok()
            .and_then(|path| safe_entry_name(&path.to_string_lossy()))
        else {
            *skipped += 1;
            continue;
        };
        if entry_type.is_dir() {
            sink.directory(&safe)?;
            continue;
        }
        if *files >= limits.max_files {
            return Err("This archive exceeds the extraction file limit.".into());
        }
        let remaining = limits.max_bytes.saturating_sub(*bytes);
        if remaining == 0 {
            return Err("This archive exceeds the extraction size limit.".into());
        }
        let copied = sink.file(&safe, &mut entry, remaining)?;
        *files += 1;
        *bytes += copied;
    }
    Ok(())
}

pub struct ArchiveInput {
    pub name: String,
    pub bytes: Vec<u8>,
    pub is_dir: bool,
}

pub fn create_archive_bytes(
    format: ArchiveFormat,
    sources: &[ArchiveInput],
) -> Result<Vec<u8>, String> {
    let mut total = 0u64;
    for source in sources {
        if safe_entry_name(&source.name).as_deref() != Some(source.name.as_str()) {
            return Err("An archive entry has an unsafe name.".into());
        }
        total = total.saturating_add(source.bytes.len() as u64);
        if total > MAX_CREATE_BYTES {
            return Err("This archive is larger than the 4 GB limit.".into());
        }
    }

    match format {
        ArchiveFormat::Zip => {
            let mut writer = ZipWriter::new(std::io::Cursor::new(Vec::new()));
            let options =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for dir in sources.iter().filter(|source| source.is_dir) {
                writer
                    .add_directory(dir.name.clone(), options)
                    .map_err(|_| "The ZIP folder could not be written.".to_string())?;
            }
            for file in sources.iter().filter(|source| !source.is_dir) {
                writer
                    .start_file(file.name.clone(), options)
                    .map_err(|_| "The ZIP file could not be written.".to_string())?;
                writer
                    .write_all(&file.bytes)
                    .map_err(|_| "The ZIP file could not be written.".to_string())?;
            }
            writer
                .finish()
                .map(|cursor| cursor.into_inner())
                .map_err(|_| "The ZIP could not be finalized.".to_string())
        }
        ArchiveFormat::Tar => {
            let mut builder = TarBuilder::new(Vec::new());
            append_tar_sources(&mut builder, sources)?;
            builder
                .into_inner()
                .map_err(|_| "The TAR could not be finalized.".to_string())
        }
        ArchiveFormat::TarGz => {
            let encoder = GzEncoder::new(Vec::new(), Compression::default());
            let mut builder = TarBuilder::new(encoder);
            append_tar_sources(&mut builder, sources)?;
            let encoder = builder
                .into_inner()
                .map_err(|_| "The TAR could not be finalized.".to_string())?;
            encoder
                .finish()
                .map_err(|_| "The TAR.GZ could not be finalized.".to_string())
        }
        ArchiveFormat::Gz => {
            let file = sources
                .iter()
                .find(|source| !source.is_dir)
                .ok_or_else(|| "Choose a file to compress.".to_string())?;
            if sources.len() != 1 {
                return Err("GZ compresses one file. Use TAR.GZ for several files.".into());
            }
            let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
            encoder
                .write_all(&file.bytes)
                .map_err(|_| "The GZ could not be written.".to_string())?;
            encoder
                .finish()
                .map_err(|_| "The GZ could not be finalized.".to_string())
        }
        ArchiveFormat::SevenZ => {
            let writer = sevenz_rust2::ArchiveWriter::new(std::io::Cursor::new(Vec::new()))
                .map_err(|_| "The 7Z could not be created.".to_string())?;
            let mut writer = writer;
            for dir in sources.iter().filter(|source| source.is_dir) {
                writer
                    .push_archive_entry::<std::io::Cursor<&[u8]>>(
                        sevenz_rust2::ArchiveEntry::new_directory(&dir.name),
                        None,
                    )
                    .map_err(|_| "The 7Z folder could not be written.".to_string())?;
            }
            for file in sources.iter().filter(|source| !source.is_dir) {
                writer
                    .push_archive_entry(
                        sevenz_rust2::ArchiveEntry::new_file(&file.name),
                        Some(std::io::Cursor::new(file.bytes.as_slice())),
                    )
                    .map_err(|_| "The 7Z file could not be written.".to_string())?;
            }
            writer
                .finish()
                .map(|cursor| cursor.into_inner())
                .map_err(|_| "The 7Z could not be finalized.".to_string())
        }
        ArchiveFormat::Rar => Err("RAR creation is not supported.".into()),
    }
}

fn append_tar_sources<W: Write>(
    builder: &mut TarBuilder<W>,
    sources: &[ArchiveInput],
) -> Result<(), String> {
    for dir in sources.iter().filter(|source| source.is_dir) {
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Directory);
        header.set_size(0);
        header.set_mode(0o755);
        header.set_cksum();
        builder
            .append_data(
                &mut header,
                format!("{}/", dir.name.trim_end_matches('/')),
                std::io::empty(),
            )
            .map_err(|_| "The TAR folder could not be written.".to_string())?;
    }
    for file in sources.iter().filter(|source| !source.is_dir) {
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Regular);
        header.set_size(file.bytes.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, &file.name, file.bytes.as_slice())
            .map_err(|_| "The TAR file could not be written.".to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[derive(Default)]
    struct CollectSink {
        dirs: Vec<String>,
        files: Vec<(String, Vec<u8>)>,
    }

    impl ExtractSink for CollectSink {
        fn directory(&mut self, name: &str) -> Result<(), String> {
            self.dirs.push(name.to_string());
            Ok(())
        }

        fn file(&mut self, name: &str, reader: &mut dyn Read, limit: u64) -> Result<u64, String> {
            let mut bytes = Vec::new();
            let mut limited = reader.take(limit.saturating_add(1));
            limited
                .read_to_end(&mut bytes)
                .map_err(|_| "read failed".to_string())?;
            if bytes.len() as u64 > limit {
                return Err("limit exceeded".into());
            }
            let copied = bytes.len() as u64;
            self.files.push((name.to_string(), bytes));
            Ok(copied)
        }
    }

    fn sink() -> CollectSink {
        CollectSink::default()
    }

    #[test]
    fn detects_formats_by_full_name() {
        assert_eq!(detect_format("a.zip"), Some(ArchiveFormat::Zip));
        assert_eq!(detect_format("a.7z"), Some(ArchiveFormat::SevenZ));
        assert_eq!(detect_format("a.tar"), Some(ArchiveFormat::Tar));
        assert_eq!(detect_format("a.tar.gz"), Some(ArchiveFormat::TarGz));
        assert_eq!(detect_format("a.tgz"), Some(ArchiveFormat::TarGz));
        assert_eq!(detect_format("a.gz"), Some(ArchiveFormat::Gz));
        assert_eq!(detect_format("a.rar"), Some(ArchiveFormat::Rar));
        assert_eq!(detect_format("a.txt"), None);
    }

    #[test]
    fn rejects_unsafe_names() {
        assert_eq!(
            safe_entry_name("safe/file.txt").as_deref(),
            Some("safe/file.txt")
        );
        assert_eq!(safe_entry_name("../escape"), None);
        assert_eq!(safe_entry_name("/absolute"), None);
        assert_eq!(safe_entry_name("a\\b"), None);
        assert_eq!(safe_entry_name("C:/drive"), None);
        assert_eq!(safe_entry_name(""), None);
    }

    #[test]
    fn lists_and_extracts_zip_fixture() {
        let bytes = include_bytes!("../../../fixtures/sample.zip");
        let data = list_archive(Cursor::new(bytes), "sample.zip").expect("list zip");
        assert_eq!(data.format, "ZIP");
        assert!(data.entries.len() >= 3);

        let mut sink = sink();
        let summary = extract_archive(
            Cursor::new(bytes),
            "sample.zip",
            ExtractLimits::default(),
            &mut sink,
        )
        .expect("extract zip");
        assert!(summary.files >= 3);
        assert!(sink.files.iter().any(|(name, _)| name == "sample.md"));
    }

    #[test]
    fn lists_and_extracts_7z_fixture() {
        let bytes = include_bytes!("../../../fixtures/sample.7z");
        let data = list_archive(Cursor::new(bytes), "sample.7z").expect("list 7z");
        assert_eq!(data.format, "7Z");
        assert!(!data.entries.is_empty());

        let mut sink = sink();
        let summary = extract_archive(
            Cursor::new(bytes),
            "sample.7z",
            ExtractLimits::default(),
            &mut sink,
        )
        .expect("extract 7z");
        assert!(summary.files > 0);
    }

    #[test]
    fn creates_and_reads_zip_tar_tgz_gz() {
        let sources = vec![
            ArchiveInput {
                name: "folder".into(),
                bytes: Vec::new(),
                is_dir: true,
            },
            ArchiveInput {
                name: "folder/hello.txt".into(),
                bytes: b"hello".to_vec(),
                is_dir: false,
            },
        ];
        for format in [ArchiveFormat::Zip, ArchiveFormat::Tar, ArchiveFormat::TarGz] {
            let bytes = create_archive_bytes(format, &sources).expect("create");
            let name = match format {
                ArchiveFormat::Zip => "new.zip",
                ArchiveFormat::Tar => "new.tar",
                ArchiveFormat::TarGz => "new.tar.gz",
                _ => unreachable!(),
            };
            let data = list_archive(Cursor::new(&bytes), name).expect("list");
            assert!(
                data.entries
                    .iter()
                    .any(|entry| entry.name.contains("hello.txt"))
            );
            let mut sink = sink();
            extract_archive(
                Cursor::new(&bytes),
                name,
                ExtractLimits::default(),
                &mut sink,
            )
            .expect("extract");
            assert!(
                sink.files
                    .iter()
                    .any(|(entry, data)| entry.ends_with("hello.txt") && data == b"hello")
            );
        }

        let gz = create_archive_bytes(
            ArchiveFormat::Gz,
            &[ArchiveInput {
                name: "hello.txt".into(),
                bytes: b"hello".to_vec(),
                is_dir: false,
            }],
        )
        .expect("create gz");
        let mut sink = sink();
        extract_archive(
            Cursor::new(&gz),
            "hello.txt.gz",
            ExtractLimits::default(),
            &mut sink,
        )
        .expect("extract gz");
        assert_eq!(sink.files[0].1, b"hello");
    }

    #[test]
    fn creates_and_reads_7z() {
        let sources = vec![ArchiveInput {
            name: "hello.txt".into(),
            bytes: b"hello 7z".to_vec(),
            is_dir: false,
        }];
        let bytes = create_archive_bytes(ArchiveFormat::SevenZ, &sources).expect("create 7z");
        let data = list_archive(Cursor::new(&bytes), "new.7z").expect("list 7z");
        assert_eq!(data.entries.len(), 1);
        let mut sink = sink();
        extract_archive(
            Cursor::new(&bytes),
            "new.7z",
            ExtractLimits::default(),
            &mut sink,
        )
        .expect("extract 7z");
        assert_eq!(sink.files[0].1, b"hello 7z");
    }

    #[test]
    fn enforces_extraction_limits() {
        let bytes = include_bytes!("../../../fixtures/sample.zip");
        let mut sink = sink();
        let limits = ExtractLimits {
            max_files: 1,
            max_bytes: 1024,
        };
        let result = extract_archive(Cursor::new(bytes), "sample.zip", limits, &mut sink);
        assert!(result.is_err());
    }

    #[test]
    fn rar_is_left_to_libarchive() {
        assert!(list_archive(Cursor::new(Vec::<u8>::new()), "a.rar").is_err());
        assert!(create_archive_bytes(ArchiveFormat::Rar, &[]).is_err());
    }
}
