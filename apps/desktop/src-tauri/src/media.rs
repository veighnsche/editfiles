use crate::files::{canonical_file, finish_atomic, refuse_same_path, temp_sibling_with_ext};
use crate::limits;
use crate::media_jobs::{
    emit_progress, run_progress_job, run_progress_with, validate_job, JobHandle,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub duration: f64,
    pub start: f64,
    pub bytes: u64,
    pub rotation: i32,
    pub format: String,
    pub container: String,
    pub detail: String,
    pub width: u32,
    pub height: u32,
    pub audio: bool,
    pub video: bool,
    pub fps: f64,
    pub frames: u64,
    pub video_codec: String,
    pub audio_codec: String,
    pub audio_channels: u32,
    pub audio_rate: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaResult {
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimResult {
    pub path: String,
    pub bytes: u64,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimRequest {
    pub source: String,
    pub destination: String,
    pub start: f64,
    pub end: f64,
    pub mode: String,
    pub format: String,
    pub height: Option<u32>,
    pub quality: String,
    pub audio: String,
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn container_label(extension: &str, demuxer: &str) -> String {
    match extension {
        "mp4" => "MP4".to_string(),
        "m4v" => "M4V".to_string(),
        "mov" => "MOV".to_string(),
        "webm" => "WebM".to_string(),
        "mkv" => "Matroska".to_string(),
        "avi" => "AVI".to_string(),
        "wmv" => "WMV".to_string(),
        "flv" => "FLV".to_string(),
        "mpeg" | "mpg" => "MPEG".to_string(),
        "mp3" => "MP3".to_string(),
        "wav" => "WAV".to_string(),
        "m4a" => "M4A".to_string(),
        "aac" => "AAC".to_string(),
        "ogg" => "Ogg".to_string(),
        "opus" => "Opus".to_string(),
        "flac" => "FLAC".to_string(),
        "aiff" => "AIFF".to_string(),
        "wma" => "WMA".to_string(),
        _ => {
            if demuxer.is_empty() {
                extension.to_uppercase()
            } else {
                demuxer.to_uppercase()
            }
        }
    }
}

pub(crate) fn tool_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    {
        let environment_key = format!("EDITFILES_{}", name.to_ascii_uppercase());
        if let Ok(value) = std::env::var(&environment_key) {
            return Ok(PathBuf::from(value));
        }
    }

    if let Ok(directory) = app.path().resource_dir() {
        for candidate in [
            directory.join(name),
            directory.join("bin").join(name),
            directory.join(format!("{name}.exe")),
            directory.join("bin").join(format!("{name}.exe")),
        ] {
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    #[cfg(debug_assertions)]
    {
        for candidate in [
            format!("/opt/homebrew/bin/{name}"),
            format!("/usr/local/bin/{name}"),
            format!("/usr/bin/{name}"),
        ] {
            let path = PathBuf::from(&candidate);
            if path.is_file() {
                return Ok(path);
            }
        }

        return Ok(PathBuf::from(name));
    }

    #[cfg(not(debug_assertions))]
    Err(format!("The bundled {name} engine is missing from this installation."))
}

pub(crate) fn engine_command(app: &AppHandle, name: &str) -> Result<Command, String> {
    let tool = tool_path(app, name)?;
    #[allow(unused_mut)]
    let mut command = Command::new(tool);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(command)
}

fn command_output(app: &AppHandle, name: &str, arguments: &[String]) -> Result<Vec<u8>, String> {
    let mut command = engine_command(app, name)?;
    if name == "ffmpeg" {
        command.arg("-nostdin");
    }
    let output = command
        .args(arguments)
        .output()
        .map_err(|_| format!("{name} is not available on this computer."))?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        let message = error
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("the engine returned an error");
        return Err(format!("{name}: {message}"));
    }
    Ok(output.stdout)
}

fn run_engine(app: &AppHandle, name: &str, mut arguments: Vec<String>) -> Result<(), String> {
    if name == "ffmpeg" {
        arguments.insert(0, "-hide_banner".into());
        arguments.insert(1, "-loglevel".into());
        arguments.insert(2, "error".into());
    }
    command_output(app, name, &arguments).map(|_| ())
}

fn file_bytes(path: &Path) -> Result<u64, String> {
    std::fs::metadata(path)
        .map_err(|_| "The output size could not be read.".to_string())
        .map(|metadata| metadata.len())
}

fn check_destination(source: &Path, destination: &Path) -> Result<(), String> {
    refuse_same_path(source, destination)
}

fn probe_text(app: &AppHandle, path: &Path) -> Result<String, String> {
    let mut command = engine_command(app, "ffmpeg")?;
    let output = command
        .arg("-hide_banner")
        .arg("-nostdin")
        .arg("-i")
        .arg(path)
        .output()
        .map_err(|_| "The ffmpeg engine is not available on this computer.".to_string())?;
    let text = String::from_utf8_lossy(&output.stderr).to_string();
    if !text.contains("Input #0,") {
        let message = text
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("the engine returned an error");
        return Err(format!("ffmpeg: {message}"));
    }
    Ok(text)
}

fn parse_clock(value: &str) -> f64 {
    let value = value.split(',').next().unwrap_or("").trim();
    let parts: Vec<&str> = value.split(':').collect();
    if parts.len() != 3 {
        return 0.0;
    }
    let hours = parts[0].parse::<f64>().unwrap_or(0.0);
    let minutes = parts[1].parse::<f64>().unwrap_or(0.0);
    let seconds = parts[2].parse::<f64>().unwrap_or(0.0);
    hours * 3600.0 + minutes * 60.0 + seconds
}

fn parse_start_time(value: &str) -> f64 {
    let mut tokens = value
        .split(|character: char| character == ',' || character.is_whitespace())
        .filter(|token| !token.is_empty())
        .peekable();
    while let Some(token) = tokens.next() {
        if token == "start:" {
            if let Some(next) = tokens.peek() {
                return next.parse::<f64>().unwrap_or(0.0);
            }
        }
        if let Some(rest) = token.strip_prefix("start:") {
            if !rest.is_empty() {
                return rest.parse::<f64>().unwrap_or(0.0);
            }
            if let Some(next) = tokens.peek() {
                return next.parse::<f64>().unwrap_or(0.0);
            }
        }
    }
    0.0
}

fn parse_dimensions(line: &str) -> (u32, u32) {
    for token in line.split_whitespace() {
        let token = token.trim_matches(|character: char| {
            !character.is_ascii_alphanumeric() && character != 'x'
        });
        if let Some((width, height)) = token.split_once('x') {
            if let (Ok(width), Ok(height)) = (width.parse::<u32>(), height.parse::<u32>()) {
                if width > 0 && height > 0 {
                    return (width, height);
                }
            }
        }
    }
    (0, 0)
}

fn parse_fps(line: &str) -> f64 {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    for (index, token) in tokens.iter().enumerate() {
        if token.trim_matches(',') == "fps" && index > 0 {
            return tokens[index - 1]
                .trim_matches(',')
                .parse::<f64>()
                .unwrap_or(0.0);
        }
    }
    0.0
}

fn parse_audio_rate(line: &str) -> u32 {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    for (index, token) in tokens.iter().enumerate() {
        if token.trim_matches(',') == "Hz" && index > 0 {
            return tokens[index - 1]
                .trim_matches(',')
                .parse::<u32>()
                .unwrap_or(0);
        }
    }
    0
}

fn parse_audio_channels(line: &str) -> u32 {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    for (index, token) in tokens.iter().enumerate() {
        let token = token.trim_matches(',');
        if token == "mono" {
            return 1;
        }
        if token == "stereo" {
            return 2;
        }
        if token == "channels" && index > 0 {
            return tokens[index - 1]
                .trim_matches(',')
                .parse::<u32>()
                .unwrap_or(0);
        }
    }
    0
}

fn parse_media_info(text: &str, extension: &str) -> Result<MediaInfo, String> {
    let mut duration = 0.0;
    let mut start = 0.0;
    let mut rotation = 0_i32;
    let mut demuxer = String::new();
    let mut audio = false;
    let mut video = false;
    let mut width = 0;
    let mut height = 0;
    let mut fps = 0.0;
    let mut video_codec = String::new();
    let mut audio_codec = String::new();
    let mut audio_channels = 0;
    let mut audio_rate = 0;
    let mut details = Vec::new();

    for line in text.lines() {
        let line = line.trim();
        if let Some(index) = line.find("rotation of ") {
            let rest = &line[index + "rotation of ".len()..];
            if let Some(value) = rest.split_whitespace().next() {
                if let Ok(angle) = value.parse::<f64>() {
                    rotation = (angle.round() as i32).rem_euclid(360);
                }
            }
        }
        if let Some(rest) = line.strip_prefix("Input #0,") {
            if let Some(name) = rest.trim().split(',').next() {
                let name = name.trim();
                if !name.is_empty() {
                    demuxer = name.to_string();
                }
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("Duration:") {
            duration = parse_clock(rest);
            start = parse_start_time(rest);
            continue;
        }
        if !line.starts_with("Stream #") {
            continue;
        }
        if let Some(index) = line.find("Video: ") {
            if !line.contains("attached pic") && !video {
                let rest = &line[index + "Video: ".len()..];
                let codec = rest
                    .split(|character: char| character == ' ' || character == ',' || character == '(')
                    .next()
                    .unwrap_or("")
                    .trim();
                if !codec.is_empty() && codec != "none" {
                    video = true;
                    video_codec = codec.to_string();
                    let (found_width, found_height) = parse_dimensions(rest);
                    if found_width > 0 {
                        width = found_width;
                        height = found_height;
                    }
                    let found_fps = parse_fps(rest);
                    if found_fps > 0.0 {
                        fps = found_fps;
                    }
                    details.push(format!("video: {codec}"));
                }
            }
        } else if let Some(index) = line.find("Audio: ") {
            if !audio {
                let rest = &line[index + "Audio: ".len()..];
                let codec = rest
                    .split(|character: char| character == ' ' || character == ',' || character == '(')
                    .next()
                    .unwrap_or("")
                    .trim();
                if !codec.is_empty() && codec != "none" {
                    audio = true;
                    audio_codec = codec.to_string();
                    let found_rate = parse_audio_rate(rest);
                    if found_rate > 0 {
                        audio_rate = found_rate;
                    }
                    let found_channels = parse_audio_channels(rest);
                    if found_channels > 0 {
                        audio_channels = found_channels;
                    }
                    details.push(format!("audio: {codec}"));
                }
            }
        }
    }

    if !audio && !video {
        return Err("No audio or video streams were found in this file.".into());
    }

    let container = container_label(extension, &demuxer);
    let frames = if duration > 0.0 && fps > 0.0 {
        (duration * fps).round() as u64
    } else {
        0
    };
    if rotation % 180 == 90 {
        std::mem::swap(&mut width, &mut height);
    }

    Ok(MediaInfo {
        duration,
        start,
        bytes: 0,
        rotation,
        format: container.clone(),
        container,
        detail: details.join(" · "),
        width,
        height,
        audio,
        video,
        fps,
        frames,
        video_codec,
        audio_codec,
        audio_channels,
        audio_rate,
    })
}

pub(crate) fn media_info(app: &AppHandle, path: &Path) -> Result<MediaInfo, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);
    let text = probe_text(app, &canonical)?;
    let mut info = parse_media_info(&text, &extension)?;
    info.bytes = std::fs::metadata(&canonical)
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    Ok(info)
}

#[tauri::command]
pub async fn inspect_media(app: AppHandle, path: String) -> Result<MediaInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(canonical) = canonical_file(Path::new(&path)) {
            let _ = app.asset_protocol_scope().allow_file(&canonical);
        }
        media_info(&app, Path::new(&path))
    })
    .await
    .map_err(|_| "Reading the media file stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn trim_media(
    app: AppHandle,
    job: String,
    request: TrimRequest,
) -> Result<TrimResult, String> {
    tauri::async_runtime::spawn_blocking(move || trim_blocking(&app, &job, request))
        .await
        .map_err(|_| "The trim stopped unexpectedly.".to_string())?
}

fn trim_blocking(app: &AppHandle, job: &str, request: TrimRequest) -> Result<TrimResult, String> {
    validate_job(job)?;

    let mode = match request.mode.as_str() {
        "copy" => "copy",
        "accurate" => "accurate",
        _ => return Err("Choose Fast copy or Accurate.".into()),
    };
    let format = match request.format.as_str() {
        "source" => "source",
        "mp4" => "mp4",
        "mov" => "mov",
        "webm" => "webm",
        "m4a" => "m4a",
        "mp3" => "mp3",
        "wav" => "wav",
        _ => return Err("Choose MP4, MOV, WebM, M4A, MP3 or WAV.".into()),
    };
    let quality = match request.quality.as_str() {
        "better" => "better",
        "balanced" => "balanced",
        "smaller" => "smaller",
        _ => return Err("Choose a quality setting.".into()),
    };
    let audio_option = match request.audio.as_str() {
        "keep" => "keep",
        "aac" => "aac",
        "remove" => "remove",
        _ => return Err("Choose an audio setting.".into()),
    };
    if let Some(height) = request.height {
        if !matches!(height, 1080 | 720 | 480) {
            return Err("Choose 1080p, 720p or 480p.".into());
        }
    }

    let source_path = canonical_file(Path::new(&request.source))?;
    let info = media_info(app, &source_path)?;
    if !request.start.is_finite() || !request.end.is_finite() {
        return Err("The trim range is invalid.".into());
    }
    if request.start < 0.0 || request.end <= request.start {
        return Err("The end time must be after the start time.".into());
    }
    if info.duration > 0.0 && request.end > info.duration + 0.5 {
        return Err("The end time is past the end of this file.".into());
    }
    if mode == "copy" && format != "source" {
        return Err("Fast copy keeps the original format. Choose Accurate to convert.".into());
    }
    if mode == "accurate" && format == "source" {
        return Err("Choose an output format for an accurate cut.".into());
    }
    if mode == "copy" && (request.height.is_some() || audio_option != "keep") {
        return Err("Fast copy keeps the original video and audio settings.".into());
    }
    if mode == "accurate" && audio_option == "keep" && info.video {
        return Err("Choose an audio setting for an accurate cut.".into());
    }

    let audio_format = matches!(format, "m4a" | "mp3" | "wav");
    if audio_format && !info.audio {
        return Err("This file has no audio track.".into());
    }
    if !audio_format && !info.video {
        return Err("This file has no video track.".into());
    }

    let destination_path = PathBuf::from(&request.destination);
    check_destination(&source_path, &destination_path)?;
    let expected_extension = if format == "source" {
        extension(&source_path)
    } else {
        format.to_string()
    };
    if expected_extension.is_empty() {
        return Err("The source file has no usable extension.".into());
    }
    if extension(&destination_path) != expected_extension {
        return Err(format!(
            "Choose a .{expected_extension} file for this output format."
        ));
    }

    let temp = temp_output(&destination_path, job, &expected_extension)?;
    let mut command = engine_command(app, "ffmpeg")?;

    command
        .args([
            "-y",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{:.3}", request.start),
            "-i",
        ])
        .arg(&source_path)
        .args(["-t", &format!("{:.3}", request.end - request.start)]);

    if mode == "copy" {
        if info.video {
            command.args(["-map", "0:v:0", "-map", "0:a:0?"]);
        } else {
            command.args(["-map", "0:a:0"]);
        }
        command.args(["-c", "copy", "-avoid_negative_ts", "make_zero"]);
    } else if audio_format {
        command.args(["-map", "0:a:0", "-vn"]);
        match format {
            "m4a" => {
                command.args(["-c:a", "aac", "-b:a", &audio_bitrate(quality)]);
            }
            "mp3" => {
                command.args(["-c:a", "libmp3lame", "-q:a", mp3_quality(quality)]);
            }
            "wav" => {
                command.args(["-c:a", "pcm_s16le"]);
            }
            _ => unreachable!(),
        }
    } else {
        command.args(["-map", "0:v:0", "-map", "0:a:0?"]);
        if let Some(height) = request.height {
            command.args(["-vf", &scale_filter(height)]);
        } else if format != "webm" && (info.width % 2 != 0 || info.height % 2 != 0) {
            command.args(["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]);
        }
        match format {
            "webm" => {
                command.args([
                    "-c:v",
                    "libvpx-vp9",
                    "-crf",
                    vp9_quality(quality),
                    "-b:v",
                    "0",
                    "-row-mt",
                    "1",
                ]);
                if info.audio && audio_option == "aac" {
                    command.args(["-c:a", "libopus", "-b:a", &audio_bitrate(quality)]);
                } else {
                    command.args(["-an"]);
                }
            }
            _ => {
                command.args([
                    "-c:v",
                    "libx264",
                    "-preset",
                    "medium",
                    "-crf",
                    h264_quality(quality),
                    "-pix_fmt",
                    "yuv420p",
                ]);
                if info.audio && audio_option == "aac" {
                    command.args(["-c:a", "aac", "-b:a", &audio_bitrate(quality)]);
                } else {
                    command.args(["-an"]);
                }
                command.args(["-movflags", "+faststart"]);
            }
        }
    }

    command
        .args(["-sn", "-dn", "-progress", "pipe:1", "-nostats"])
        .arg(&temp);

    if let Err(error) = run_progress_job(app, job, "trim", request.end - request.start, command) {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }

    if let Err(error) = std::fs::rename(&temp, &destination_path) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("The trimmed copy could not be finished: {error}"));
    }

    let output_info = media_info(app, &destination_path).ok();
    Ok(TrimResult {
        path: request.destination,
        bytes: file_bytes(&destination_path)?,
        duration: output_info
            .as_ref()
            .map(|item| item.duration)
            .unwrap_or(0.0),
        width: output_info.as_ref().map(|item| item.width).unwrap_or(0),
        height: output_info.as_ref().map(|item| item.height).unwrap_or(0),
    })
}

fn temp_output(destination: &Path, job: &str, extension: &str) -> Result<PathBuf, String> {
    let parent = destination
        .parent()
        .ok_or_else(|| "The output folder is invalid.".to_string())?;
    let stem = destination
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("export");
    Ok(parent.join(format!(".{stem}.editfiles-{job}.{extension}")))
}

fn audio_bitrate(quality: &str) -> String {
    match quality {
        "better" => "192k",
        "smaller" => "128k",
        _ => "160k",
    }
    .to_string()
}

fn h264_quality(quality: &str) -> &'static str {
    match quality {
        "better" => "18",
        "smaller" => "28",
        _ => "23",
    }
}

fn vp9_quality(quality: &str) -> &'static str {
    match quality {
        "better" => "24",
        "smaller" => "36",
        _ => "30",
    }
}

fn mp3_quality(quality: &str) -> &'static str {
    match quality {
        "better" => "0",
        "smaller" => "4",
        _ => "2",
    }
}

fn scale_filter(height: u32) -> String {
    let (width, height) = match height {
        1080 => (1920, 1080),
        720 => (1280, 720),
        480 => (854, 480),
        _ => (1280, 720),
    };
    format!(
        "scale=w=min({width}\\,iw):h=min({height}\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2"
    )
}

/// Input seeking for the In/Out range, placed before `-i` so only the range is read.
fn with_range(mut arguments: Vec<String>, start: Option<f64>, end: Option<f64>) -> Result<Vec<String>, String> {
    let mut range = Vec::new();
    if let Some(start) = start {
        if !start.is_finite() || start < 0.0 {
            return Err("The range start is not valid.".into());
        }
        range.extend(["-ss".to_string(), format!("{start:.3}")]);
    }
    if let Some(end) = end {
        if !end.is_finite() || end <= start.unwrap_or(0.0) {
            return Err("Choose a range longer than zero.".into());
        }
        range.extend(["-to".to_string(), format!("{end:.3}")]);
    }
    if let Some(position) = arguments.iter().position(|value| value == "-i") {
        for (offset, value) in range.into_iter().enumerate() {
            arguments.insert(position + offset, value);
        }
    }
    Ok(arguments)
}

fn extract_audio_blocking(
    app: &AppHandle,
    source: String,
    destination: String,
    start: Option<f64>,
    end: Option<f64>,
) -> Result<MediaResult, String> {
    let source_path = canonical_file(Path::new(&source))?;
    let info = media_info(app, &source_path)?;
    if !info.audio {
        return Err("This file has no audio track to extract.".into());
    }
    let destination_path = PathBuf::from(&destination);
    check_destination(&source_path, &destination_path)?;
    let ext = extension(&destination_path);
    let temp = temp_sibling_with_ext(&destination_path, if ext.is_empty() { "m4a" } else { &ext })?;

    let arguments = with_range(
        vec![
            "-y".into(),
            "-i".into(),
            source_path.to_string_lossy().to_string(),
            "-map".into(),
            "0:a:0".into(),
            "-vn".into(),
            temp.to_string_lossy().to_string(),
        ],
        start,
        end,
    )?;
    if let Err(error) = run_engine(app, "ffmpeg", arguments) {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }

    let bytes = finish_atomic(&temp, &destination_path)?;
    Ok(MediaResult {
        path: destination,
        bytes,
    })
}

#[tauri::command]
pub async fn extract_audio(
    app: AppHandle,
    source: String,
    destination: String,
    start: Option<f64>,
    end: Option<f64>,
) -> Result<MediaResult, String> {
    tauri::async_runtime::spawn_blocking(move || extract_audio_blocking(&app, source, destination, start, end))
        .await
        .map_err(|_| "Audio extraction stopped unexpectedly.".to_string())?
}

fn extract_frame_blocking(
    app: &AppHandle,
    source: String,
    destination: String,
    time: f64,
) -> Result<MediaResult, String> {
    if !time.is_finite() || time < 0.0 {
        return Err("Choose a valid timestamp inside the video.".into());
    }
    let source_path = canonical_file(Path::new(&source))?;
    let info = media_info(app, &source_path)?;
    if !info.video {
        return Err("This file has no video track to capture a frame from.".into());
    }
    let seek_time = if info.duration.is_finite() && info.duration > 0.0 {
        time.min((info.duration - 0.05).max(0.0))
    } else {
        time
    };
    let destination_path = PathBuf::from(&destination);
    check_destination(&source_path, &destination_path)?;
    let ext = extension(&destination_path);
    let temp = temp_sibling_with_ext(&destination_path, if ext.is_empty() { "png" } else { &ext })?;

    if let Err(error) = run_engine(
        app,
        "ffmpeg",
        vec![
            "-y".into(),
            "-ss".into(),
            format!("{seek_time:.3}"),
            "-i".into(),
            source_path.to_string_lossy().to_string(),
            "-map".into(),
            "0:v:0".into(),
            "-frames:v".into(),
            "1".into(),
            temp.to_string_lossy().to_string(),
        ],
    ) {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }

    let temp_size = std::fs::metadata(&temp).map(|m| m.len()).unwrap_or(0);
    if temp_size == 0 {
        let _ = std::fs::remove_file(&temp);
        return Err("No video frame was found at that timestamp.".into());
    }

    let bytes = finish_atomic(&temp, &destination_path)?;
    Ok(MediaResult {
        path: destination,
        bytes,
    })
}

#[tauri::command]
pub async fn extract_frame(
    app: AppHandle,
    source: String,
    destination: String,
    time: f64,
) -> Result<MediaResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        extract_frame_blocking(&app, source, destination, time)
    })
    .await
    .map_err(|_| "Frame extraction stopped unexpectedly.".to_string())?
}

/// How much of the source the conversion has to read: the In/Out range when
/// given, otherwise the whole file. Zero means the duration is unknown.
fn export_seconds(
    info: &MediaInfo,
    start: Option<f64>,
    end: Option<f64>,
) -> Result<f64, String> {
    let start_time = start.unwrap_or(0.0);
    if !start_time.is_finite() || start_time < 0.0 {
        return Err("The range start is not valid.".into());
    }
    let end_time = match end {
        Some(value) => {
            if !value.is_finite() || value <= start_time {
                return Err("Choose a range longer than zero.".into());
            }
            value
        }
        None => info.duration,
    };
    if !end_time.is_finite() || end_time <= start_time {
        return Ok(0.0);
    }
    Ok(end_time - start_time)
}

/// Refuse before ffmpeg starts when the range is past the shared GIF cap.
fn check_gif_duration(seconds: f64) -> Result<(), String> {
    let Some(cap) = limits::operation_limit("media.gif", "native") else {
        return Ok(());
    };
    if seconds > cap as f64 {
        return Err(limits::too_large_for_operation(
            "media.gif",
            "native",
            None,
        ));
    }
    Ok(())
}

/// Map one pass's 0–100 progress onto its share of the whole job.
fn scale_progress(percent: f64, from: f64, to: f64) -> f64 {
    let percent = percent.clamp(0.0, 100.0);
    (from + (to - from) * percent / 100.0).clamp(0.0, 100.0)
}

const GIF_FILTER: &str = "fps=12,scale=640:-1:flags=lanczos";

fn gif_palette_arguments(source: &Path, palette: &Path) -> Vec<String> {
    vec![
        "-y".into(),
        "-i".into(),
        source.to_string_lossy().to_string(),
        "-map".into(),
        "0:v:0".into(),
        "-vf".into(),
        format!("{GIF_FILTER},palettegen"),
        "-frames:v".into(),
        "1".into(),
        palette.to_string_lossy().to_string(),
    ]
}

fn gif_paletteuse_arguments(source: &Path, palette: &Path, destination: &Path) -> Vec<String> {
    vec![
        "-y".into(),
        "-i".into(),
        source.to_string_lossy().to_string(),
        "-i".into(),
        palette.to_string_lossy().to_string(),
        "-lavfi".into(),
        format!("[0:v:0]{GIF_FILTER}[x];[x][1:v]paletteuse"),
        "-loop".into(),
        "0".into(),
        destination.to_string_lossy().to_string(),
    ]
}

/// The single-pass conversion arguments for MP4, WebM, MP3 and WAV. GIF is
/// built by `convert_gif` instead, because it needs a palette file.
fn convert_arguments(
    info: &MediaInfo,
    format: &str,
    source: &Path,
    destination: &Path,
) -> Result<Vec<String>, String> {
    let source_text = source.to_string_lossy().to_string();
    let destination_text = destination.to_string_lossy().to_string();
    let arguments = match format {
        "mp4" => {
            if !info.video {
                return Err("This file has no video track to convert to MP4.".into());
            }
            let mut args = vec![
                "-y".into(),
                "-i".into(),
                source_text,
                "-map".into(),
                "0:v:0".into(),
                "-map".into(),
                "0:a:0?".into(),
                "-vf".into(),
                "scale=trunc(iw/2)*2:trunc(ih/2)*2".into(),
                "-c:v".into(),
                "libx264".into(),
                "-preset".into(),
                "medium".into(),
                "-crf".into(),
                "20".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ];
            if info.audio {
                args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
            } else {
                args.push("-an".into());
            }
            args.extend(["-movflags".into(), "+faststart".into(), destination_text]);
            args
        }
        "webm" => {
            if !info.video {
                return Err("This file has no video track to convert to WebM.".into());
            }
            let mut args = vec![
                "-y".into(),
                "-i".into(),
                source_text,
                "-map".into(),
                "0:v:0".into(),
                "-map".into(),
                "0:a:0?".into(),
                "-c:v".into(),
                "libvpx-vp9".into(),
                "-crf".into(),
                "30".into(),
                "-b:v".into(),
                "0".into(),
                "-row-mt".into(),
                "1".into(),
            ];
            if info.audio {
                args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "128k".into()]);
            } else {
                args.push("-an".into());
            }
            args.push(destination_text);
            args
        }
        "mp3" => {
            if !info.audio {
                return Err("This file has no audio track to convert to MP3.".into());
            }
            vec![
                "-y".into(),
                "-i".into(),
                source_text,
                "-map".into(),
                "0:a:0".into(),
                "-vn".into(),
                "-codec:a".into(),
                "libmp3lame".into(),
                "-q:a".into(),
                "2".into(),
                destination_text,
            ]
        }
        "wav" => {
            if !info.audio {
                return Err("This file has no audio track to convert to WAV.".into());
            }
            vec![
                "-y".into(),
                "-i".into(),
                source_text,
                "-map".into(),
                "0:a:0".into(),
                "-vn".into(),
                "-c:a".into(),
                "pcm_s16le".into(),
                destination_text,
            ]
        }
        _ => return Err("Choose MP4, WebM, MP3, WAV or GIF.".into()),
    };
    Ok(arguments)
}

/// Build a cancellable ffmpeg command: one output, progress on stdout.
fn progress_command(app: &AppHandle, mut arguments: Vec<String>) -> Result<Command, String> {
    if arguments.len() < 2 {
        return Err("The media engine arguments are incomplete.".into());
    }
    let output = arguments.pop().unwrap_or_default();
    let mut command = engine_command(app, "ffmpeg")?;
    command
        .args(["-nostdin", "-hide_banner", "-loglevel", "error"])
        .args(&arguments)
        .args(["-progress", "pipe:1", "-nostats"])
        .arg(output);
    Ok(command)
}

/// Two-pass GIF: `palettegen` writes a PNG next to the destination, then
/// `paletteuse` reads the source and that palette. Both passes share one job,
/// so Cancel stops whichever is running and the caller deletes both temps.
fn convert_gif(
    app: &AppHandle,
    job: &str,
    source_path: &Path,
    destination_path: &Path,
    start: Option<f64>,
    end: Option<f64>,
    seconds: f64,
) -> Result<u64, String> {
    let palette = temp_sibling_with_ext(destination_path, "png")?;
    let temp = temp_sibling_with_ext(destination_path, "gif")?;
    let handle = JobHandle::start(app, job)?;

    let result = (|| -> Result<(), String> {
        let palette_arguments =
            with_range(gif_palette_arguments(source_path, &palette), start, end)?;
        let palette_command = progress_command(app, palette_arguments)?;
        run_progress_with(&handle, seconds, palette_command, |percent| {
            emit_progress(
                app,
                job,
                "gif-palette",
                Some(scale_progress(percent, 0.0, 50.0)),
            );
        })?;

        let use_arguments =
            with_range(gif_paletteuse_arguments(source_path, &palette, &temp), start, end)?;
        let use_command = progress_command(app, use_arguments)?;
        run_progress_with(&handle, seconds, use_command, |percent| {
            emit_progress(app, job, "gif", Some(scale_progress(percent, 50.0, 100.0)));
        })?;
        Ok(())
    })();

    let _ = std::fs::remove_file(&palette);
    if let Err(error) = result {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }
    finish_atomic(&temp, destination_path)
}

fn convert_media_blocking(
    app: &AppHandle,
    job: &str,
    source: String,
    destination: String,
    format: String,
    start: Option<f64>,
    end: Option<f64>,
) -> Result<MediaResult, String> {
    validate_job(job)?;
    let source_path = canonical_file(Path::new(&source))?;
    let info = media_info(app, &source_path)?;
    let destination_path = PathBuf::from(&destination);
    check_destination(&source_path, &destination_path)?;
    let seconds = export_seconds(&info, start, end)?;

    if format == "gif" {
        if !info.video {
            return Err("This file has no video track to convert to GIF.".into());
        }
        check_gif_duration(seconds)?;
        let bytes = convert_gif(
            app,
            job,
            &source_path,
            &destination_path,
            start,
            end,
            seconds,
        )?;
        return Ok(MediaResult {
            path: destination,
            bytes,
        });
    }

    if !matches!(format.as_str(), "mp4" | "webm" | "mp3" | "wav") {
        return Err("Choose MP4, WebM, MP3, WAV or GIF.".into());
    }
    let temp = temp_sibling_with_ext(&destination_path, &format)?;
    let arguments = with_range(
        convert_arguments(&info, &format, &source_path, &temp)?,
        start,
        end,
    )?;
    let command = progress_command(app, arguments)?;

    if let Err(error) = run_progress_job(app, job, "convert", seconds, command) {
        let _ = std::fs::remove_file(&temp);
        return Err(error);
    }
    let bytes = finish_atomic(&temp, &destination_path)?;
    Ok(MediaResult {
        path: destination,
        bytes,
    })
}

#[tauri::command]
pub async fn convert_media(
    app: AppHandle,
    job: String,
    source: String,
    destination: String,
    format: String,
    start: Option<f64>,
    end: Option<f64>,
) -> Result<MediaResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        convert_media_blocking(&app, &job, source, destination, format, start, end)
    })
    .await
    .map_err(|_| "Media conversion stopped unexpectedly.".to_string())?
}

#[allow(dead_code)]
fn media_kind(path: &Path) -> &'static str {
    if ["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "aiff", "wma"]
        .contains(&extension(path).as_str())
    {
        "audio"
    } else {
        "video"
    }
}

#[cfg(test)]
pub(crate) fn parse_media_info_for_test(text: &str, extension: &str) -> Result<MediaInfo, String> {
    parse_media_info(text, extension)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn puts_the_range_before_the_input() {
        let args = super::with_range(
            vec!["-y".into(), "-i".into(), "in.mp4".into(), "out.gif".into()],
            Some(1.5),
            Some(4.0),
        )
        .unwrap();
        assert_eq!(args, ["-y", "-ss", "1.500", "-to", "4.000", "-i", "in.mp4", "out.gif"]);
        assert!(super::with_range(vec!["-i".into()], Some(3.0), Some(2.0)).is_err());
    }

    #[test]
    fn parses_mp4_probe_output() {
        let output = r#"Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'sample.mp4':
  Duration: 00:00:10.00, start: 0.000000, bitrate: 480 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(tv, progressive), 1200x800, 30 fps, 30 tbr, 15360 tbn
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 160 kb/s
"#;
        let info = parse_media_info(output, "mp4").expect("mp4");
        assert_eq!(info.format, "MP4");
        assert_eq!(info.container, "MP4");
        assert_eq!(info.rotation, 0);
        assert_eq!(info.bytes, 0);
        assert!((info.duration - 10.0).abs() < 0.01);
        assert!((info.start - 0.0).abs() < 0.01);
        assert_eq!(info.width, 1200);
        assert_eq!(info.height, 800);
        assert!((info.fps - 30.0).abs() < 0.01);
        assert_eq!(info.frames, 300);
        assert_eq!(info.video_codec, "h264");
        assert_eq!(info.audio_codec, "aac");
        assert_eq!(info.audio_rate, 44100);
        assert_eq!(info.audio_channels, 2);
        assert!(info.audio);
        assert!(info.video);
        assert_eq!(info.detail, "video: h264 · audio: aac");
    }

    #[test]
    fn multi_stream_probe_keeps_first_video_and_audio_stream() {
        let output = r#"Input #0, matroska,webm, from 'multi.mkv':
  Duration: 00:01:00.00, start: 0.000000, bitrate: 2400 kb/s
  Stream #0:0: Video: h264 (High), yuv420p, 1920x1080, 24 fps
  Stream #0:1: Video: mjpeg, yuvj420p, 320x180, 1 fps
  Stream #0:2: Audio: aac, 48000 Hz, stereo, fltp
  Stream #0:3: Audio: mp3, 22050 Hz, mono, fltp
"#;
        let info = parse_media_info(output, "mkv").expect("mkv");
        assert_eq!(info.video_codec, "h264");
        assert_eq!(info.width, 1920);
        assert_eq!(info.height, 1080);
        assert_eq!(info.audio_codec, "aac");
        assert_eq!(info.audio_rate, 48000);
        assert_eq!(info.audio_channels, 2);
    }

    #[test]
    fn parses_wmv_probe_output() {
        let output = r#"Input #0, asf, from 'sample.wmv':
  Duration: 00:00:05.17, start: 0.000000, bitrate: 1189 kb/s
  Stream #0:0: Video: wmv2 (WMV2 / 0x32564D57), yuv420p, 1200x800, 30 fps
  Stream #0:1: Audio: wmav2 (a[1][0][0] / 0x0161), 44100 Hz, 1 channels, fltp, 128 kb/s
"#;
        let info = parse_media_info(output, "wmv").expect("wmv");
        assert_eq!(info.format, "WMV");
        assert_eq!(info.width, 1200);
        assert_eq!(info.height, 800);
        assert_eq!(info.audio_channels, 1);
        assert!(info.video);
        assert!(info.audio);
    }

    #[test]
    fn skips_attached_cover_art() {
        let output = r#"Input #0, mp3, from 'track.mp3':
  Duration: 00:00:08.00, start: 0.000000, bitrate: 128 kb/s
  Stream #0:0: Audio: mp3, 44100 Hz, stereo, fltp, 128 kb/s
  Stream #0:1: Video: png, rgba(pc), 600x600, attached pic, 90k tbr
"#;
        let info = parse_media_info(output, "mp3").expect("mp3");
        assert!(info.audio);
        assert!(!info.video);
        assert_eq!(info.detail, "audio: mp3");
    }

    #[test]
    fn parses_mpeg_start_time_and_fps() {
        let output = r#"Input #0, mpeg, from 'sample.mpeg':
  Duration: 00:00:04.97, start: 0.529089, bitrate: 1028 kb/s
  Stream #0:0[0x1e0]: Video: mpeg2video (Main), yuv420p, 1200x800, 25 fps, 25 tbr
  Stream #0:1[0x1c0]: Audio: mp2, 44100 Hz, stereo, s16p, 192 kb/s
"#;
        let info = parse_media_info(output, "mpeg").expect("mpeg");
        assert_eq!(info.format, "MPEG");
        assert!((info.start - 0.529089).abs() < 0.0001);
        assert_eq!(info.fps, 25.0);
        assert_eq!(info.video_codec, "mpeg2video");
    }

    #[test]
    fn reads_display_rotation_and_swaps_dimensions() {
        let output = r#"Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'rotated.mp4':
  Duration: 00:00:01.00, start: 0.000000, bitrate: 186 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1200x800, 25 fps, 25 tbr, 12800 tbn (default)
    displaymatrix: rotation of 90.00 degrees
  Stream #0:1[0x2](und): Audio: aac (LC), 22050 Hz, mono, fltp
"#;
        let info = parse_media_info(output, "mp4").expect("rotated");
        assert_eq!(info.rotation, 90);
        assert_eq!(info.width, 800);
        assert_eq!(info.height, 1200);
    }

    #[test]
    fn normalizes_containers_from_the_extension() {
        assert_eq!(container_label("mp4", "mov"), "MP4");
        assert_eq!(container_label("mov", "mov"), "MOV");
        assert_eq!(container_label("mkv", "matroska"), "Matroska");
        assert_eq!(container_label("unknown", "weird"), "WEIRD");
    }

    #[test]
    fn scale_filters_never_upscale() {
        let filter = scale_filter(720);
        assert!(filter.contains("min(1280\\,iw)"));
        assert!(filter.contains("min(720\\,ih)"));
    }

    fn video_info(duration: f64) -> MediaInfo {
        MediaInfo {
            duration,
            start: 0.0,
            bytes: 0,
            rotation: 0,
            format: "MP4".into(),
            container: "MP4".into(),
            detail: String::new(),
            width: 1920,
            height: 1080,
            audio: true,
            video: true,
            fps: 30.0,
            frames: 0,
            video_codec: "h264".into(),
            audio_codec: "aac".into(),
            audio_channels: 2,
            audio_rate: 48000,
        }
    }

    #[test]
    fn refuses_a_gif_over_the_shared_limit() {
        // The cap comes from limits.json (media.gif, native), not a local constant.
        assert_eq!(limits::operation_limit("media.gif", "native"), Some(60));
        assert!(check_gif_duration(59.5).is_ok());
        assert!(check_gif_duration(60.0).is_ok());
        let error = check_gif_duration(60.5).unwrap_err();
        assert_eq!(
            error,
            limits::too_large_for_operation("media.gif", "native", None)
        );
        assert!(error.contains("60 seconds"), "{error}");
    }

    #[test]
    fn refuses_a_whole_two_hour_source_as_a_gif() {
        let info = video_info(7_200.0);
        // No In/Out range means the whole file, so a 2-hour source is refused.
        let whole = export_seconds(&info, None, None).unwrap();
        assert_eq!(whole, 7_200.0);
        assert!(check_gif_duration(whole).is_err());

        // A 60-second range on the same source is allowed.
        let range = export_seconds(&info, Some(10.0), Some(70.0)).unwrap();
        assert_eq!(range, 60.0);
        assert!(check_gif_duration(range).is_ok());
    }

    #[test]
    fn builds_two_pass_gif_arguments() {
        let source = Path::new("/in/clip.mp4");
        let palette = Path::new("/out/.palette.png");
        let output = Path::new("/out/.clip.gif");

        let first = gif_palette_arguments(source, palette);
        assert_eq!(first.last().unwrap(), "/out/.palette.png");
        let filter = &first[first.iter().position(|value| value == "-vf").unwrap() + 1];
        assert_eq!(
            filter,
            "fps=12,scale=640:-1:flags=lanczos,palettegen"
        );
        assert!(!first.iter().any(|value| value == "-lavfi"));

        let second = gif_paletteuse_arguments(source, palette, output);
        assert_eq!(
            second[second.iter().position(|value| value == "-i").unwrap() + 1],
            "/in/clip.mp4"
        );
        let palette_input = second.iter().rposition(|value| value == "-i").unwrap();
        assert_eq!(second[palette_input + 1], "/out/.palette.png");
        let filter = &second[second.iter().position(|value| value == "-lavfi").unwrap() + 1];
        assert!(filter.starts_with("[0:v:0]"));
        assert!(filter.contains("fps=12,scale=640:-1:flags=lanczos"));
        assert!(filter.contains("[1:v]paletteuse"));
        assert_eq!(second.last().unwrap(), "/out/.clip.gif");

        // The range goes before the first input, so both passes read only it.
        let ranged = with_range(first, Some(1.0), Some(61.0)).unwrap();
        assert_eq!(
            &ranged[..6],
            ["-y", "-ss", "1.000", "-to", "61.000", "-i"]
        );
    }

    #[test]
    fn splits_gif_progress_between_the_two_passes() {
        assert_eq!(scale_progress(0.0, 0.0, 50.0), 0.0);
        assert_eq!(scale_progress(50.0, 0.0, 50.0), 25.0);
        assert_eq!(scale_progress(100.0, 0.0, 50.0), 50.0);
        assert_eq!(scale_progress(0.0, 50.0, 100.0), 50.0);
        assert_eq!(scale_progress(100.0, 50.0, 100.0), 100.0);
        assert_eq!(scale_progress(150.0, 50.0, 100.0), 100.0);
    }
}
