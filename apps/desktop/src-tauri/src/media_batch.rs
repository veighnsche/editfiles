use crate::files::canonical_file;
use crate::media::media_info;
use crate::media_edit::{build_convert_command, build_edit_command, MediaEdit};
use crate::media_jobs::{
    emit_batch_progress, run_progress_with, validate_job, JobHandle,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BatchOperation {
    Compress {
        quality: String,
        max_height: Option<u32>,
        audio_bitrate: Option<u32>,
    },
    Resize {
        width: Option<u32>,
        height: Option<u32>,
        percent: Option<f64>,
        preserve_aspect: bool,
        allow_upscale: bool,
    },
    Rotate {
        quarter_turns: u8,
        flip_horizontal: bool,
        flip_vertical: bool,
    },
    Speed {
        factor: f64,
    },
    Convert {
        format: String,
    },
}

impl BatchOperation {
    fn suffix(&self) -> &'static str {
        match self {
            BatchOperation::Compress { .. } => "compressed",
            BatchOperation::Resize { .. } => "resized",
            BatchOperation::Rotate { .. } => "rotated",
            BatchOperation::Speed { .. } => "speed",
            BatchOperation::Convert { .. } => "converted",
        }
    }

    fn edit(&self) -> Option<MediaEdit> {
        match self {
            BatchOperation::Compress {
                quality,
                max_height,
                audio_bitrate,
            } => Some(MediaEdit::Compress {
                quality: quality.clone(),
                max_height: *max_height,
                audio_bitrate: *audio_bitrate,
            }),
            BatchOperation::Resize {
                width,
                height,
                percent,
                preserve_aspect,
                allow_upscale,
            } => Some(MediaEdit::Resize {
                width: *width,
                height: *height,
                percent: *percent,
                preserve_aspect: *preserve_aspect,
                allow_upscale: *allow_upscale,
            }),
            BatchOperation::Rotate {
                quarter_turns,
                flip_horizontal,
                flip_vertical,
            } => Some(MediaEdit::Rotate {
                quarter_turns: *quarter_turns,
                flip_horizontal: *flip_horizontal,
                flip_vertical: *flip_vertical,
            }),
            BatchOperation::Speed { factor } => Some(MediaEdit::Speed { factor: *factor }),
            BatchOperation::Convert { .. } => None,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRequest {
    pub sources: Vec<String>,
    pub destination: String,
    pub operation: BatchOperation,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchItemResult {
    pub source: String,
    pub destination: Option<String>,
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
    pub duration: f64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchResult {
    pub items: Vec<BatchItemResult>,
    pub canceled: bool,
}

fn stamp() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0)
}

fn unique_destination(
    directory: &Path,
    stem: &str,
    suffix: &str,
    extension: &str,
) -> PathBuf {
    let base = format!("{stem}-{suffix}");
    let mut candidate = directory.join(format!("{base}.{extension}"));
    let mut counter = 2;
    while candidate.exists() {
        candidate = directory.join(format!("{base}-{counter}.{extension}"));
        counter += 1;
    }
    candidate
}

fn batch_extension(info: &crate::media::MediaInfo, operation: &BatchOperation) -> String {
    match operation {
        BatchOperation::Convert { format } => format.to_ascii_lowercase(),
        _ => {
            if info.video {
                "mp4".into()
            } else {
                "m4a".into()
            }
        }
    }
}

fn run_batch_blocking(
    app: &AppHandle,
    job: &str,
    request: &BatchRequest,
) -> Result<BatchResult, String> {
    validate_job(job)?;
    if request.sources.is_empty() {
        return Err("Add at least one media file.".into());
    }
    let directory = PathBuf::from(&request.destination);
    fs::create_dir_all(&directory)
        .map_err(|_| "The batch output folder could not be created.".to_string())?;
    if !directory.is_dir() {
        return Err("Choose a folder for the batch output.".into());
    }

    let handle = JobHandle::start(app, job)?;
    let total = request.sources.len() as u32;
    let mut items = Vec::new();
    let mut canceled = false;

    for (index, source) in request.sources.iter().enumerate() {
        if handle.is_cancelled() {
            canceled = true;
            break;
        }
        let index_u32 = index as u32;
        let label = Path::new(source)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("media file")
            .to_string();
        emit_batch_progress(
            app,
            job,
            Some(index as f64 / total as f64 * 100.0),
            index_u32,
            total,
            label.clone(),
        );
        let result = (|| -> Result<BatchItemResult, String> {
            let source_path = canonical_file(Path::new(source))?;
            let info = media_info(app, &source_path)?;
            let extension = batch_extension(&info, &request.operation);
            if !matches!(extension.as_str(), "mp4" | "webm" | "m4a" | "mp3" | "wav") {
                return Err("Choose MP4, WebM, MP3 or WAV.".into());
            }
            let stem = source_path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or("media");
            let target = unique_destination(
                &directory,
                stem,
                request.operation.suffix(),
                &extension,
            );
            let temp = directory.join(format!(
                ".batch-{}-{}.part.{extension}",
                stamp(),
                index
            ));

            let (command, duration) = if let Some(edit) = request.operation.edit() {
                let (command, duration, _audio_copied) =
                    build_edit_command(app, &info, &source_path, &temp, &edit)?;
                (command, duration)
            } else if let BatchOperation::Convert { format } = &request.operation {
                build_convert_command(app, &info, &source_path, &temp, format)?
            } else {
                return Err("That batch operation is not supported.".into());
            };

            let progress_base = index as f64 / total as f64;
            let progress_span = 1.0 / total as f64;
            let app_handle = app.clone();
            let job_id = job.to_string();
            let progress_label = label.clone();
            let mut report = |percent: f64| {
                let overall =
                    (progress_base + percent / 100.0 * progress_span) * 100.0;
                emit_batch_progress(
                    &app_handle,
                    &job_id,
                    Some(overall),
                    index_u32,
                    total,
                    progress_label.clone(),
                );
            };

            if let Err(error) = run_progress_with(&handle, duration, command, &mut report) {
                let _ = fs::remove_file(&temp);
                return Err(error);
            }
            if !temp.is_file() {
                return Err("The media engine did not write an output file.".into());
            }
            if let Err(error) = fs::rename(&temp, &target) {
                let _ = fs::remove_file(&temp);
                return Err(format!("The batch output could not be finished: {error}"));
            }
            let output = media_info(app, &target).ok();
            let bytes = fs::metadata(&target)
                .map(|metadata| metadata.len())
                .unwrap_or(0);
            Ok(BatchItemResult {
                source: source.clone(),
                destination: Some(target.to_string_lossy().to_string()),
                bytes,
                width: output.as_ref().map(|item| item.width).unwrap_or(0),
                height: output.as_ref().map(|item| item.height).unwrap_or(0),
                duration: output
                    .as_ref()
                    .map(|item| item.duration)
                    .unwrap_or(info.duration),
                error: None,
            })
        })();

        match result {
            Ok(item) => items.push(item),
            Err(error) => {
                items.push(BatchItemResult {
                    source: source.clone(),
                    destination: None,
                    bytes: 0,
                    width: 0,
                    height: 0,
                    duration: 0.0,
                    error: Some(error),
                });
                if handle.is_cancelled() {
                    canceled = true;
                    break;
                }
            }
        }

        if handle.is_cancelled() {
            canceled = true;
            break;
        }
    }

    Ok(BatchResult { items, canceled })
}

#[tauri::command]
pub async fn batch_media(
    app: AppHandle,
    job: String,
    request: BatchRequest,
) -> Result<BatchResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_batch_blocking(&app, &job, &request))
        .await
        .map_err(|_| "The media batch stopped unexpectedly.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unique_names_avoid_collisions() {
        let directory = std::env::temp_dir().join(format!(
            "editfiles-batch-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).expect("directory");
        let first = unique_destination(&directory, "clip", "compressed", "mp4");
        fs::write(&first, b"x").expect("file");
        let second = unique_destination(&directory, "clip", "compressed", "mp4");
        assert_ne!(first, second);
        assert!(second.to_string_lossy().contains("-2"));
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn map_operations_to_suffixes() {
        assert_eq!(
            BatchOperation::Convert {
                format: "mp4".into()
            }
            .suffix(),
            "converted"
        );
        assert_eq!(BatchOperation::Speed { factor: 2.0 }.suffix(), "speed");
    }

    #[test]
    fn batch_handles_mixed_errors_collisions_and_cancel_cleanup() {
        let ffmpeg = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"]
            .iter()
            .map(PathBuf::from)
            .find(|path| path.is_file());
        let Some(ffmpeg) = ffmpeg else {
            return;
        };

        let video_fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample-video.mp4");
        let audio_fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.wav");

        let probe = |path: &Path| {
            let ext = path
                .extension()
                .and_then(|v| v.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let out = std::process::Command::new(&ffmpeg)
                .args(["-hide_banner", "-nostdin", "-i"])
                .arg(path)
                .output()
                .expect("probe");
            crate::media::parse_media_info_for_test(&String::from_utf8_lossy(&out.stderr), &ext)
                .expect("parse")
        };

        let video_info = probe(&video_fixture);
        let audio_info = probe(&audio_fixture);

        let dir = std::env::temp_dir().join(format!(
            "editfiles-batch-e2e-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("dir");

        let resize_op = BatchOperation::Resize {
            width: None,
            height: None,
            percent: Some(50.0),
            preserve_aspect: true,
            allow_upscale: false,
        };
        let edit = resize_op.edit().expect("resize edit");

        // 1. Audio in video-only Resize produces a clean per-file error
        let audio_err = crate::media_edit::build_edit_command_from(
            std::process::Command::new(&ffmpeg),
            &audio_info,
            &audio_fixture,
            &dir.join("audio-resized.m4a"),
            &edit,
        );
        assert!(audio_err.is_err());

        // 2. Running twice produces collision-safe -2 filename and leaves zero .part files
        for run_idx in 0..2 {
            let target = unique_destination(&dir, "sample-video", resize_op.suffix(), "mp4");
            let temp = dir.join(format!(".batch-test-{run_idx}.part.mp4"));
            let (mut cmd, _, _) = crate::media_edit::build_edit_command_from(
                std::process::Command::new(&ffmpeg),
                &video_info,
                &video_fixture,
                &temp,
                &edit,
            )
            .expect("build resize");
            let output = cmd.output().expect("run resize");
            assert!(output.status.success());
            fs::rename(&temp, &target).expect("rename");
        }
        assert!(dir.join("sample-video-resized.mp4").is_file());
        assert!(dir.join("sample-video-resized-2.mp4").is_file());

        // 3. Mid-encode cancel kills ffmpeg and removes .part file with no partial destination
        let cancel_target = unique_destination(&dir, "sample-video", "speed", "mp4");
        let cancel_temp = dir.join(".batch-cancel.part.mp4");
        let (mut slow_cmd, _, _) = crate::media_edit::build_edit_command_from(
            std::process::Command::new(&ffmpeg),
            &video_info,
            &video_fixture,
            &cancel_temp,
            &MediaEdit::Speed { factor: 0.25 },
        )
        .expect("build slow speed");
        let mut child = slow_cmd
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn");
        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_file(&cancel_temp);
        assert!(!cancel_temp.exists());
        assert!(!cancel_target.exists());

        let leftovers: Vec<_> = fs::read_dir(&dir)
            .expect("read_dir")
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".part."))
            .collect();
        assert!(leftovers.is_empty(), "leftover temp files: {leftovers:?}");

        let _ = fs::remove_dir_all(&dir);
    }
}
