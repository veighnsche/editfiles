use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

/// Batch inputs are files only. Folders and unsupported formats are reported
/// separately so the UI can explain what was skipped.
const MAX_FILES: usize = 2000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchFileInfo {
    pub path: String,
    pub name: String,
    pub bytes: u64,
    /// `image`, `media` or `data` (text and spreadsheets). Unsupported files are not returned.
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchScan {
    pub files: Vec<BatchFileInfo>,
    pub skipped: usize,
    pub truncated: bool,
}

fn file_info(path: &Path) -> Option<BatchFileInfo> {
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let extension = crate::files::extension(path);
    let kind = if crate::files::is_image_extension(&extension) {
        "image"
    } else if crate::files::is_media_extension(&extension) {
        "media"
    } else if crate::files::is_data_extension(&extension) {
        "data"
    } else {
        return None;
    };
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("File")
        .to_string();
    Some(BatchFileInfo {
        path: path.to_string_lossy().to_string(),
        name,
        bytes: metadata.len(),
        kind: kind.to_string(),
    })
}

fn hidden(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.starts_with('.'))
        .unwrap_or(false)
}

/// Return metadata for a hand-picked set of paths. Duplicate paths and files
/// whose format is outside the batch engines are omitted.
#[tauri::command]
pub async fn batch_files_info(paths: Vec<String>) -> Vec<BatchFileInfo> {
    tauri::async_runtime::spawn_blocking(move || batch_files_info_blocking(paths))
        .await
        .unwrap_or_default()
}

fn batch_files_info_blocking(paths: Vec<String>) -> Vec<BatchFileInfo> {
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    for raw in paths {
        let Ok(canonical) = fs::canonicalize(&raw) else {
            continue;
        };
        if !seen.insert(canonical.clone()) {
            continue;
        }
        if let Some(info) = file_info(&canonical) {
            files.push(info);
        }
    }
    files
}

/// Recursively collect image and media files for a dropped or chosen folder.
/// Symlinks and hidden entries are skipped; the result is capped so a huge
/// folder cannot stall the UI.
#[tauri::command]
pub async fn scan_batch_folder(directory: String) -> Result<BatchScan, String> {
    tauri::async_runtime::spawn_blocking(move || scan_batch_folder_blocking(directory))
        .await
        .map_err(|_| "Scanning the folder stopped unexpectedly.".to_string())?
}

fn scan_batch_folder_blocking(directory: String) -> Result<BatchScan, String> {
    let root = fs::canonicalize(Path::new(&directory))
        .map_err(|_| "That folder could not be read.".to_string())?;
    if !root.is_dir() {
        return Err("That path is not a folder.".into());
    }

    let mut stack = vec![root];
    let mut files = Vec::new();
    let mut skipped = 0usize;
    let mut truncated = false;

    while let Some(directory) = stack.pop() {
        let Ok(entries) = fs::read_dir(&directory) else {
            skipped += 1;
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if hidden(&path) {
                continue;
            }
            let Ok(file_type) = entry.file_type() else {
                skipped += 1;
                continue;
            };
            if file_type.is_symlink() {
                skipped += 1;
            } else if file_type.is_dir() {
                stack.push(path);
            } else if file_type.is_file() {
                if let Some(info) = file_info(&path) {
                    if files.len() >= MAX_FILES {
                        truncated = true;
                        break;
                    }
                    files.push(info);
                } else {
                    skipped += 1;
                }
            } else {
                skipped += 1;
            }
        }
        if truncated {
            break;
        }
    }

    files.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(BatchScan {
        files,
        skipped,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "editfiles-batch-files-{name}-{}-{stamp}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        path
    }

    #[test]
    fn scans_supported_files_and_skips_the_rest() {
        let root = temp_dir("scan");
        let nested = root.join("nested");
        fs::create_dir_all(&nested).expect("nested");
        fs::write(root.join("photo.png"), b"png").expect("png");
        fs::write(root.join("clip.mp4"), b"mp4").expect("mp4");
        fs::write(root.join("notes.txt"), b"text").expect("text");
        fs::write(root.join("model.blend"), b"blend").expect("other");
        fs::write(nested.join("sound.mp3"), b"mp3").expect("mp3");
        fs::write(root.join(".hidden.png"), b"hidden").expect("hidden");

        let scan = scan_batch_folder_blocking(root.to_string_lossy().to_string()).expect("scan");
        assert_eq!(scan.files.len(), 4);
        assert_eq!(scan.files.iter().filter(|file| file.kind == "data").count(), 1);
        assert_eq!(scan.skipped, 1);
        assert!(!scan.truncated);

        fs::remove_dir_all(root).expect("cleanup");
    }

    #[test]
    fn deduplicates_hand_picked_paths() {
        let root = temp_dir("paths");
        let photo = root.join("photo.jpg");
        fs::write(&photo, b"jpg").expect("photo");

        let files = batch_files_info_blocking(vec![
            photo.to_string_lossy().to_string(),
            photo.to_string_lossy().to_string(),
            root.join("missing.png").to_string_lossy().to_string(),
        ]);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].kind, "image");

        fs::remove_dir_all(root).expect("cleanup");
    }
}
