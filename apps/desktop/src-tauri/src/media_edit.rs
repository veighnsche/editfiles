use crate::files::canonical_file;
use crate::media::{engine_command, media_info, MediaInfo};
use crate::media_jobs::{run_progress_job, validate_job};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

static ACTIVE_SESSIONS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn active_sessions() -> &'static Mutex<HashSet<String>> {
    ACTIVE_SESSIONS.get_or_init(|| Mutex::new(HashSet::new()))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum MediaEdit {
    Crop {
        x: u32,
        y: u32,
        width: u32,
        height: u32,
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
    Compress {
        quality: String,
        max_height: Option<u32>,
        audio_bitrate: Option<u32>,
    },
    /// Drop every audio track; H.264/HEVC video is copied untouched.
    RemoveAudio,
}

impl MediaEdit {
    pub(crate) fn stage(&self) -> &'static str {
        match self {
            MediaEdit::Crop { .. } => "crop",
            MediaEdit::Resize { .. } => "resize",
            MediaEdit::Rotate { .. } => "rotate",
            MediaEdit::Speed { .. } => "speed",
            MediaEdit::Compress { .. } => "compress",
            MediaEdit::RemoveAudio => "remove-audio",
        }
    }

    pub(crate) fn label(&self) -> &'static str {
        match self {
            MediaEdit::Crop { .. } => "crop",
            MediaEdit::Resize { .. } => "resize",
            MediaEdit::Rotate { .. } => "rotate",
            MediaEdit::Speed { .. } => "speed",
            MediaEdit::Compress { .. } => "compress",
            MediaEdit::RemoveAudio => "remove audio",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaEditResult {
    pub path: String,
    pub bytes: u64,
    pub info: MediaInfo,
    pub audio_copied: bool,
}

fn validate_session(session: &str) -> Result<(), String> {
    if session.is_empty()
        || session.len() > 64
        || !session
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_')
    {
        return Err("The media session identifier is invalid.".into());
    }
    Ok(())
}

fn working_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|directory| directory.join("media-working"))
        .map_err(|_| "The media working-copy cache is unavailable.".to_string())
}

fn session_directory(app: &AppHandle, session: &str) -> Result<PathBuf, String> {
    validate_session(session)?;
    Ok(working_root(app)?.join(session))
}

fn stamp() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0)
}

fn output_paths(
    directory: &Path,
    info: &MediaInfo,
    kind: &str,
    stamp: u128,
) -> (PathBuf, PathBuf) {
    let extension = if info.video { "mp4" } else { "m4a" };
    let target = directory.join(format!("{stamp}-{kind}.{extension}"));
    let temp = directory.join(format!(".{stamp}-{kind}.part.{extension}"));
    (target, temp)
}

fn even_floor(value: u32) -> u32 {
    value - (value % 2)
}

fn even_round(value: f64) -> u32 {
    let rounded = (value.round() as u32).max(2);
    rounded - (rounded % 2)
}

fn copyable_audio(info: &MediaInfo) -> bool {
    info.audio && info.audio_codec.eq_ignore_ascii_case("aac")
}

fn atempo_chain(factor: f64) -> String {
    let mut remaining = factor;
    let mut parts = Vec::new();
    while remaining < 0.5 {
        parts.push("atempo=0.5".to_string());
        remaining /= 0.5;
    }
    while remaining > 2.0 {
        parts.push("atempo=2.0".to_string());
        remaining /= 2.0;
    }
    parts.push(format!("atempo={remaining:.6}"));
    parts.join(",")
}

fn resize_dimensions(
    info: &MediaInfo,
    width: Option<u32>,
    height: Option<u32>,
    percent: Option<f64>,
    preserve_aspect: bool,
    allow_upscale: bool,
) -> Result<(u32, u32), String> {
    if !info.video || info.width == 0 || info.height == 0 {
        return Err("Resize is for video files with known dimensions.".into());
    }
    let source_width = info.width as f64;
    let source_height = info.height as f64;

    let (mut target_width, mut target_height) = if let Some(percent) = percent {
        if !percent.is_finite() || percent <= 0.0 || percent > 1000.0 {
            return Err("Choose a resize percentage between 1 and 1000.".into());
        }
        let mut factor = percent / 100.0;
        if !allow_upscale {
            factor = factor.min(1.0);
        }
        (source_width * factor, source_height * factor)
    } else if let (Some(width), Some(height)) = (width, height) {
        if preserve_aspect {
            let mut factor = (width as f64 / source_width).min(height as f64 / source_height);
            if !allow_upscale {
                factor = factor.min(1.0);
            }
            (source_width * factor, source_height * factor)
        } else {
            (width as f64, height as f64)
        }
    } else if let Some(width) = width {
        let factor = width as f64 / source_width;
        (width as f64, source_height * factor)
    } else if let Some(height) = height {
        let factor = height as f64 / source_height;
        (source_width * factor, height as f64)
    } else {
        return Err("Choose a width, height or percentage.".into());
    };

    if !allow_upscale {
        target_width = target_width.min(source_width);
        target_height = target_height.min(source_height);
    }

    let target_width = even_round(target_width);
    let target_height = even_round(target_height);
    if target_width < 2 || target_height < 2 {
        return Err("The target size is too small.".into());
    }
    Ok((target_width, target_height))
}

fn compress_settings(
    quality: &str,
    audio_bitrate: Option<u32>,
) -> Result<(&'static str, u32), String> {
    let (crf, default_bitrate) = match quality {
        "smaller" => ("28", 128),
        "balanced" => ("23", 160),
        // "better" is the value the app sends (TrimQuality); "best" is kept for older callers.
        "better" | "best" => ("18", 192),
        _ => return Err("Choose Smaller, Balanced or Best.".into()),
    };
    let bitrate = audio_bitrate.unwrap_or(default_bitrate);
    if !(64..=320).contains(&bitrate) {
        return Err("Choose an audio bitrate between 64 and 320 kbps.".into());
    }
    Ok((crf, bitrate))
}

pub(crate) fn build_edit_command(
    app: &AppHandle,
    info: &MediaInfo,
    source: &Path,
    destination: &Path,
    edit: &MediaEdit,
) -> Result<(Command, f64, bool), String> {
    let command = engine_command(app, "ffmpeg")?;
    build_edit_command_from(command, info, source, destination, edit)
}

pub(crate) fn build_edit_command_from(
    mut command: Command,
    info: &MediaInfo,
    source: &Path,
    destination: &Path,
    edit: &MediaEdit,
) -> Result<(Command, f64, bool), String> {
    command
        .args([
            "-y",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
        ])
        .arg(source);

    if let MediaEdit::RemoveAudio = edit {
        if !info.video {
            return Err("Remove audio is for video files.".into());
        }
        if !info.audio {
            return Err("This video has no audio to remove.".into());
        }
        command.args(["-map", "0:v:0", "-an"]);
        let codec = info.video_codec.to_ascii_lowercase();
        if codec == "h264" || codec == "hevc" {
            command.args(["-c:v", "copy"]);
        } else {
            command.args(["-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p"]);
        }
        command.args(["-movflags", "+faststart", "-sn", "-dn", "-progress", "pipe:1", "-nostats"]);
        command.arg(destination);
        return Ok((command, info.duration, false));
    }

    let mut video_filters: Vec<String> = Vec::new();
    let mut audio_filters: Vec<String> = Vec::new();
    let mut duration = info.duration;
    let mut crf = "16".to_string();
    let mut audio_bitrate = 192_u32;
    let mut audio_copy = false;
    let mut variable_frame_rate = false;

    match edit {
        MediaEdit::Crop {
            x,
            y,
            width,
            height,
        } => {
            if !info.video {
                return Err("Crop is for video files.".into());
            }
            if info.width == 0 || info.height == 0 {
                return Err("The video dimensions could not be read.".into());
            }
            let x = even_floor(*x);
            let y = even_floor(*y);
            let width = even_floor(*width).max(2);
            let height = even_floor(*height).max(2);
            if width < 2 || height < 2 || x + width > info.width || y + height > info.height {
                return Err("The crop rectangle is outside the frame.".into());
            }
            video_filters.push(format!("crop={width}:{height}:{x}:{y}"));
            audio_copy = copyable_audio(info);
        }
        MediaEdit::Resize {
            width,
            height,
            percent,
            preserve_aspect,
            allow_upscale,
        } => {
            let (target_width, target_height) = resize_dimensions(
                info,
                *width,
                *height,
                *percent,
                *preserve_aspect,
                *allow_upscale,
            )?;
            video_filters.push(format!(
                "scale={target_width}:{target_height}:flags=lanczos"
            ));
            audio_copy = copyable_audio(info);
        }
        MediaEdit::Rotate {
            quarter_turns,
            flip_horizontal,
            flip_vertical,
        } => {
            if !info.video {
                return Err("Rotate is for video files.".into());
            }
            match quarter_turns {
                0 => {}
                1 => video_filters.push("transpose=clock".into()),
                2 => {
                    video_filters.push("hflip".into());
                    video_filters.push("vflip".into());
                }
                3 => video_filters.push("transpose=cclock".into()),
                _ => return Err("Choose a 90°, 180° or 270° rotation.".into()),
            }
            if *flip_horizontal {
                video_filters.push("hflip".into());
            }
            if *flip_vertical {
                video_filters.push("vflip".into());
            }
            if video_filters.is_empty() {
                return Err("Choose a rotation or flip.".into());
            }
            video_filters.push("setsar=1".into());
            audio_copy = copyable_audio(info);
        }
        MediaEdit::Speed { factor } => {
            if !factor.is_finite() || *factor < 0.25 || *factor > 4.0 {
                return Err("Choose a speed between 0.25× and 4×.".into());
            }
            if info.video {
                video_filters.push(format!("setpts=PTS/{factor:.6}"));
            }
            if info.audio {
                audio_filters.push(atempo_chain(*factor));
                audio_bitrate = 192;
            }
            variable_frame_rate = info.video;
            duration = info.duration / factor;
        }
        MediaEdit::Compress {
            quality,
            max_height,
            audio_bitrate: requested_bitrate,
        } => {
            let (quality_crf, bitrate) = compress_settings(quality, *requested_bitrate)?;
            crf = quality_crf.to_string();
            audio_bitrate = bitrate;
            if let Some(max_height) = max_height {
                if !matches!(max_height, 480 | 720 | 1080) {
                    return Err("Choose a 480p, 720p or 1080p maximum height.".into());
                }
                if info.video && info.height > *max_height {
                    video_filters.push(format!(
                        "scale=w=-2:h={max_height}:flags=lanczos"
                    ));
                }
            }
        }
        MediaEdit::RemoveAudio => unreachable!("handled above"),
    }

    let needs_even_guard = info.video
        && (info.width % 2 != 0 || info.height % 2 != 0)
        && !matches!(edit, MediaEdit::Crop { .. } | MediaEdit::Resize { .. })
        && !video_filters.iter().any(|filter| filter.starts_with("scale="));
    if needs_even_guard {
        video_filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2".into());
    }

    if !video_filters.is_empty() {
        command.args(["-vf", &video_filters.join(",")]);
    }
    if !audio_filters.is_empty() {
        command.args(["-af", &audio_filters.join(",")]);
    }

    if info.video {
        command.args(["-map", "0:v:0", "-map", "0:a:0?"]);
        command.args([
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            &crf,
            "-pix_fmt",
            "yuv420p",
            "-metadata:s:v:0",
            "rotate=0",
        ]);
    } else {
        command.args(["-map", "0:a:0", "-vn"]);
    }

    if info.audio {
        if audio_copy {
            command.args(["-c:a", "copy"]);
        } else {
            command.args(["-c:a", "aac", "-b:a", &format!("{audio_bitrate}k")]);
        }
    } else {
        command.arg("-an");
    }

    command.args(["-movflags", "+faststart"]);
    if variable_frame_rate {
        command.args(["-fps_mode", "vfr"]);
    }
    command.args(["-sn", "-dn", "-progress", "pipe:1", "-nostats"]);
    command.arg(destination);
    Ok((command, duration, audio_copy))
}

pub(crate) fn build_convert_command(
    app: &AppHandle,
    info: &MediaInfo,
    source: &Path,
    destination: &Path,
    format: &str,
) -> Result<(Command, f64), String> {
    let mut command = engine_command(app, "ffmpeg")?;
    command
        .args([
            "-y",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
        ])
        .arg(source);

    if info.video {
        match format {
            "mp4" => {
                command.args([
                    "-map",
                    "0:v:0",
                    "-map",
                    "0:a:0?",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "medium",
                    "-crf",
                    "20",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "160k",
                    "-movflags",
                    "+faststart",
                    "-metadata:s:v:0",
                    "rotate=0",
                ]);
            }
            "webm" => {
                command.args([
                    "-map",
                    "0:v:0",
                    "-map",
                    "0:a:0?",
                    "-c:v",
                    "libvpx-vp9",
                    "-crf",
                    "30",
                    "-b:v",
                    "0",
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "128k",
                ]);
            }
            _ => return Err("Choose MP4 or WebM for a video file.".into()),
        }
    } else {
        match format {
            "mp3" => {
                command.args([
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-c:a",
                    "libmp3lame",
                    "-q:a",
                    "2",
                ]);
            }
            "wav" => {
                command.args(["-map", "0:a:0", "-vn", "-c:a", "pcm_s16le"]);
            }
            _ => return Err("Choose MP3 or WAV for an audio file.".into()),
        }
    }

    command.args(["-sn", "-dn", "-progress", "pipe:1", "-nostats"]);
    command.arg(destination);
    Ok((command, info.duration))
}

fn apply_edit_blocking(
    app: &AppHandle,
    job: &str,
    session: &str,
    source: &str,
    edit: &MediaEdit,
) -> Result<MediaEditResult, String> {
    validate_job(job)?;
    validate_session(session)?;
    let source_path = canonical_file(Path::new(source))?;
    let info = media_info(app, &source_path)?;
    let directory = session_directory(app, session)?;
    fs::create_dir_all(&directory)
        .map_err(|_| "The media working-copy cache could not be created.".to_string())?;
    if let Ok(mut sessions) = active_sessions().lock() {
        sessions.insert(session.to_string());
    }

    let (target, temp) = output_paths(&directory, &info, edit.label(), stamp());
    let (command, duration, audio_copied) =
        build_edit_command(app, &info, &source_path, &temp, edit)?;

    if let Err(error) = run_progress_job(app, job, edit.stage(), duration, command) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

    if !temp.is_file() {
        return Err("The media engine did not write a working copy.".into());
    }
    if let Err(error) = fs::rename(&temp, &target) {
        let _ = fs::remove_file(&temp);
        return Err(format!("The working copy could not be finished: {error}"));
    }

    let output_info = match media_info(app, &target) {
        Ok(info) => info,
        Err(error) => {
            let _ = fs::remove_file(&target);
            return Err(error);
        }
    };

    Ok(MediaEditResult {
        path: target.to_string_lossy().to_string(),
        bytes: output_info.bytes,
        info: output_info,
        audio_copied,
    })
}

#[tauri::command]
pub async fn media_apply_edit(
    app: AppHandle,
    job: String,
    session: String,
    source: String,
    edit: MediaEdit,
) -> Result<MediaEditResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        apply_edit_blocking(&app, &job, &session, &source, &edit)
    })
    .await
    .map_err(|_| "The media edit stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn clear_media_session(app: AppHandle, session: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = session_directory(&app, &session)?;
        if let Ok(mut sessions) = active_sessions().lock() {
            sessions.remove(&session);
        }
        if directory.is_dir() {
            fs::remove_dir_all(&directory)
                .map_err(|_| "The media working copies could not be cleared.".to_string())?;
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|_| "The media session cleanup stopped unexpectedly.".to_string())?
}

pub(crate) fn clear_active_sessions(app: &AppHandle) {
    let sessions: Vec<String> = active_sessions()
        .lock()
        .map(|mut set| set.drain().collect())
        .unwrap_or_default();
    for session in sessions {
        if let Ok(directory) = session_directory(app, &session) {
            if directory.is_dir() {
                let _ = fs::remove_dir_all(&directory);
            }
        }
    }
}

pub(crate) fn prune_working_cache(app: &AppHandle) {
    let Ok(root) = working_root(app) else {
        return;
    };
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|time| now.duration_since(time).ok())
            .map(|age| age.as_secs() > 24 * 60 * 60)
            .unwrap_or(false);
        if old {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(width: u32, height: u32, audio: bool) -> MediaInfo {
        MediaInfo {
            duration: 10.0,
            start: 0.0,
            bytes: 100,
            rotation: 0,
            format: "MP4".into(),
            container: "MP4".into(),
            detail: String::new(),
            width,
            height,
            audio,
            video: true,
            fps: 25.0,
            frames: 250,
            video_codec: "h264".into(),
            audio_codec: if audio { "aac".into() } else { String::new() },
            audio_channels: 2,
            audio_rate: 44100,
        }
    }

    #[test]
    fn computes_even_resize_dimensions_without_upscaling() {
        let source = info(1200, 800, true);
        assert_eq!(
            resize_dimensions(&source, Some(600), Some(400), None, true, false).unwrap(),
            (600, 400)
        );
        assert_eq!(
            resize_dimensions(&source, Some(2400), None, None, true, false).unwrap(),
            (1200, 800)
        );
        assert_eq!(
            resize_dimensions(&source, None, None, Some(50.0), true, false).unwrap(),
            (600, 400)
        );
    }

    #[test]
    fn builds_atempo_chains_for_slow_and_fast_audio() {
        assert_eq!(atempo_chain(1.0), "atempo=1.000000");
        assert_eq!(atempo_chain(0.25), "atempo=0.5,atempo=0.500000");
        assert_eq!(atempo_chain(4.0), "atempo=2.0,atempo=2.000000");
    }

    #[test]
    fn validates_compress_quality_and_bitrate() {
        assert_eq!(compress_settings("smaller", None).unwrap(), ("28", 128));
        assert_eq!(compress_settings("better", Some(256)).unwrap(), ("18", 256));
        assert_eq!(compress_settings("best", None).unwrap(), ("18", 192));
        assert!(compress_settings("tiny", None).is_err());
        assert!(compress_settings("balanced", Some(20)).is_err());
    }

    #[test]
    fn rejects_bad_session_ids() {
        assert!(validate_session("abc-123_ok").is_ok());
        assert!(validate_session("../escape").is_err());
        assert!(validate_session("").is_err());
    }

    fn ffmpeg_for_test() -> Option<PathBuf> {
        for candidate in [
            "/opt/homebrew/bin/ffmpeg",
            "/usr/local/bin/ffmpeg",
            "/usr/bin/ffmpeg",
        ] {
            let path = PathBuf::from(candidate);
            if path.is_file() {
                return Some(path);
            }
        }
        None
    }

    #[test]
    fn verifies_speed_factors_and_reports_actual_durations() {
        let Some(ffmpeg) = ffmpeg_for_test() else {
            return;
        };
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample-video.mp4");
        let probe_raw = Command::new(&ffmpeg)
            .args(["-hide_banner", "-nostdin", "-i"])
            .arg(&fixture)
            .output()
            .expect("probe");
        let source_info = crate::media::parse_media_info_for_test(
            &String::from_utf8_lossy(&probe_raw.stderr),
            "mp4",
        )
        .expect("parse source");

        let dir = std::env::temp_dir().join(format!(
            "editfiles-speed-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("dir");

        for factor in [0.25_f64, 0.5, 2.0, 4.0] {
            let out = dir.join(format!("speed-{factor}.mp4"));
            let (mut cmd, expected_duration, _) = build_edit_command_from(
                Command::new(&ffmpeg),
                &source_info,
                &fixture,
                &out,
                &MediaEdit::Speed { factor },
            )
            .expect("build speed cmd");
            let status = cmd.output().expect("run ffmpeg speed");
            assert!(
                status.status.success(),
                "speed {factor}x failed: {}",
                String::from_utf8_lossy(&status.stderr)
            );
            let out_probe = Command::new(&ffmpeg)
                .args(["-hide_banner", "-nostdin", "-i"])
                .arg(&out)
                .output()
                .expect("probe out");
            let out_info = crate::media::parse_media_info_for_test(
                &String::from_utf8_lossy(&out_probe.stderr),
                "mp4",
            )
            .expect("parse out");
            assert!(
                out_info.duration > 0.0,
                "speed {factor}x produced zero duration"
            );
            // Frame boundaries can shift duration slightly from exact fraction.
            let tolerance = (expected_duration * 0.35).max(0.25);
            assert!(
                (out_info.duration - expected_duration).abs() <= tolerance,
                "speed {factor}x: expected ~{expected_duration:.2}s, got {:.2}s",
                out_info.duration
            );
        }

        if source_info.video && source_info.audio {
            let out = dir.join("no-audio.mp4");
            let (mut cmd, _, _) = build_edit_command_from(
                Command::new(&ffmpeg),
                &source_info,
                &fixture,
                &out,
                &MediaEdit::RemoveAudio,
            )
            .expect("build remove-audio cmd");
            let status = cmd.output().expect("run ffmpeg remove audio");
            assert!(status.status.success(), "{}", String::from_utf8_lossy(&status.stderr));
            let probe = Command::new(&ffmpeg).args(["-hide_banner", "-nostdin", "-i"]).arg(&out).output().expect("probe");
            let info = crate::media::parse_media_info_for_test(&String::from_utf8_lossy(&probe.stderr), "mp4").expect("parse");
            assert!(info.video && !info.audio, "remove audio left an audio track");
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
