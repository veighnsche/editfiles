use crate::documents::OptionalChannel;
use crate::files::{
    canonical_file, finish_atomic, refuse_same_path, temp_sibling, temp_sibling_with_ext,
};
use crate::jobs::Job;
use crate::limits;
use editfiles_core_archive::{ExtractLimits, ExtractSink, DEFAULT_LIST_PAGE};
pub use editfiles_core_archive::{ArchiveData, ArchiveEntry};
use serde::Serialize;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

const MAX_EXTRACT_FILES: usize = 50_000;
const MAX_EXTRACT_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const EXTRACT_LIMIT_MESSAGE: &str = "This archive exceeds the extraction limit.";

fn copy_bounded(
    reader: &mut (impl Read + ?Sized),
    writer: &mut (impl Write + ?Sized),
    remaining: u64,
    cancel: &dyn Fn() -> Result<(), String>,
) -> Result<u64, String> {
    // Copy in chunks so Cancel stops a single large entry, not only between entries.
    let mut limited = reader.take(remaining.saturating_add(1));
    let mut buffer = vec![0_u8; 1024 * 1024];
    let mut copied = 0_u64;
    loop {
        cancel()?;
        let read = limited
            .read(&mut buffer)
            .map_err(|_| "An archive file could not be written.".to_string())?;
        if read == 0 {
            break;
        }
        copied += read as u64;
        if copied > remaining {
            return Err(EXTRACT_LIMIT_MESSAGE.into());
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
    pub folders: usize,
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

fn rar_page(listed: Vec<RarListedEntry>, offset: usize, count: usize) -> ArchiveData {
    let total = listed.len();
    let folders = listed.iter().filter(|entry| entry.is_dir).count();
    let expanded_bytes = listed
        .iter()
        .filter(|entry| !entry.is_dir)
        .fold(0_u64, |total, entry| total.saturating_add(entry.size));
    let entries = listed
        .into_iter()
        .skip(offset)
        .take(count)
        .map(|entry| ArchiveEntry {
            name: entry.name,
            size: entry.size,
            is_dir: entry.is_dir,
        })
        .collect::<Vec<_>>();
    ArchiveData {
        format: "RAR".into(),
        truncated: total > entries.len(),
        entries,
        total,
        folders,
        files: total.saturating_sub(folders),
        expanded_bytes,
    }
}

fn move_verified_staging(
    staging_root: &Path,
    current: &Path,
    destination: &Path,
    files: &mut usize,
    folders: &mut usize,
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
            *folders += 1;
            move_verified_staging(staging_root, &path, destination, files, folders, bytes)?;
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

fn extract_rar_into_temp(
    app: Option<&AppHandle>,
    path: &Path,
    root: &Path,
    only: Option<&[String]>,
    job: Option<&Job>,
    cancel: &dyn Fn() -> Result<(), String>,
    max_files: usize,
    max_bytes: u64,
) -> Result<(usize, usize, u64), String> {
    cancel()?;
    let listed = inspect_rar_entries(app, path)?;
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
                return Err(EXTRACT_LIMIT_MESSAGE.into());
            }
            safe_total_bytes = safe_total_bytes.saturating_add(entry.size);
            if safe_total_bytes > max_bytes {
                return Err(EXTRACT_LIMIT_MESSAGE.into());
            }
        }
        safe_entries.push(entry.name);
    }

    if safe_entries.is_empty() {
        return Ok((0, 0, 0));
    }

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let staging = temp_sibling_with_ext(root, "rar-stage")?;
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
    let result = (|| -> Result<(usize, usize, u64), String> {
        cancel()?;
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
        let mut folders = 0usize;
        let mut bytes = 0u64;
        move_verified_staging(
            &staging,
            &staging,
            root,
            &mut files,
            &mut folders,
            &mut bytes,
        )?;
        Ok((files, folders, bytes))
    })();
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_file(&listfile);
    if let (Ok((files, _, _)), Some(job)) = (&result, job) {
        job.progress(
            *files as u64,
            None,
            format!(
                "Extracting {} file{}…",
                files,
                if *files == 1 { "" } else { "s" }
            ),
        );
    }
    result
}

#[cfg(test)]
pub fn list_archive_at(path: &Path) -> Result<ArchiveData, String> {
    list_archive_with(None, path)
}

#[allow(dead_code)]
pub fn list_archive_with(app: Option<&AppHandle>, path: &Path) -> Result<ArchiveData, String> {
    list_archive_page_with(app, path, 0, DEFAULT_LIST_PAGE, &mut |_| Ok(()))
}

/// One page of a listing, with the whole archive counted. `total` carries the real entry
/// count, so a 100k-entry ZIP lists without a 1,000-entry cap.
pub fn list_archive_page_with(
    app: Option<&AppHandle>,
    path: &Path,
    offset: usize,
    count: usize,
    progress: &mut dyn FnMut(usize) -> Result<(), String>,
) -> Result<ArchiveData, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);

    if extension == "rar" {
        let listed = inspect_rar_entries(app, &canonical)?;
        progress(listed.len())?;
        return Ok(rar_page(listed, offset, count));
    }

    let file = File::open(&canonical)
        .map_err(|_| "The archive could not be opened.".to_string())?;
    let name = canonical
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("archive");
    editfiles_core_archive::list_archive_page_with_progress(file, name, offset, count, progress)
}

#[cfg(test)]
pub fn extract_archive_to(path: &Path, destination: &Path) -> Result<ExtractResult, String> {
    extract_archive_with(None, path, destination, None)
}

struct NativeSink<'a> {
    root: PathBuf,
    only: Option<&'a [String]>,
    files: usize,
    folders: usize,
    bytes: u64,
    /// Known only for a full extraction, so a selection reports a count without a total.
    total_files: Option<u64>,
    job: Option<&'a Job>,
    cancel: &'a dyn Fn() -> Result<(), String>,
}

impl NativeSink<'_> {
    /// Progress is throttled: 100k entries must not flood the channel.
    fn report(&self) {
        let Some(job) = self.job else { return };
        if self.files == 1 || self.files % 100 == 0 {
            job.progress(
                self.files as u64,
                self.total_files,
                format!(
                    "Extracting {} file{}…",
                    self.files,
                    if self.files == 1 { "" } else { "s" }
                ),
            );
        }
    }
}

impl ExtractSink for NativeSink<'_> {
    fn directory(&mut self, name: &str) -> Result<(), String> {
        (self.cancel)()?;
        if !is_selected(name, self.only) {
            return Ok(());
        }
        fs::create_dir_all(self.root.join(name))
            .map_err(|_| "An archive folder could not be created.".to_string())?;
        self.folders += 1;
        Ok(())
    }

    fn file(&mut self, name: &str, reader: &mut dyn Read, limit: u64) -> Result<u64, String> {
        (self.cancel)()?;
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
        match copy_bounded(reader, &mut output, limit, self.cancel) {
            Ok(bytes) => {
                self.files += 1;
                self.bytes += bytes;
                self.report();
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

/// The destination is created only when extraction finishes: a non-empty folder is refused
/// before any work, because merging would make Cancel dishonest.
fn prepare_destination(destination: &Path) -> Result<(), String> {
    match fs::symlink_metadata(destination) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("The output folder could not be read.".into()),
        Ok(meta) if !meta.is_dir() => {
            Err("Choose a folder for the extracted files. That path is a file.".into())
        }
        Ok(_) => {
            let empty = fs::read_dir(destination)
                .map_err(|_| "The output folder could not be read.".to_string())?
                .next()
                .is_none();
            if !empty {
                return Err(
                    "That folder already contains files. Choose an empty folder or a new one."
                        .into(),
                );
            }
            fs::remove_dir(destination)
                .map_err(|_| "The output folder could not be prepared.".to_string())
        }
    }
}

fn ensure_destination_parent(destination: &Path) -> Result<(), String> {
    if let Some(parent) = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)
            .map_err(|_| "The output folder could not be created.".to_string())?;
    }
    Ok(())
}

fn extraction_space_problem(
    archive_size: u64,
    expanded_bytes: u64,
    max_bytes: u64,
    destination: &Path,
) -> Result<(), String> {
    let available = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let available = fs4::available_space(available).ok();
    match editfiles_core_archive::check_extraction_size(
        archive_size,
        expanded_bytes,
        max_bytes,
        available,
    ) {
        Ok(()) => Ok(()),
        Err(editfiles_core_archive::ExtractionSizeProblem::ExceedsLimit) => {
            Err(EXTRACT_LIMIT_MESSAGE.into())
        }
        Err(editfiles_core_archive::ExtractionSizeProblem::LooksLikeBomb) => Err(
            "This archive expands to far more data than its size suggests, so it was not extracted."
                .into(),
        ),
        Err(editfiles_core_archive::ExtractionSizeProblem::NotEnoughSpace {
            needed,
            available,
        }) => Err(format!(
            "There isn't enough free space to extract this archive ({} needed, {} free).",
            limits::format_bytes(needed),
            limits::format_bytes(available)
        )),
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
    let cancel = move || match job {
        Some(job) => job.check(),
        None => Ok(()),
    };
    extract_archive_inner(app, path, destination, only, job, &cancel)
}

fn extract_archive_inner(
    app: Option<&AppHandle>,
    path: &Path,
    destination: &Path,
    only: Option<&[String]>,
    job: Option<&Job>,
    cancel: &dyn Fn() -> Result<(), String>,
) -> Result<ExtractResult, String> {
    let canonical = canonical_file(path)?;
    let archive_size = fs::metadata(&canonical)
        .map_err(|_| "The archive could not be read.".to_string())?
        .len();
    let extension = extension(&canonical);
    let max_files = limits::operation_limit("archive.extractFiles", "native")
        .map(|value| value as usize)
        .unwrap_or(MAX_EXTRACT_FILES);
    let max_bytes = limits::operation_limit("archive.extractBytes", "native")
        .unwrap_or(MAX_EXTRACT_BYTES);

    ensure_destination_parent(destination)?;

    // Count the whole archive before writing: the cap, the ratio guard and the free-space
    // check all need the expanded total. The listing scan reports progress for TAR/GZ.
    let counted = list_archive_page_with(app, &canonical, 0, 0, &mut |scanned| {
        if let Some(job) = job {
            job.check()?;
            if scanned > 0 {
                job.progress(
                    scanned as u64,
                    None,
                    format!("Reading archive… {scanned} entries"),
                );
            }
        }
        Ok(())
    })?;
    extraction_space_problem(archive_size, counted.expanded_bytes, max_bytes, destination)?;
    cancel()?;
    prepare_destination(destination)?;

    let temp = temp_sibling_with_ext(destination, "extract")?;
    fs::create_dir_all(&temp)
        .map_err(|_| "The temporary extraction folder could not be created.".to_string())?;
    let result = (|| -> Result<(usize, usize, u64), String> {
        if extension == "rar" {
            extract_rar_into_temp(
                app, &canonical, &temp, only, job, cancel, max_files, max_bytes,
            )
        } else {
            let file = File::open(&canonical)
                .map_err(|_| "The archive could not be opened.".to_string())?;
            let name = canonical
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("archive");
            let mut sink = NativeSink {
                root: temp.clone(),
                only,
                files: 0,
                folders: 0,
                bytes: 0,
                total_files: only.is_none().then_some(counted.files as u64),
                job,
                cancel,
            };
            editfiles_core_archive::extract_archive(
                file,
                name,
                ExtractLimits {
                    max_files,
                    max_bytes,
                },
                &mut sink,
            )?;
            Ok((sink.files, sink.folders, sink.bytes))
        }
    })();

    let (files, folders, bytes) = match result {
        Ok(counts) => counts,
        Err(error) => {
            let _ = fs::remove_dir_all(&temp);
            return Err(error);
        }
    };
    if let Err(error) = cancel() {
        let _ = fs::remove_dir_all(&temp);
        return Err(error);
    }
    if fs::rename(&temp, destination).is_err() {
        let _ = fs::remove_dir_all(&temp);
        return Err("The extracted files could not be moved into place.".into());
    }
    Ok(ExtractResult {
        destination: destination.to_string_lossy().to_string(),
        files,
        folders,
        bytes,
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
// All of these run off the main thread. Extraction is a real job: it writes into a temp
// folder next to the destination and moves it into place only when complete, so Cancel and
// failure leave nothing behind (docs/LARGE_FILES_PLAN.md 4A and 4.2).

#[tauri::command]
pub async fn list_archive(
    app: AppHandle,
    path: String,
    job: Option<String>,
    on_event: OptionalChannel,
) -> Result<ArchiveData, String> {
    let job = Job::start(&app, job, on_event.0)?;
    tauri::async_runtime::spawn_blocking(move || {
        job.run(|job| {
            job.started(None);
            let path = PathBuf::from(path);
            list_archive_page_with(Some(&app), &path, 0, DEFAULT_LIST_PAGE, &mut |scanned| {
                job.check()?;
                if scanned > 0 {
                    job.progress(
                        scanned as u64,
                        None,
                        format!("Reading archive… {scanned} entries"),
                    );
                }
                Ok(())
            })
        })
    })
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

/// Phase 4: one page of a long listing. `total` carries the real entry count, so a 100k
/// ZIP lists without a cap. A caller may omit `job`/`onEvent` for a listing it will not cancel.
#[tauri::command]
pub async fn archive_list_page(
    app: AppHandle,
    path: String,
    offset: usize,
    count: usize,
    job: Option<String>,
    on_event: OptionalChannel,
) -> Result<ArchiveData, String> {
    let job = Job::start(&app, job, on_event.0)?;
    tauri::async_runtime::spawn_blocking(move || {
        job.run(|job| {
            job.started(None);
            let path = PathBuf::from(path);
            list_archive_page_with(Some(&app), &path, offset, count, &mut |scanned| {
                job.check()?;
                if scanned > 0 {
                    job.progress(
                        scanned as u64,
                        None,
                        format!("Reading archive… {scanned} entries"),
                    );
                }
                Ok(())
            })
        })
    })
    .await
    .map_err(|_| "Reading the archive stopped unexpectedly.".to_string())?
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
    #[ignore = "needs EF_ARCHIVE_BENCH and a large tar.gz"]
    fn benchmark_extract_a_large_tar_gz() {
        let path = std::env::var("EF_ARCHIVE_BENCH").expect("EF_ARCHIVE_BENCH");
        let destination = temp_dir().join("out");
        let job = crate::jobs::Job::for_test();
        let start = std::time::Instant::now();
        let result = extract_archive_with_job(
            None,
            Path::new(&path),
            &destination,
            None,
            Some(&job),
        )
        .expect("extract");
        eprintln!(
            "archive: {} ms, {} files, {} bytes, {} folders",
            start.elapsed().as_millis(),
            result.files,
            result.bytes,
            result.folders
        );
        let _ = fs::remove_dir_all(&destination);
    }

    #[test]
    fn lists_and_extracts_zip() {
        let data = list_archive_at(&fixture()).expect("list");
        assert_eq!(data.format, "ZIP");
        assert!(data.entries.len() >= 3);
        assert_eq!(data.total, data.entries.len());
        assert_eq!(data.folders + data.files, data.total);
        let destination = temp_dir();
        let result = extract_archive_to(&fixture(), &destination).expect("extract");
        assert!(result.files >= 3);
        assert!(destination.join("sample.md").exists());
        let _ = fs::remove_dir_all(destination);
    }

    fn write_many_entry_zip(path: &Path, count: usize) {
        let file = File::create(path).expect("create zip");
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        for index in 0..count {
            writer
                .start_file(format!("entry-{index}.txt"), options)
                .expect("start entry");
            writer.write_all(b"x").expect("write entry");
        }
        writer.finish().expect("finish zip");
    }

    #[test]
    fn lists_past_one_thousand_entries_in_pages() {
        let directory = temp_dir();
        let archive = directory.join("many.zip");
        write_many_entry_zip(&archive, 1205);

        let first = list_archive_at(&archive).expect("first page");
        assert_eq!(first.total, 1205);
        assert_eq!(first.entries.len(), 1000);
        assert!(first.truncated);
        assert_eq!(first.files, 1205);
        assert_eq!(first.folders, 0);

        let last = list_archive_page_with(None, &archive, 1200, 100, &mut |_| Ok(()))
            .expect("last page");
        assert_eq!(last.total, 1205);
        assert_eq!(last.entries.len(), 5);
        assert_eq!(last.entries[0].name, "entry-1200.txt");

        let extracted = directory.join("out");
        let result = extract_archive_to(&archive, &extracted).expect("extract all");
        assert_eq!(result.files, 1205);
        assert!(extracted.join("entry-1204.txt").is_file());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn cancelling_leaves_no_temp_folder_or_destination() {
        let directory = temp_dir();
        let destination = directory.join("out");
        // Cancel on the second check, after the temp folder already holds part of the work.
        let seen = std::cell::Cell::new(0usize);
        let cancel = || {
            seen.set(seen.get() + 1);
            if seen.get() > 1 {
                Err(crate::jobs::CANCELLED.to_string())
            } else {
                Ok(())
            }
        };
        let error = extract_archive_inner(None, &fixture(), &destination, None, None, &cancel)
            .expect_err("cancel should fail");
        assert_eq!(error, crate::jobs::CANCELLED);
        assert!(!destination.exists());
        let leftovers: Vec<String> = fs::read_dir(&directory)
            .expect("read workspace")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.starts_with(".editfiles-tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temp folders left: {leftovers:?}");
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn refuses_a_non_empty_destination_before_writing() {
        let directory = temp_dir();
        let destination = directory.join("out");
        fs::create_dir_all(&destination).unwrap();
        fs::write(destination.join("keep.txt"), b"keep").unwrap();
        let error = extract_archive_to(&fixture(), &destination).expect_err("refuse");
        assert!(error.contains("already contains files"), "message: {error}");
        assert_eq!(fs::read_to_string(destination.join("keep.txt")).unwrap(), "keep");
        let _ = fs::remove_dir_all(directory);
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
