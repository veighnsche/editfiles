use crate::files::canonical_file;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
pub struct MediaInfo {
    pub duration: f64,
    pub format: String,
    pub detail: String,
    pub width: u32,
    pub height: u32,
    pub audio: bool,
    pub video: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaResult {
    pub path: String,
    pub bytes: u64,
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn tool_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let environment_key = format!("EDITFILES_{}", name.to_ascii_uppercase());
    if let Ok(value) = std::env::var(&environment_key) {
        return Ok(PathBuf::from(value));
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

    Ok(PathBuf::from(name))
}

fn command_output(app: &AppHandle, name: &str, arguments: &[String]) -> Result<Vec<u8>, String> {
    let tool = tool_path(app, name)?;
    let output = Command::new(&tool)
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
    let source = canonical_file(source)?;
    if let Ok(destination_canonical) = std::fs::canonicalize(destination) {
        if destination_canonical == source {
            return Err("Choose a new file. The original is never overwritten.".into());
        }
    }
    Ok(())
}

fn probe_text(app: &AppHandle, path: &Path) -> Result<String, String> {
    let tool = tool_path(app, "ffmpeg")?;
    let output = Command::new(&tool)
        .arg("-hide_banner")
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

fn parse_media_info(text: &str, extension: &str) -> Result<MediaInfo, String> {
    let mut duration = 0.0;
    let mut format = String::new();
    let mut audio = false;
    let mut video = false;
    let mut width = 0;
    let mut height = 0;
    let mut details = Vec::new();

    for line in text.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("Input #0,") {
            if let Some(name) = rest.trim().split(',').next() {
                let name = name.trim();
                if !name.is_empty() {
                    format = name.to_uppercase();
                }
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("Duration:") {
            duration = parse_clock(rest);
            continue;
        }
        if !line.starts_with("Stream #") {
            continue;
        }
        if let Some(index) = line.find("Video: ") {
            if !line.contains("attached pic") {
                let rest = &line[index + "Video: ".len()..];
                let codec = rest
                    .split(|character: char| character == ' ' || character == ',' || character == '(')
                    .next()
                    .unwrap_or("")
                    .trim();
                if !codec.is_empty() && codec != "none" {
                    video = true;
                    let (found_width, found_height) = parse_dimensions(rest);
                    if found_width > 0 {
                        width = found_width;
                        height = found_height;
                    }
                    details.push(format!("video: {codec}"));
                }
            }
        } else if let Some(index) = line.find("Audio: ") {
            let rest = &line[index + "Audio: ".len()..];
            let codec = rest
                .split(|character: char| character == ' ' || character == ',' || character == '(')
                .next()
                .unwrap_or("")
                .trim();
            if !codec.is_empty() && codec != "none" {
                audio = true;
                details.push(format!("audio: {codec}"));
            }
        }
    }

    if format.is_empty() {
        format = extension.to_uppercase();
    }
    if !audio && !video {
        return Err("No audio or video streams were found in this file.".into());
    }

    Ok(MediaInfo {
        duration,
        format,
        detail: details.join(" · "),
        width,
        height,
        audio,
        video,
    })
}

#[tauri::command]
pub fn inspect_media(app: AppHandle, path: String) -> Result<MediaInfo, String> {
    let canonical = canonical_file(Path::new(&path))?;
    let extension = extension(&canonical);
    let text = probe_text(&app, &canonical)?;
    parse_media_info(&text, &extension)
}

#[tauri::command]
pub fn trim_media(
    app: AppHandle,
    source: String,
    destination: String,
    start: f64,
    end: f64,
) -> Result<MediaResult, String> {
    if end <= start {
        return Err("The end time must be after the start time.".into());
    }
    let source_path = canonical_file(Path::new(&source))?;
    let destination_path = PathBuf::from(&destination);
    check_destination(&source_path, &destination_path)?;

    run_engine(
        &app,
        "ffmpeg",
        vec![
            "-y".into(),
            "-ss".into(),
            format!("{start:.3}"),
            "-i".into(),
            source_path.to_string_lossy().to_string(),
            "-t".into(),
            format!("{:.3}", end - start),
            "-c".into(),
            "copy".into(),
            destination_path.to_string_lossy().to_string(),
        ],
    )?;

    Ok(MediaResult {
        path: destination.clone(),
        bytes: file_bytes(&destination_path)?,
    })
}

#[tauri::command]
pub fn extract_audio(
    app: AppHandle,
    source: String,
    destination: String,
) -> Result<MediaResult, String> {
    let source_path = canonical_file(Path::new(&source))?;
    let destination_path = PathBuf::from(&destination);
    check_destination(&source_path, &destination_path)?;

    run_engine(
        &app,
        "ffmpeg",
        vec![
            "-y".into(),
            "-i".into(),
            source_path.to_string_lossy().to_string(),
            "-vn".into(),
            destination_path.to_string_lossy().to_string(),
        ],
    )?;

    Ok(MediaResult {
        path: destination.clone(),
        bytes: file_bytes(&destination_path)?,
    })
}

#[tauri::command]
pub fn extract_frame(
    app: AppHandle,
    source: String,
    destination: String,
    time: f64,
) -> Result<MediaResult, String> {
    let source_path = canonical_file(Path::new(&source))?;
    let destination_path = PathBuf::from(&destination);
    check_destination(&source_path, &destination_path)?;

    run_engine(
        &app,
        "ffmpeg",
        vec![
            "-y".into(),
            "-ss".into(),
            format!("{time:.3}"),
            "-i".into(),
            source_path.to_string_lossy().to_string(),
            "-frames:v".into(),
            "1".into(),
            destination_path.to_string_lossy().to_string(),
        ],
    )?;

    Ok(MediaResult {
        path: destination.clone(),
        bytes: file_bytes(&destination_path)?,
    })
}

#[tauri::command]
pub fn convert_media(
    app: AppHandle,
    source: String,
    destination: String,
    format: String,
) -> Result<MediaResult, String> {
    let source_path = canonical_file(Path::new(&source))?;
    let destination_path = PathBuf::from(&destination);
    check_destination(&source_path, &destination_path)?;
    let source_text = source_path.to_string_lossy().to_string();
    let destination_text = destination_path.to_string_lossy().to_string();

    let arguments: Vec<String> = match format.as_str() {
        "mp4" => vec![
            "-y".into(),
            "-i".into(),
            source_text,
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            "medium".into(),
            "-crf".into(),
            "20".into(),
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            "192k".into(),
            "-movflags".into(),
            "+faststart".into(),
            destination_text,
        ],
        "webm" => vec![
            "-y".into(),
            "-i".into(),
            source_text,
            "-c:v".into(),
            "libvpx-vp9".into(),
            "-crf".into(),
            "30".into(),
            "-b:v".into(),
            "0".into(),
            "-c:a".into(),
            "libopus".into(),
            "-b:a".into(),
            "128k".into(),
            destination_text,
        ],
        "mp3" => vec![
            "-y".into(),
            "-i".into(),
            source_text,
            "-vn".into(),
            "-codec:a".into(),
            "libmp3lame".into(),
            "-q:a".into(),
            "2".into(),
            destination_text,
        ],
        "wav" => vec![
            "-y".into(),
            "-i".into(),
            source_text,
            "-vn".into(),
            "-c:a".into(),
            "pcm_s16le".into(),
            destination_text,
        ],
        "gif" => vec![
            "-y".into(),
            "-i".into(),
            source_text,
            "-vf".into(),
            "fps=12,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse".into(),
            "-loop".into(),
            "0".into(),
            destination_text,
        ],
        _ => return Err("Choose MP4, WebM, MP3, WAV or GIF.".into()),
    };

    run_engine(&app, "ffmpeg", arguments)?;
    Ok(MediaResult {
        path: destination.clone(),
        bytes: file_bytes(&destination_path)?,
    })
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
mod tests {
    use super::*;

    #[test]
    fn parses_mp4_probe_output() {
        let output = r#"Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'sample.mp4':
  Duration: 00:00:10.00, start: 0.000000, bitrate: 480 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(tv, progressive), 1200x800, 30 fps, 30 tbr, 15360 tbn
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 160 kb/s
"#;
        let info = parse_media_info(output, "mp4").expect("mp4");
        assert_eq!(info.format, "MOV");
        assert!((info.duration - 10.0).abs() < 0.01);
        assert_eq!(info.width, 1200);
        assert_eq!(info.height, 800);
        assert!(info.audio);
        assert!(info.video);
        assert_eq!(info.detail, "video: h264 · audio: aac");
    }

    #[test]
    fn parses_wmv_probe_output() {
        let output = r#"Input #0, asf, from 'sample.wmv':
  Duration: 00:00:05.17, start: 0.000000, bitrate: 1189 kb/s
  Stream #0:0: Video: wmv2 (WMV2 / 0x32564D57), yuv420p, 1200x800, 30 fps
  Stream #0:1: Audio: wmav2 (a[1][0][0] / 0x0161), 44100 Hz, stereo, fltp, 128 kb/s
"#;
        let info = parse_media_info(output, "wmv").expect("wmv");
        assert_eq!(info.format, "ASF");
        assert_eq!(info.width, 1200);
        assert_eq!(info.height, 800);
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
}
