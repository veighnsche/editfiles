use crate::files::{canonical_file, finish_atomic, refuse_same_path, temp_sibling};
use crate::jobs::{Job, CANCELLED};
use crate::limits;
use editfiles_core_archive::{ExtractLimits, ExtractSink};
pub use editfiles_core_archive::{ArchiveData, ArchiveEntry};
use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

const MAX_ENTRIES: usize = 1000;
const MAX_EXTRACT_FILES: usize = 50_000;
const MAX_EXTRACT_BYTES: u64 = 4 * 1024 * 1024 * 1024;

fn copy_bounded(
    reader: &mut (impl Read + ?Sized),
    writer: &mut (impl Write + ?Sized),
    remaining: u64,
    job: Option<&Job>,
) -> Result<u64, String> {
    // Copy in chunks so Cancel stops a single large entry, not only between entries.
    let mut limited = reader.take(remaining.saturating_add(1));
    let mut buffer = vec![0_u8; 1024 * 1024];
    let mut copied = 0_u64;
    loop {
        if let Some(job) = job {
            job.check()?;
        }
        let read = limited
            .read(&mut buffer)
            .map_err(|_| "An archive file could not be written.".to_string())?;
        if read == 0 {
            break;
        }
        copied += read as u64;
        if copied > remaining {
            return Err("This archive exceeds the extraction limit.".into());
        }
        writer
            .write_all(&buffer[..read])
            .map_err(|_| "An archive file could not be written.".to_string())?;
    }
    Ok(copied)
}

fn escape_bsdtar_glob(name: &str) -> String {
    let mut escaped = String::with_capacity(name.len());
    for ch in name.chars() {
        if matches!(ch, '\\' | '*' | '?' | '[') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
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
    if let Some(raw) = path.to_str() {
        if raw.contains('\\') || raw.contains('\0') {
            return None;
        }
    }
    let mut safe = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(value) => {
                if let Some(text) = value.to_str() {
                    if text.contains('\\') || text.contains('/') || text.contains('\0') {
                        return None;
                    }
                }
                safe.push(value);
            }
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

fn bsdtar_command(app: Option<&AppHandle>) -> Result<Command, String> {
    if let Some(app) = app {
        return crate::media::engine_command(app, "bsdtar");
    }
    #[cfg(debug_assertions)]
    {
        if let Ok(path) = std::env::var("EDITFILES_BSDTAR") {
            return Ok(Command::new(path));
        }
        let binary = if cfg!(windows) { "bsdtar.exe" } else { "bsdtar" };
        let bundled = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources/bin")
            .join(binary);
        if bundled.is_file() {
            return Ok(Command::new(bundled));
        }
        return Ok(Command::new("bsdtar"));
    }
    #[cfg(not(debug_assertions))]
    Err("The bundled libarchive engine is missing from this installation.".into())
}

#[derive(Debug, Clone)]
struct RarListedEntry {
    name: String,
    size: u64,
    is_dir: bool,
    is_unsafe_type: bool,
}

fn parse_bsdtar_verbose_lines(verbose: &str, plain: &str) -> Vec<RarListedEntry> {
    let verbose_lines: Vec<&str> = verbose.lines().filter(|l| !l.trim().is_empty()).collect();
    let plain_lines: Vec<&str> = plain.lines().filter(|l| !l.trim().is_empty()).collect();
    let mut entries = Vec::new();
    for (idx, vline) in verbose_lines.iter().enumerate() {
        let mode = vline.chars().next().unwrap_or('-');
        let is_dir = mode == 'd';
        let is_unsafe_type = !matches!(mode, '-' | 'd');
        let tokens: Vec<&str> = vline.split_whitespace().collect();
        // Standard bsdtar -tvf columns: perms links owner group size month day time/year name...
        let size = tokens
            .get(4)
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        let name = plain_lines
            .get(idx)
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                if tokens.len() >= 9 {
                    tokens[8..].join(" ")
                } else {
                    String::new()
                }
            });
        if !name.is_empty() {
            entries.push(RarListedEntry {
                name,
                size,
                is_dir,
                is_unsafe_type,
            });
        }
    }
    entries
}

fn inspect_rar_entries(app: Option<&AppHandle>, path: &Path) -> Result<Vec<RarListedEntry>, String> {
    let verbose_out = bsdtar_command(app)?
        .args(["-tvf"])
        .arg(path)
        .output()
        .map_err(|_| "The libarchive engine is not available on this computer.".to_string())?;
    if !verbose_out.status.success() {
        let stderr = String::from_utf8_lossy(&verbose_out.stderr).to_lowercase();
        if stderr.contains("encrypt") || stderr.contains("passphrase") || stderr.contains("password") {
            return Err("This RAR is password-protected. Unlock it first.".into());
        }
        return Err("This RAR could not be read or uses an unsupported RAR feature.".into());
    }
    let plain_out = bsdtar_command(app)?
        .args(["-tf"])
        .arg(path)
        .output()
        .map_err(|_| "The libarchive engine is not available on this computer.".to_string())?;
    if !plain_out.status.success() {
        return Err("This RAR could not be read.".into());
    }
    let entries = parse_bsdtar_verbose_lines(
        &String::from_utf8_lossy(&verbose_out.stdout),
        &String::from_utf8_lossy(&plain_out.stdout),
    );
    if entries.is_empty() {
        return Err("This RAR could not be read or contains no readable entries.".into());
    }
    Ok(entries)
}

fn list_rar_with(app: Option<&AppHandle>, path: &Path) -> Result<Vec<ArchiveEntry>, String> {
    let listed = inspect_rar_entries(app, path)?;
    Ok(listed
        .into_iter()
        .take(MAX_ENTRIES)
        .map(|entry| ArchiveEntry {
            name: entry.name,
            size: entry.size,
            is_dir: entry.is_dir,
        })
        .collect())
}

fn move_verified_staging(
    staging_root: &Path,
    current: &Path,
    destination: &Path,
    files: &mut usize,
    bytes: &mut u64,
) -> Result<(), String> {
    let entries = fs::read_dir(current)
        .map_err(|_| "The extracted archive contents could not be read.".to_string())?;
    for entry in entries {
        let entry = entry.map_err(|_| "An extracted entry could not be read.".to_string())?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)
            .map_err(|_| "An extracted entry could not be inspected.".to_string())?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let relative = path
            .strip_prefix(staging_root)
            .map_err(|_| "An extracted path was invalid.".to_string())?;
        let Some(target) = safe_destination(destination, relative) else {
            continue;
        };
        if meta.is_dir() {
            fs::create_dir_all(&target)
                .map_err(|_| "An archive folder could not be created.".to_string())?;
            move_verified_staging(staging_root, &path, destination, files, bytes)?;
        } else if meta.is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)
                    .map_err(|_| "An archive folder could not be created.".to_string())?;
            }
            if fs::rename(&path, &target).is_err() {
                fs::copy(&path, &target)
                    .map_err(|_| "An archive file could not be written.".to_string())?;
            }
            *files += 1;
            *bytes += meta.len();
        }
    }
    Ok(())
}

/// Extract's default place: a folder named after the archive, next to it ("Photos" for
/// Photos.zip, "Photos 2" when that exists).
pub fn default_extract_folder(path: &Path) -> Result<PathBuf, String> {
    let canonical = canonical_file(path)?;
    let parent = canonical.parent().ok_or_else(|| "The archive's folder could not be found.".to_string())?;
    let name = canonical.file_name().and_then(|value| value.to_str()).unwrap_or("Archive");
    let lower = name.to_ascii_lowercase();
    let stem = [".tar.gz", ".tar.bz2", ".tar.xz", ".tgz"]
        .iter()
        .find(|suffix| lower.ends_with(*suffix))
        .map(|suffix| &name[..name.len() - suffix.len()])
        .unwrap_or_else(|| name.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(name));
    let stem = if stem.is_empty() { "Archive" } else { stem };
    let mut candidate = parent.join(stem);
    let mut number = 2;
    while candidate.exists() {
        candidate = parent.join(format!("{stem} {number}"));
        number += 1;
    }
    Ok(candidate)
}

/// True when `name` is one of the selected entries or inside a selected folder.
fn is_selected(name: &str, only: Option<&[String]>) -> bool {
    let Some(only) = only else { return true };
    let name = name.trim_end_matches('/');
    only.iter().any(|selected| {
        let selected = selected.trim_end_matches('/');
        name == selected || name.starts_with(&format!("{selected}/"))
    })
}

fn extract_rar_with(
    app: Option<&AppHandle>,
    path: &Path,
    destination: &Path,
    only: Option<&[String]>,
    job: Option<&Job>,
) -> Result<ExtractResult, String> {
    if let Some(job) = job {
        job.check()?;
    }
    let listed = inspect_rar_entries(app, path)?;
    let max_files = limits::operation_limit("archive.extractFiles", "native")
        .map(|value| value as usize)
        .unwrap_or(MAX_EXTRACT_FILES);
    let max_bytes = limits::operation_limit("archive.extractBytes", "native")
        .unwrap_or(MAX_EXTRACT_BYTES);
    let mut has_unsafe = false;
    let mut safe_entries = Vec::new();
    let mut safe_file_count = 0usize;
    let mut safe_total_bytes = 0u64;

    for entry in listed {
        if !is_selected(&entry.name, only) {
            // Not chosen: leave it out, through the same list as unsafe entries.
            has_unsafe = true;
            continue;
        }
        if entry.is_unsafe_type || safe_relative(Path::new(&entry.name)).is_none() {
            has_unsafe = true;
            continue;
        }
        if !entry.is_dir {
            safe_file_count += 1;
            if safe_file_count > max_files {
                return Err("This archive exceeds the extraction limit.".into());
            }
            safe_total_bytes = safe_total_bytes.saturating_add(entry.size);
            if safe_total_bytes > max_bytes {
                return Err("This archive exceeds the extraction limit.".into());
            }
        }
        safe_entries.push(entry.name);
    }

    fs::create_dir_all(destination)
        .map_err(|_| "The output folder could not be created.".to_string())?;
    if safe_entries.is_empty() {
        return Ok(ExtractResult {
            destination: destination.to_string_lossy().to_string(),
            files: 0,
            bytes: 0,
        });
    }

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let staging = std::env::temp_dir().join(format!(
        "editfiles-rar-stage-{}-{stamp}",
        std::process::id()
    ));
    let listfile = std::env::temp_dir().join(format!(
        "editfiles-rar-list-{}-{stamp}.txt",
        std::process::id()
    ));
    fs::create_dir_all(&staging)
        .map_err(|_| "The temporary extraction folder could not be created.".to_string())?;

    let mut cmd = bsdtar_command(app)?;
    cmd.args(["--no-same-owner", "--no-same-permissions", "-xf"])
        .arg(path)
        .arg("-C")
        .arg(&staging);

    if has_unsafe {
        let mut payload = Vec::new();
        for name in &safe_entries {
            payload.extend_from_slice(escape_bsdtar_glob(name).as_bytes());
            payload.push(0);
        }
        if fs::write(&listfile, &payload).is_err() {
            let _ = fs::remove_dir_all(&staging);
            return Err("The temporary extraction list could not be created.".into());
        }
        cmd.arg("--null").arg("-T").arg(&listfile);
    }

    let output = cmd.output();
    let result = (|| -> Result<ExtractResult, String> {
        if let Some(job) = job {
            job.check()?;
        }
        let output = output
            .map_err(|_| "The libarchive engine is not available on this computer.".to_string())?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).to_lowercase();
            if stderr.contains("encrypt")
                || stderr.contains("passphrase")
                || stderr.contains("password")
            {
                return Err("This RAR is password-protected. Unlock it first.".into());
            }
            return Err("This RAR could not be extracted or uses an unsupported RAR feature.".into());
        }
        let mut files = 0usize;
        let mut bytes = 0u64;
        move_verified_staging(&staging, &staging, destination, &mut files, &mut bytes)?;
        Ok(ExtractResult {
            destination: destination.to_string_lossy().to_string(),
            files,
            bytes,
        })
    })();
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_file(&listfile);
    result
}

#[cfg(test)]
pub fn list_archive_at(path: &Path) -> Result<ArchiveData, String> {
    list_archive_with(None, path)
}

pub fn list_archive_with(app: Option<&AppHandle>, path: &Path) -> Result<ArchiveData, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);

    if extension == "rar" {
        let entries = list_rar_with(app, &canonical)?;
        return Ok(ArchiveData {
            format: "RAR".into(),
            truncated: entries.len() >= MAX_ENTRIES,
            entries,
        });
    }

    let file = File::open(&canonical)
        .map_err(|_| "The archive could not be opened.".to_string())?;
    let name = canonical
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("archive");
    editfiles_core_archive::list_archive(file, name)
}

#[cfg(test)]
pub fn extract_archive_to(path: &Path, destination: &Path) -> Result<ExtractResult, String> {
    extract_archive_with(None, path, destination, None)
}

struct NativeSink<'a> {
    root: PathBuf,
    only: Option<&'a [String]>,
    files: usize,
    bytes: u64,
    job: Option<&'a Job>,
    created: Vec<PathBuf>,
}

impl NativeSink<'_> {
    /// Cancel and failure leave the folder as it was: every file this job wrote is removed.
    fn cleanup(&mut self) {
        for path in self.created.drain(..).rev() {
            let _ = fs::remove_file(&path);
            let mut parent = path.parent();
            while let Some(folder) = parent {
                if folder == self.root || !folder.starts_with(&self.root) {
                    break;
                }
                if fs::remove_dir(folder).is_err() {
                    break;
                }
                parent = folder.parent();
            }
        }
    }
}

impl ExtractSink for NativeSink<'_> {
    fn directory(&mut self, name: &str) -> Result<(), String> {
        if let Some(job) = self.job {
            job.check()?;
        }
        if !is_selected(name, self.only) {
            return Ok(());
        }
        fs::create_dir_all(self.root.join(name))
            .map_err(|_| "An archive folder could not be created.".to_string())
    }

    fn file(&mut self, name: &str, reader: &mut dyn Read, limit: u64) -> Result<u64, String> {
        if let Some(job) = self.job {
            job.check()?;
        }
        if !is_selected(name, self.only) {
            return Ok(0);
        }
        let target = self.root.join(name);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| "An archive folder could not be created.".to_string())?;
        }
        let mut output =
            File::create(&target).map_err(|_| "An archive file could not be written.".to_string())?;
        match copy_bounded(reader, &mut output, limit, self.job) {
            Ok(bytes) => {
                self.files += 1;
                self.bytes += bytes;
                self.created.push(target);
                if let Some(job) = self.job {
                    job.progress(
                        self.files as u64,
                        None,
                        format!("Extracting {} file{}…", self.files, if self.files == 1 { "" } else { "s" }),
                    );
                }
                Ok(bytes)
            }
            Err(error) => {
                drop(output);
                let _ = fs::remove_file(&target);
                Err(error)
            }
        }
    }
}

#[allow(dead_code)]
pub fn extract_archive_with(
    app: Option<&AppHandle>,
    path: &Path,
    destination: &Path,
    only: Option<&[String]>,
) -> Result<ExtractResult, String> {
    extract_archive_with_job(app, path, destination, only, None)
}

pub fn extract_archive_with_job(
    app: Option<&AppHandle>,
    path: &Path,
    destination: &Path,
    only: Option<&[String]>,
    job: Option<&Job>,
) -> Result<ExtractResult, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);

    if extension == "rar" {
        return extract_rar_with(app, &canonical, destination, only, job);
    }

    fs::create_dir_all(destination)
        .map_err(|_| "The output folder could not be created.".to_string())?;
    let file = File::open(&canonical)
        .map_err(|_| "The archive could not be opened.".to_string())?;
    let name = canonical
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("archive");
    let mut sink = NativeSink {
        root: destination.to_path_buf(),
        only,
        files: 0,
        bytes: 0,
        job,
        created: Vec::new(),
    };
    let extract_limits = ExtractLimits {
        max_files: limits::operation_limit("archive.extractFiles", "native")
            .map(|value| value as usize)
            .unwrap_or(MAX_EXTRACT_FILES),
        max_bytes: limits::operation_limit("archive.extractBytes", "native")
            .unwrap_or(MAX_EXTRACT_BYTES),
    };
    let result = editfiles_core_archive::extract_archive(file, name, extract_limits, &mut sink);
    if let Err(error) = result {
        sink.cleanup();
        return Err(error);
    }
    if let Some(job) = job {
        if job.check().is_err() {
            sink.cleanup();
            return Err(CANCELLED.into());
        }
    }
    Ok(ExtractResult {
        destination: destination.to_string_lossy().to_string(),
        files: sink.files,
        bytes: sink.bytes,
    })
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
        let mut input =
            File::open(source).map_err(|_| "A file could not be read for ZIP creation.".to_string())?;
        writer
            .start_file(name.to_string_lossy().replace('\\', "/"), options)
            .map_err(|_| "The ZIP entry could not be created.".to_string())?;
        std::io::copy(&mut input, writer)
            .map_err(|_| "The ZIP entry could not be written.".to_string())?;
    }
    Ok(())
}

fn add_7z_path(
    writer: &mut sevenz_rust2::ArchiveWriter<File>,
    source: &Path,
    name: &Path,
) -> Result<(), String> {
    let entry_name = name.to_string_lossy().replace('\\', "/");
    let entry = sevenz_rust2::ArchiveEntry::from_path(source, entry_name);
    if source.is_dir() {
        let _ = writer
            .push_archive_entry::<File>(entry, None)
            .map_err(|_| "The 7Z folder could not be written.".to_string())?;
        let entries = fs::read_dir(source)
            .map_err(|_| "A folder could not be read for 7Z creation.".to_string())?;
        for child in entries {
            let child = child.map_err(|_| "A folder entry could not be read.".to_string())?;
            add_7z_path(writer, &child.path(), &name.join(child.file_name()))?;
        }
    } else {
        let file = File::open(source)
            .map_err(|_| "A file could not be read for 7Z creation.".to_string())?;
        let _ = writer
            .push_archive_entry(entry, Some(file))
            .map_err(|_| "The 7Z entry could not be written.".to_string())?;
    }
    Ok(())
}

pub fn create_7z_at(sources: &[String], destination: &Path) -> Result<u64, String> {
    for source in sources {
        refuse_same_path(Path::new(source), destination)?;
    }
    let temp = temp_sibling(destination)?;
    let result = (|| -> Result<(), String> {
        let mut writer = sevenz_rust2::ArchiveWriter::create(&temp)
            .map_err(|_| "The 7Z could not be created.".to_string())?;

        for source in sources {
            let source_path = canonical_file(Path::new(source))?;
            let name = source_path
                .file_name()
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("file"));
            add_7z_path(&mut writer, &source_path, &name)?;
        }

        writer
            .finish()
            .map_err(|_| "The 7Z could not be finalized.".to_string())?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    finish_atomic(&temp, destination)
}

pub fn create_tar_at(
    sources: &[String],
    destination: &Path,
    gzip: bool,
) -> Result<u64, String> {
    for source in sources {
        refuse_same_path(Path::new(source), destination)?;
    }
    let temp = temp_sibling(destination)?;
    let result = (|| -> Result<(), String> {
        let file = File::create(&temp)
            .map_err(|_| "The TAR could not be created.".to_string())?;
        if gzip {
            let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
            let mut builder = tar::Builder::new(encoder);
            add_tar_sources(&mut builder, sources)?;
            let encoder = builder
                .into_inner()
                .map_err(|_| "The TAR could not be finalized.".to_string())?;
            encoder
                .finish()
                .map_err(|_| "The TAR.GZ could not be finalized.".to_string())?;
        } else {
            let mut builder = tar::Builder::new(file);
            add_tar_sources(&mut builder, sources)?;
            builder
                .finish()
                .map_err(|_| "The TAR could not be finalized.".to_string())?;
        }
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    finish_atomic(&temp, destination)
}

fn add_tar_sources<W: Write>(
    builder: &mut tar::Builder<W>,
    sources: &[String],
) -> Result<(), String> {
    for source in sources {
        let source_path = canonical_file(Path::new(source))?;
        let name = source_path
            .file_name()
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("file"));
        if source_path.is_dir() {
            builder
                .append_dir_all(&name, &source_path)
                .map_err(|_| "A TAR folder could not be written.".to_string())?;
        } else {
            builder
                .append_path_with_name(&source_path, &name)
                .map_err(|_| "A TAR file could not be written.".to_string())?;
        }
    }
    Ok(())
}

pub fn compress_gz_at(source: &Path, destination: &Path) -> Result<u64, String> {
    let source_path = canonical_file(source)?;
    refuse_same_path(&source_path, destination)?;
    let temp = temp_sibling(destination)?;
    let result = (|| -> Result<(), String> {
        let mut input = File::open(&source_path)
            .map_err(|_| "The source file could not be read.".to_string())?;
        let output = File::create(&temp)
            .map_err(|_| "The GZ could not be created.".to_string())?;
        let mut encoder = flate2::write::GzEncoder::new(output, flate2::Compression::default());
        std::io::copy(&mut input, &mut encoder)
            .map_err(|_| "The GZ could not be written.".to_string())?;
        encoder
            .finish()
            .map_err(|_| "The GZ could not be finalized.".to_string())?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    finish_atomic(&temp, destination)
}

pub fn create_zip_at(sources: &[String], destination: &Path) -> Result<u64, String> {
    for source in sources {
        refuse_same_path(Path::new(source), destination)?;
    }
    let temp = temp_sibling(destination)?;
    let result = (|| -> Result<(), String> {
        let file =
            File::create(&temp).map_err(|_| "The ZIP could not be created.".to_string())?;
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);

        for source in sources {
            let source_path = canonical_file(Path::new(source))?;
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
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    finish_atomic(&temp, destination)
}

// ---------- commands ----------
//
// All of these run off the main thread. Extraction is a real job: it reports how many
// files it has written and Cancel removes every file it wrote (docs/LARGE_FILES_PLAN.md 4.2).

#[tauri::command]
pub async fn list_archive(app: AppHandle, path: String) -> Result<ArchiveData, String> {
    tauri::async_runtime::spawn_blocking(move || list_archive_with(Some(&app), Path::new(&path)))
        .await
        .map_err(|_| "Reading the archive stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn extract_archive(
    app: AppHandle,
    path: String,
    destination: Option<String>,
    only: Option<Vec<String>>,
    job: Option<String>,
    on_event: tauri::ipc::Channel<crate::jobs::JobEvent>,
) -> Result<ExtractResult, String> {
    let job = Job::start(&app, job, Some(on_event))?;
    tauri::async_runtime::spawn_blocking(move || {
        job.run(|job| {
            job.started(None);
            // No destination: a folder named after the archive, next to it.
            let destination = match destination {
                Some(destination) => PathBuf::from(destination),
                None => default_extract_folder(Path::new(&path))?,
            };
            extract_archive_with_job(Some(&app), Path::new(&path), &destination, only.as_deref(), Some(job))
        })
    })
    .await
    .map_err(|_| "Extracting the archive stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn create_zip(sources: Vec<String>, destination: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || create_zip_at(&sources, Path::new(&destination)))
        .await
        .map_err(|_| "Creating the ZIP stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn create_7z(sources: Vec<String>, destination: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || create_7z_at(&sources, Path::new(&destination)))
        .await
        .map_err(|_| "Creating the 7Z stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn create_tar(
    sources: Vec<String>,
    destination: String,
    gzip: bool,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        create_tar_at(&sources, Path::new(&destination), gzip)
    })
    .await
    .map_err(|_| "Creating the TAR stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn compress_gz(source: String, destination: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        compress_gz_at(Path::new(&source), Path::new(&destination))
    })
    .await
    .map_err(|_| "Compressing the file stopped unexpectedly.".to_string())?
}

// Phase 4 stub, registered now so later lanes never edit the registration list.
#[tauri::command]
pub async fn archive_list_page() -> Result<(), String> {
    Err("Not available yet.".into())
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
        let data = list_archive_at(&fixture()).expect("list");
        assert_eq!(data.format, "ZIP");
        assert!(data.entries.len() >= 3);
        let destination = temp_dir();
        let result = extract_archive_to(&fixture(), &destination).expect("extract");
        assert!(result.files >= 3);
        assert!(destination.join("sample.md").exists());
        let _ = fs::remove_dir_all(destination);
    }

    #[test]
    fn extracts_only_the_selection_into_a_named_folder() {
        let destination = temp_dir();
        let only = vec!["sample.md".to_string()];
        let result = extract_archive_with(None, &fixture(), &destination, Some(&only)).expect("extract");
        assert_eq!(result.files, 1);
        assert!(destination.join("sample.md").exists());
        assert_eq!(fs::read_dir(&destination).unwrap().count(), 1);
        assert!(is_selected("docs/a.txt", Some(&["docs".to_string()])));
        assert!(!is_selected("docsx/a.txt", Some(&["docs".to_string()])));
        let _ = fs::remove_dir_all(destination);

        let directory = temp_dir();
        let archive = directory.join("Photos.zip");
        fs::copy(fixture(), &archive).unwrap();
        assert_eq!(default_extract_folder(&archive).unwrap().file_name().unwrap(), "Photos");
        fs::create_dir_all(directory.join("Photos")).unwrap();
        assert_eq!(default_extract_folder(&archive).unwrap().file_name().unwrap(), "Photos 2");
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn creates_and_extracts_7z() {
        let directory = temp_dir();
        let destination = directory.join("created.7z");
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.md")
            .to_string_lossy()
            .to_string();
        let bytes = create_7z_at(&[source], &destination).expect("create 7z");
        assert!(bytes > 0);
        let data = list_archive_at(&destination).expect("list 7z");
        assert!(data.entries.iter().any(|entry| entry.name.ends_with("sample.md")));
        let extracted = directory.join("extracted");
        let result = extract_archive_to(&destination, &extracted).expect("extract 7z");
        assert_eq!(result.files, 1);
        assert!(extracted.join("sample.md").is_file());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn creates_tar_and_gz() {
        let directory = temp_dir();
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.md")
            .to_string_lossy()
            .to_string();

        let tar_path = directory.join("created.tar");
        assert!(create_tar_at(&[source.clone()], &tar_path, false).expect("tar") > 0);
        assert!(list_archive_at(&tar_path).expect("list tar").entries.len() == 1);

        let tgz_path = directory.join("created.tgz");
        assert!(create_tar_at(&[source.clone()], &tgz_path, true).expect("tgz") > 0);
        assert!(list_archive_at(&tgz_path).expect("list tgz").entries.len() == 1);

        let gz_path = directory.join("sample.md.gz");
        assert!(compress_gz_at(Path::new(&source), &gz_path).expect("gz") > 0);
        let extracted = directory.join("gz-out");
        let result = extract_archive_to(&gz_path, &extracted).expect("extract gz");
        assert_eq!(result.files, 1);
        assert!(extracted.join("sample.md").is_file());

        let tar_gz_path = directory.join("created.tar.gz");
        assert!(create_tar_at(std::slice::from_ref(&source), &tar_gz_path, true).expect("tar.gz") > 0);
        let listed = list_archive_at(&tar_gz_path).expect("list tar.gz");
        assert_eq!(listed.format, "TAR.GZ");
        assert_eq!(listed.entries.len(), 1);
        let tar_gz_out = directory.join("tar-gz-out");
        let tar_gz_res = extract_archive_to(&tar_gz_path, &tar_gz_out).expect("extract tar.gz");
        assert_eq!(tar_gz_res.files, 1);
        assert!(tar_gz_out.join("sample.md").is_file());
        assert!(safe_relative(Path::new("..\\escape.txt")).is_none());

        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn creates_zip() {
        let destination = temp_dir().join("created.zip");
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.md")
            .to_string_lossy()
            .to_string();
        let bytes = create_zip_at(&[source], &destination).expect("create");
        assert!(bytes > 0);
        let data = list_archive_at(&destination).expect("list created");
        assert!(data.entries.iter().any(|entry| entry.name.ends_with("sample.md")));
        let _ = fs::remove_file(destination);
    }

    #[test]
    fn refuses_to_overwrite_archive_source() {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.md");
        let source_str = source.to_string_lossy().to_string();
        assert!(create_zip_at(&[source_str.clone()], &source).is_err());
        assert!(create_7z_at(&[source_str.clone()], &source).is_err());
        assert!(create_tar_at(&[source_str], &source, false).is_err());
        assert!(compress_gz_at(&source, &source).is_err());
    }

    #[test]
    fn bsdtar_parser_flags_symlinks_and_safe_paths_reject_traversal() {
        let verbose = "\
-rw-r--r--  0 0 0 128 Jan  1 00:00 docs/hello world.txt\n\
drwxr-xr-x  0 0 0   0 Jan  1 00:00 docs/\n\
lrwxr-xr-x  0 0 0   0 Jan  1 00:00 evil-link -> /etc/passwd\n\
-rw-r--r--  0 0 0  42 Jan  1 00:00 ../escape.txt\n";
        let plain = "docs/hello world.txt\ndocs/\nevil-link\n../escape.txt\n";
        let parsed = parse_bsdtar_verbose_lines(verbose, plain);
        assert_eq!(parsed.len(), 4);
        assert_eq!(parsed[0].name, "docs/hello world.txt");
        assert_eq!(parsed[0].size, 128);
        assert!(!parsed[0].is_unsafe_type);
        assert!(parsed[1].is_dir);
        assert!(parsed[2].is_unsafe_type);
        assert!(safe_relative(Path::new(&parsed[0].name)).is_some());
        assert!(safe_relative(Path::new(&parsed[3].name)).is_none());
    }

    fn crc32_ieee(bytes: &[u8]) -> u32 {
        let mut crc: u32 = 0xFFFF_FFFF;
        for &byte in bytes {
            crc ^= byte as u32;
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        !crc
    }

    fn rar4_block(head_type: u8, flags: u16, body: &[u8]) -> Vec<u8> {
        let head_size = (7 + body.len()) as u16;
        let mut rest = Vec::with_capacity(5 + body.len());
        rest.push(head_type);
        rest.extend_from_slice(&flags.to_le_bytes());
        rest.extend_from_slice(&head_size.to_le_bytes());
        rest.extend_from_slice(body);
        let crc = (crc32_ieee(&rest) & 0xFFFF) as u16;
        let mut out = Vec::with_capacity(2 + rest.len());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&rest);
        out
    }

    fn rar4_file_entry(name: &str, data: &[u8], mode: u32) -> Vec<u8> {
        let name_bytes = name.as_bytes();
        let mut body = Vec::with_capacity(25 + name_bytes.len());
        body.extend_from_slice(&(data.len() as u32).to_le_bytes());
        body.extend_from_slice(&(data.len() as u32).to_le_bytes());
        body.push(3); // Unix host OS
        body.extend_from_slice(&crc32_ieee(data).to_le_bytes());
        body.extend_from_slice(&0u32.to_le_bytes()); // ftime
        body.push(20); // unp_ver
        body.push(0x30); // store method
        body.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        body.extend_from_slice(&mode.to_le_bytes());
        body.extend_from_slice(name_bytes);
        let mut out = rar4_block(0x74, 0x8000, &body);
        out.extend_from_slice(data);
        out
    }

    fn build_rar4(main_flags: u16, entries: &[(&str, &[u8], u32)]) -> Vec<u8> {
        let mut buf = vec![0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00];
        buf.extend_from_slice(&rar4_block(0x73, main_flags, &[0u8; 6]));
        for &(name, data, mode) in entries {
            buf.extend_from_slice(&rar4_file_entry(name, data, mode));
        }
        buf.extend_from_slice(&rar4_block(0x7B, 0x4000, &[]));
        buf
    }

    fn build_encrypted_rar5() -> Vec<u8> {
        let mut buf = vec![0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01, 0x00];
        // RAR5 encryption header (type = 4): size(1 byte vint) + type(4) + flags(0) + enc_ver(0) + enc_flags(0) + kdf_count(15) + 16-byte salt
        let mut payload = vec![4u8, 0, 0, 0, 15];
        payload.extend_from_slice(&[0x5Au8; 16]);
        let mut body = Vec::with_capacity(1 + payload.len());
        body.push(payload.len() as u8);
        body.extend_from_slice(&payload);
        let crc = crc32_ieee(&body);
        buf.extend_from_slice(&crc.to_le_bytes());
        buf.extend_from_slice(&body);
        buf
    }

    #[test]
    fn rar4_fixture_lists_and_extracts_via_bundled_bsdtar() {
        let rar = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample-v4.rar");
        let data = list_archive_at(&rar).expect("list rar4 fixture");
        assert_eq!(data.format, "RAR");
        assert!(data.entries.iter().any(|e| e.name == "sample.md"));
        assert!(data.entries.iter().any(|e| e.name == "nested/note.txt"));

        let destination = temp_dir();
        let extracted = extract_archive_to(&rar, &destination).expect("extract rar4 fixture");
        assert_eq!(extracted.files, 2);
        assert!(extracted.bytes > 0);
        assert!(destination.join("sample.md").is_file());
        assert_eq!(
            fs::read_to_string(destination.join("nested/note.txt")).expect("read note"),
            "Nested RAR4 text file.\n"
        );
        let _ = fs::remove_dir_all(destination);
    }

    #[test]
    fn rar5_fixture_lists_and_extracts_via_bundled_bsdtar() {
        let rar = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample-v5.rar");
        let data = list_archive_at(&rar).expect("list rar5 fixture");
        assert_eq!(data.format, "RAR");
        assert!(data.entries.iter().any(|e| e.name == "sample.md"));
        assert!(data.entries.iter().any(|e| e.name == "nested/note.txt"));

        let destination = temp_dir();
        let extracted = extract_archive_to(&rar, &destination).expect("extract rar5 fixture");
        assert_eq!(extracted.files, 2);
        assert!(extracted.bytes > 0);
        assert!(destination.join("sample.md").is_file());
        assert_eq!(
            fs::read_to_string(destination.join("nested/note.txt")).expect("read note"),
            "Nested RAR5 text file.\n"
        );
        let _ = fs::remove_dir_all(destination);
    }

    #[test]
    fn rar_extraction_blocks_traversal_and_symlinks() {
        let workspace = temp_dir();
        let rar_path = workspace.join("unsafe.rar");
        let destination = workspace.join("out");
        let bytes = build_rar4(
            0x0000,
            &[
                ("safe.txt", b"safe content\n", 0o100644),
                ("../escape.txt", b"escaped\n", 0o100644),
                ("evil-link", b"/etc/passwd", 0o120777),
            ],
        );
        fs::write(&rar_path, bytes).expect("write unsafe rar");

        let extracted = extract_archive_to(&rar_path, &destination).expect("extract safe subset");
        assert_eq!(extracted.files, 1);
        assert_eq!(
            fs::read_to_string(destination.join("safe.txt")).expect("read safe.txt"),
            "safe content\n"
        );
        assert!(!workspace.join("escape.txt").exists());
        assert!(fs::symlink_metadata(destination.join("evil-link")).is_err());
        let _ = fs::remove_dir_all(workspace);
    }

    #[test]
    fn rar_encrypted_reports_password_error() {
        let workspace = temp_dir();
        let rar4_enc = workspace.join("encrypted-v4.rar");
        fs::write(
            &rar4_enc,
            build_rar4(0x0080, &[("secret.txt", b"ciphertext", 0o100644)]),
        )
        .expect("write encrypted rar4");
        let err4 = list_archive_at(&rar4_enc).expect_err("encrypted rar4 should fail");
        assert!(
            err4.to_lowercase().contains("password"),
            "expected password error for rar4, got: {err4}"
        );

        let rar5_enc = workspace.join("encrypted-v5.rar");
        fs::write(&rar5_enc, build_encrypted_rar5()).expect("write encrypted rar5");
        let err5 = list_archive_at(&rar5_enc).expect_err("encrypted rar5 should fail");
        assert!(
            err5.to_lowercase().contains("password"),
            "expected password error for rar5, got: {err5}"
        );
        let _ = fs::remove_dir_all(workspace);
    }

    #[test]
    fn rar_corrupt_reports_honest_error() {
        let workspace = temp_dir();
        for (name, payload) in [
            ("corrupt-v4.rar", b"Rar!\x1a\x07\x00not-a-valid-rar-header".as_slice()),
            ("corrupt-v5.rar", b"Rar!\x1a\x07\x01\x00not-a-valid-rar-header".as_slice()),
            ("garbage.rar", b"not a rar archive at all".as_slice()),
        ] {
            let corrupt = workspace.join(name);
            fs::write(&corrupt, payload).expect("write corrupt");
            assert!(list_archive_at(&corrupt).is_err(), "{name} should fail list");
            let dest = workspace.join(format!("out-{name}"));
            assert!(
                extract_archive_to(&corrupt, &dest).is_err(),
                "{name} should fail extract"
            );
        }
        let _ = fs::remove_dir_all(workspace);
    }
}
