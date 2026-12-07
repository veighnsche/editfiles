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

/// How many entries `list_archive` returns when the caller does not page. The full count
/// travels in `ArchiveData::total`; `list_archive_page` has no 1,000-entry cap.
pub const DEFAULT_LIST_PAGE: usize = 1000;
pub const MAX_EXTRACT_FILES: usize = 50_000;
pub const MAX_EXTRACT_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const MAX_CREATE_BYTES: u64 = 4 * 1024 * 1024 * 1024;

/// A compression ratio above this is "extreme" for the zip-bomb guard.
pub const BOMB_RATIO: u64 = 100;
/// The ratio guard only fires above this expanded total. Real archives of very compressible
/// files are common: a 2 GB log can zip to a few MB at a 500:1 ratio and must still extract.
/// The extract cap and the free-space check are the protections that matter for those; this
/// threshold sits above them so it only catches absurd expansions when the cap is raised.
pub const BOMB_TOTAL_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// Headroom added to the free-space requirement for filesystem metadata and slack.
pub const EXTRACT_SPACE_MARGIN: u64 = 32 * 1024 * 1024;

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
    /// The requested page, or the first page when the caller used `list_archive`.
    pub entries: Vec<ArchiveEntry>,
    /// True when `entries` is only a page of a longer listing.
    pub truncated: bool,
    /// Every entry in the archive, folders included, whether or not the page shows them.
    pub total: usize,
    /// Directory entries in the whole archive.
    pub folders: usize,
    /// File entries in the whole archive.
    pub files: usize,
    /// Sum of the files' declared uncompressed sizes, for the extraction guard.
    pub expanded_bytes: u64,
}

/// Why an extraction is refused before any file is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtractionSizeProblem {
    /// The expanded size is over the extraction cap.
    ExceedsLimit,
    /// The archive expands far beyond its own size, for an absurd total.
    LooksLikeBomb,
    /// The destination volume does not have room for the expanded files.
    NotEnoughSpace { needed: u64, available: u64 },
}

/// The zip-bomb and free-space guard, kept pure so it can be tested without huge fixtures.
///
/// A normal archive of very compressible files (a 2 GB log, say) is allowed: only an
/// extreme ratio *and* an expanded total over `BOMB_TOTAL_BYTES` is treated as a bomb. The
/// caller still has to check the extract cap and the available space, and pass them here.
pub fn check_extraction_size(
    compressed_bytes: u64,
    expanded_bytes: u64,
    max_bytes: u64,
    available_bytes: Option<u64>,
) -> Result<(), ExtractionSizeProblem> {
    if expanded_bytes > max_bytes {
        return Err(ExtractionSizeProblem::ExceedsLimit);
    }
    let needed = expanded_bytes
        .saturating_add(compressed_bytes)
        .saturating_add(EXTRACT_SPACE_MARGIN);
    if let Some(available) = available_bytes {
        if needed > available {
            return Err(ExtractionSizeProblem::NotEnoughSpace { needed, available });
        }
    }
    if compressed_bytes > 0
        && expanded_bytes > BOMB_TOTAL_BYTES
        && expanded_bytes / compressed_bytes > BOMB_RATIO
    {
        return Err(ExtractionSizeProblem::LooksLikeBomb);
    }
    Ok(())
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

/// Gzip stores the uncompressed size modulo 2^32 in its last four bytes. It is a good
/// pre-extraction estimate (and the native cap is 4 GiB, so the modulo rarely hides anything).
fn gz_announced_size<R: Read + Seek>(reader: &mut R) -> Option<u64> {
    let length = reader.seek(SeekFrom::End(0)).ok()?;
    if length < 4 {
        return None;
    }
    reader.seek(SeekFrom::End(-4)).ok()?;
    let mut buffer = [0_u8; 4];
    reader.read_exact(&mut buffer).ok()?;
    let size = u32::from_le_bytes(buffer) as u64;
    let _ = reader.seek(SeekFrom::Start(0));
    Some(size)
}

fn page_bounds(total: usize, offset: usize, count: usize) -> (usize, usize) {
    let start = offset.min(total);
    let end = start.saturating_add(count).min(total);
    (start, end)
}

/// Counts for the whole archive, plus only the entries in `[offset, offset + count)`.
struct PageCollector {
    entries: Vec<ArchiveEntry>,
    offset: usize,
    count: usize,
    total: usize,
    folders: usize,
    expanded_bytes: u64,
}

impl PageCollector {
    fn new(offset: usize, count: usize) -> Self {
        Self {
            entries: Vec::new(),
            offset,
            count,
            total: 0,
            folders: 0,
            expanded_bytes: 0,
        }
    }

    fn push(&mut self, entry: ArchiveEntry) {
        let index = self.total;
        self.total += 1;
        if entry.is_dir {
            self.folders += 1;
        } else {
            self.expanded_bytes = self.expanded_bytes.saturating_add(entry.size);
        }
        if index >= self.offset && self.entries.len() < self.count {
            self.entries.push(entry);
        }
    }

    fn finish(self, format: String) -> ArchiveData {
        let total = self.total;
        let entries = self.entries;
        ArchiveData {
            format,
            truncated: total > entries.len(),
            entries,
            total,
            folders: self.folders,
            files: total.saturating_sub(self.folders),
            expanded_bytes: self.expanded_bytes,
        }
    }
}

fn list_zip_page<R: Read + Seek>(
    reader: R,
    offset: usize,
    count: usize,
    progress: &mut dyn FnMut(usize) -> Result<(), String>,
) -> Result<PageCollector, String> {
    let mut archive =
        ZipArchive::new(reader).map_err(|_| "The ZIP could not be read.".to_string())?;
    let total = archive.len();
    let (start, end) = page_bounds(total, offset, count);
    let mut collector = PageCollector::new(offset, count);
    for index in 0..total {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| "A ZIP entry could not be read.".to_string())?;
        let is_dir = entry.is_dir();
        let size = entry.size();
        let name = if index >= start && index < end {
            zip_name(&mut entry).unwrap_or_else(|| "Unnamed entry".into())
        } else {
            String::new()
        };
        if index >= start && index < end {
            collector.push(ArchiveEntry { name, size, is_dir });
        } else {
            // Count without building a page entry.
            collector.total += 1;
            if is_dir {
                collector.folders += 1;
            } else {
                collector.expanded_bytes = collector.expanded_bytes.saturating_add(size);
            }
        }
        if index % 1000 == 0 {
            progress(index)?;
        }
    }
    progress(total)?;
    Ok(collector)
}

fn list_tar_entries<R: Read>(
    entries: tar::Entries<'_, R>,
    offset: usize,
    count: usize,
    progress: &mut dyn FnMut(usize) -> Result<(), String>,
) -> Result<PageCollector, String> {
    let mut collector = PageCollector::new(offset, count);
    for entry in entries {
        let entry = entry.map_err(|_| "A TAR entry could not be read.".to_string())?;
        collector.push(ArchiveEntry {
            name: entry
                .path()
                .map(|path| path.to_string_lossy().to_string())
                .unwrap_or_else(|_| "Unnamed entry".into()),
            size: entry.header().size().unwrap_or(0),
            is_dir: entry.header().entry_type().is_dir(),
        });
        if collector.total % 1024 == 0 {
            progress(collector.total)?;
        }
    }
    progress(collector.total)?;
    Ok(collector)
}

fn list_tar_page(
    reader: impl Read,
    offset: usize,
    count: usize,
    progress: &mut dyn FnMut(usize) -> Result<(), String>,
) -> Result<PageCollector, String> {
    let mut archive = TarArchive::new(reader);
    let entries = archive
        .entries()
        .map_err(|_| "The TAR could not be read.".to_string())?;
    list_tar_entries(entries, offset, count, progress)
}

fn list_tar_seek_page<R: Read + Seek>(
    reader: R,
    offset: usize,
    count: usize,
    progress: &mut dyn FnMut(usize) -> Result<(), String>,
) -> Result<PageCollector, String> {
    let mut archive = TarArchive::new(reader);
    // A plain TAR can skip file bodies, so counting a multi-GB archive stays quick.
    let entries = archive
        .entries_with_seek()
        .map_err(|_| "The TAR could not be read.".to_string())?;
    list_tar_entries(entries, offset, count, progress)
}

fn list_7z_page(
    reader: impl Read + Seek,
    offset: usize,
    count: usize,
) -> Result<PageCollector, String> {
    let archive = sevenz_rust2::ArchiveReader::new(reader, sevenz_rust2::Password::empty())
        .map_err(|error| {
            if error.to_string().to_lowercase().contains("password") {
                "This 7Z is password-protected. Unlock it first.".to_string()
            } else {
                "The 7Z could not be read.".to_string()
            }
        })?;
    let files = &archive.archive().files;
    let (start, end) = page_bounds(files.len(), offset, count);
    let mut collector = PageCollector::new(offset, count);
    for entry in files {
        let listed = ArchiveEntry {
            name: entry.name().to_string(),
            size: entry.size(),
            is_dir: entry.is_directory(),
        };
        // `push` keeps the page window; for entries outside it we only need the counts.
        if collector.total >= start && collector.total < end {
            collector.push(listed);
        } else {
            collector.total += 1;
            if listed.is_dir {
                collector.folders += 1;
            } else {
                collector.expanded_bytes = collector.expanded_bytes.saturating_add(listed.size);
            }
        }
    }
    Ok(collector)
}

/// List one page of an archive and count the whole archive.
///
/// ZIP and 7z read only the central directory, so any offset is cheap. TAR and TAR.GZ have to
/// be scanned; `progress` receives the number of entries read so a caller can show a job.
/// Returning `Err` from `progress` stops the scan (Cancel during a long TAR/GZ listing).
pub fn list_archive_page_with_progress<R: Read + Seek>(
    mut reader: R,
    name: &str,
    offset: usize,
    count: usize,
    progress: &mut dyn FnMut(usize) -> Result<(), String>,
) -> Result<ArchiveData, String> {
    let format = detect_format(name)
        .ok_or_else(|| "This archive format is not supported yet.".to_string())?;
    let label = if format == ArchiveFormat::TarGz && name.to_ascii_lowercase().ends_with(".tar.gz")
    {
        "TAR.GZ".to_string()
    } else {
        format.label().to_string()
    };
    let collector = match format {
        ArchiveFormat::Zip => list_zip_page(reader, offset, count, progress)?,
        ArchiveFormat::SevenZ => list_7z_page(reader, offset, count)?,
        ArchiveFormat::Tar => list_tar_seek_page(reader, offset, count, progress)?,
        ArchiveFormat::TarGz => list_tar_page(GzDecoder::new(reader), offset, count, progress)?,
        ArchiveFormat::Gz => {
            let compressed = reader.seek(SeekFrom::End(0)).unwrap_or(0);
            let _ = reader.seek(SeekFrom::Start(0));
            let size = gz_announced_size(&mut reader)
                .filter(|size| *size > 0)
                .unwrap_or(compressed);
            let mut collector = PageCollector::new(offset, count);
            if offset == 0 && count > 0 {
                collector.push(ArchiveEntry {
                    name: gz_stem(name),
                    size,
                    is_dir: false,
                });
            } else {
                collector.total = 1;
                collector.expanded_bytes = size;
            }
            progress(1)?;
            collector
        }
        ArchiveFormat::Rar => {
            return Err("RAR listing is handled by libarchive.".into());
        }
    };
    Ok(collector.finish(label))
}

/// List the first page and count the rest, for callers that only need a small archive.
pub fn list_archive<R: Read + Seek>(reader: R, name: &str) -> Result<ArchiveData, String> {
    list_archive_page_with_progress(reader, name, 0, DEFAULT_LIST_PAGE, &mut |_| Ok(()))
}

/// List one page of an archive. See `list_archive_page_with_progress`.
pub fn list_archive_page<R: Read + Seek>(
    reader: R,
    name: &str,
    offset: usize,
    count: usize,
) -> Result<ArchiveData, String> {
    list_archive_page_with_progress(reader, name, offset, count, &mut |_| Ok(()))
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

    #[test]
    fn counts_folders_files_and_expanded_bytes() {
        let sources = vec![
            ArchiveInput {
                name: "folder".into(),
                bytes: Vec::new(),
                is_dir: true,
            },
            ArchiveInput {
                name: "folder/a.txt".into(),
                bytes: b"hello".to_vec(),
                is_dir: false,
            },
            ArchiveInput {
                name: "b.txt".into(),
                bytes: b"abc".to_vec(),
                is_dir: false,
            },
        ];
        let bytes = create_archive_bytes(ArchiveFormat::Zip, &sources).expect("create");
        let data = list_archive(Cursor::new(&bytes), "counts.zip").expect("list");
        assert_eq!(data.total, 3);
        assert_eq!(data.folders, 1);
        assert_eq!(data.files, 2);
        assert_eq!(data.expanded_bytes, 8);
        assert!(!data.truncated);
    }

    #[test]
    fn pages_past_one_thousand_entries() {
        let sources: Vec<ArchiveInput> = (0..1205)
            .map(|index| ArchiveInput {
                name: format!("file-{index}.txt"),
                bytes: b"x".to_vec(),
                is_dir: false,
            })
            .collect();
        let bytes = create_archive_bytes(ArchiveFormat::Zip, &sources).expect("create");

        let first = list_archive(Cursor::new(&bytes), "many.zip").expect("first page");
        assert_eq!(first.total, 1205);
        assert_eq!(first.entries.len(), DEFAULT_LIST_PAGE);
        assert!(first.truncated);
        assert_eq!(first.files, 1205);

        let page =
            list_archive_page(Cursor::new(&bytes), "many.zip", 1200, 50).expect("last page");
        assert_eq!(page.total, 1205);
        assert_eq!(page.entries.len(), 5);
        assert_eq!(page.entries[0].name, "file-1200.txt");
        assert_eq!(page.expanded_bytes, 1205);
    }

    #[test]
    fn ratio_guard_accepts_a_high_ratio_log() {
        let log = 2 * 1024 * 1024 * 1024_u64;
        let zipped = 4 * 1024 * 1024_u64;
        assert_eq!(
            check_extraction_size(zipped, log, 4 * log, Some(8 * log)),
            Ok(())
        );
    }

    #[test]
    fn ratio_guard_refuses_an_absurd_expansion() {
        let zipped = 10 * 1024 * 1024_u64;
        let expanded = 10 * 1024 * 1024 * 1024_u64;
        assert_eq!(
            check_extraction_size(
                zipped,
                expanded,
                32 * 1024 * 1024 * 1024,
                Some(64 * 1024 * 1024 * 1024),
            ),
            Err(ExtractionSizeProblem::LooksLikeBomb)
        );
    }

    #[test]
    fn extract_guard_refuses_the_cap_and_short_free_space() {
        assert_eq!(
            check_extraction_size(10, 200, 100, None),
            Err(ExtractionSizeProblem::ExceedsLimit)
        );
        assert!(matches!(
            check_extraction_size(10, 100, 1000, Some(1024)),
            Err(ExtractionSizeProblem::NotEnoughSpace { .. })
        ));
    }
}
