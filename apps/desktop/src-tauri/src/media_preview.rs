use crate::files::canonical_file;
use crate::media::{engine_command, media_info};
use crate::media_jobs::{run_pcm_job, run_progress_job, validate_job};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const PREVIEW_VERSION: u32 = 3;
const FILMSTRIP_FRAMES: u32 = 6;
const FILMSTRIP_WIDTH: u32 = 160;
const FILMSTRIP_HEIGHT: u32 = 90;
const WAVEFORM_RATE: u32 = 8_000;
const CACHE_MAX_AGE_SECS: u64 = 30 * 24 * 60 * 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPeaks {
    pub duration: f64,
    pub buckets: Vec<[f32; 2]>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaArtifact {
    pub path: String,
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub duration: f64,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheManifest {
    version: u32,
    source_size: u64,
    source_mtime: u64,
}

fn cache_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|directory| directory.join("media-preview"))
        .map_err(|_| "The media preview cache is unavailable.".to_string())
}

fn source_mtime(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn source_fingerprint(path: &Path) -> Result<String, String> {
    let metadata =
        fs::metadata(path).map_err(|_| "The media file could not be read.".to_string())?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(path.to_string_lossy().as_bytes());
    hasher.update(metadata.len().to_le_bytes());
    hasher.update(modified.to_le_bytes());
    let digest = hasher.finalize();
    Ok(digest
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn cache_directory(app: &AppHandle, source: &Path, create: bool) -> Result<PathBuf, String> {
    let directory = cache_root(app)?.join(source_fingerprint(source)?);
    if create {
        fs::create_dir_all(&directory)
            .map_err(|_| "The media preview cache could not be created.".to_string())?;
    }
    Ok(directory)
}

fn read_manifest(directory: &Path) -> Option<CacheManifest> {
    let text = fs::read_to_string(directory.join("manifest.json")).ok()?;
    serde_json::from_str(&text).ok()
}

fn cache_hit(directory: &Path, name: &str) -> Option<PathBuf> {
    let manifest = read_manifest(directory)?;
    if manifest.version != PREVIEW_VERSION {
        return None;
    }
    let path = directory.join(name);
    match fs::metadata(&path) {
        Ok(metadata) if metadata.len() > 0 => Some(path),
        _ => None,
    }
}

fn write_manifest(app: &AppHandle, directory: &Path, source: &Path) -> Result<(), String> {
    let metadata =
        fs::metadata(source).map_err(|_| "The media file could not be read.".to_string())?;
    let manifest = CacheManifest {
        version: PREVIEW_VERSION,
        source_size: metadata.len(),
        source_mtime: source_mtime(source),
    };
    let data = serde_json::to_vec(&manifest)
        .map_err(|_| "The media preview manifest could not be written.".to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp = directory.join(format!(".manifest-{stamp}.tmp"));
    let _ = app;
    fs::write(&temp, data)
        .map_err(|_| "The media preview manifest could not be written.".to_string())?;
    fs::rename(&temp, directory.join("manifest.json"))
        .map_err(|_| "The media preview manifest could not be written.".to_string())
}

fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "The preview cache path is invalid.".to_string())?;
    let temp = parent.join(format!(
        ".{}-{}.tmp",
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("preview"),
        std::process::id()
    ));
    fs::write(&temp, data).map_err(|_| "The preview cache could not be written.".to_string())?;
    fs::rename(&temp, path).map_err(|_| "The preview cache could not be written.".to_string())
}

fn temp_output(directory: &Path, job: &str, extension: &str) -> PathBuf {
    directory.join(format!(".preview-{job}.{extension}"))
}

fn artifact_from_file(
    path: &Path,
    frames: u32,
    duration: f64,
    width: u32,
    height: u32,
    kind: &str,
) -> Result<MediaArtifact, String> {
    let bytes = fs::metadata(path)
        .map_err(|_| "The preview file could not be read.".to_string())?
        .len();
    Ok(MediaArtifact {
        path: path.to_string_lossy().to_string(),
        bytes,
        width,
        height,
        frames,
        duration,
        kind: kind.to_string(),
    })
}

#[tauri::command]
pub async fn media_waveform(
    app: AppHandle,
    source: String,
    job: String,
) -> Result<MediaPeaks, String> {
    tauri::async_runtime::spawn_blocking(move || waveform_blocking(&app, &source, &job))
        .await
        .map_err(|_| "The audio analysis stopped unexpectedly.".to_string())?
}

fn waveform_blocking(app: &AppHandle, source: &str, job: &str) -> Result<MediaPeaks, String> {
    validate_job(job)?;
    let source_path = canonical_file(Path::new(source))?;
    let info = media_info(app, &source_path)?;
    if !info.audio {
        return Err("This file has no audio track.".into());
    }
    if !info.duration.is_finite() || info.duration <= 0.0 {
        return Err("The duration could not be read, so a waveform cannot be built.".into());
    }

    let directory = cache_directory(app, &source_path, true)?;
    if let Some(path) = cache_hit(&directory, "waveform.json") {
        if let Ok(data) = fs::read(&path) {
            if let Ok(peaks) = serde_json::from_slice::<MediaPeaks>(&data) {
                if !peaks.buckets.is_empty() {
                    return Ok(peaks);
                }
            }
        }
        let _ = fs::remove_file(&path);
    }

    let expected_samples = (info.duration * WAVEFORM_RATE as f64).round().max(1.0) as u64;
    let bucket_count = ((info.duration * 200.0).round() as usize).clamp(400, 8_000);
    let mut builder = PeakBuilder::new(expected_samples, bucket_count);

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
        .arg(&source_path)
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "1",
            "-ar",
            &WAVEFORM_RATE.to_string(),
            "-f",
            "s16le",
            "pipe:1",
        ]);

    run_pcm_job(
        app,
        job,
        "waveform",
        expected_samples.saturating_mul(2),
        command,
        |chunk| {
            builder.push_bytes(chunk);
            Ok(())
        },
    )?;

    if builder.total_samples == 0 {
        return Err("No audio samples were decoded from this file.".into());
    }

    let peaks = MediaPeaks {
        duration: info.duration,
        buckets: builder.finish(),
    };
    let data = serde_json::to_vec(&peaks)
        .map_err(|_| "The waveform data could not be prepared.".to_string())?;
    write_atomic(&directory.join("waveform.json"), &data)?;
    let _ = write_manifest(app, &directory, &source_path);
    Ok(peaks)
}

struct PeakBuilder {
    buckets: Vec<[f32; 2]>,
    counts: Vec<u32>,
    total_samples: u64,
    samples_per_bucket: f64,
    pending: Option<u8>,
}

impl PeakBuilder {
    fn new(expected_samples: u64, bucket_count: usize) -> Self {
        Self {
            buckets: vec![[0.0, 0.0]; bucket_count],
            counts: vec![0; bucket_count],
            total_samples: 0,
            samples_per_bucket: (expected_samples.max(1) as f64) / bucket_count as f64,
            pending: None,
        }
    }

    fn push_bytes(&mut self, bytes: &[u8]) {
        let mut index = 0;
        if let Some(low) = self.pending.take() {
            if bytes.is_empty() {
                self.pending = Some(low);
                return;
            }
            self.push_sample(i16::from_le_bytes([low, bytes[0]]));
            index = 1;
        }
        while index + 1 < bytes.len() {
            self.push_sample(i16::from_le_bytes([bytes[index], bytes[index + 1]]));
            index += 2;
        }
        if index < bytes.len() {
            self.pending = Some(bytes[index]);
        }
    }

    fn push_sample(&mut self, sample: i16) {
        let bucket = ((self.total_samples as f64 / self.samples_per_bucket).floor() as usize)
            .min(self.buckets.len().saturating_sub(1));
        let value = sample as f32 / 32768.0;
        if self.counts[bucket] == 0 {
            self.buckets[bucket] = [value, value];
        } else {
            self.buckets[bucket][0] = self.buckets[bucket][0].min(value);
            self.buckets[bucket][1] = self.buckets[bucket][1].max(value);
        }
        self.counts[bucket] += 1;
        self.total_samples += 1;
    }

    fn finish(self) -> Vec<[f32; 2]> {
        self.buckets
    }
}

#[tauri::command]
pub async fn media_filmstrip(
    app: AppHandle,
    source: String,
    job: String,
) -> Result<MediaArtifact, String> {
    tauri::async_runtime::spawn_blocking(move || filmstrip_blocking(&app, &source, &job))
        .await
        .map_err(|_| "The filmstrip stopped unexpectedly.".to_string())?
}

fn filmstrip_blocking(app: &AppHandle, source: &str, job: &str) -> Result<MediaArtifact, String> {
    validate_job(job)?;
    let source_path = canonical_file(Path::new(source))?;
    let info = media_info(app, &source_path)?;
    if !info.video {
        return Err("This file has no video track.".into());
    }
    if !info.duration.is_finite() || info.duration <= 0.0 {
        return Err("The duration could not be read, so a filmstrip cannot be built.".into());
    }

    let directory = cache_directory(app, &source_path, true)?;
    if let Some(path) = cache_hit(&directory, "filmstrip.jpg") {
        if let Ok((width, height)) = image::image_dimensions(&path) {
            if height == FILMSTRIP_HEIGHT
                && width >= FILMSTRIP_WIDTH
                && width % FILMSTRIP_WIDTH == 0
            {
                return artifact_from_file(
                    &path,
                    width / FILMSTRIP_WIDTH,
                    info.duration,
                    width,
                    height,
                    "filmstrip",
                );
            }
        }
        let _ = fs::remove_file(&path);
    }

    let fps = FILMSTRIP_FRAMES as f64 / info.duration;
    let filter = format!(
        "fps={fps:.6},scale={FILMSTRIP_WIDTH}:{FILMSTRIP_HEIGHT}:force_original_aspect_ratio=increase,crop={FILMSTRIP_WIDTH}:{FILMSTRIP_HEIGHT},tile={FILMSTRIP_FRAMES}x1"
    );
    let temp = temp_output(&directory, job, "jpg");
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
        .arg(&source_path)
        .args(["-vf", &filter, "-frames:v", "1", "-q:v", "4"])
        .args(["-progress", "pipe:1", "-nostats"])
        .arg(&temp);

    if let Err(error) = run_progress_job(app, job, "filmstrip", info.duration, command) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

    let (width, height) = image::image_dimensions(&temp)
        .map_err(|_| "The filmstrip image could not be read.".to_string())?;
    if height != FILMSTRIP_HEIGHT
        || width < FILMSTRIP_WIDTH
        || width % FILMSTRIP_WIDTH != 0
    {
        let _ = fs::remove_file(&temp);
        return Err("The filmstrip image had an unexpected size.".into());
    }
    let target = directory.join("filmstrip.jpg");
    fs::rename(&temp, &target)
        .map_err(|_| "The filmstrip could not be cached.".to_string())?;
    let _ = write_manifest(app, &directory, &source_path);
    artifact_from_file(
        &target,
        width / FILMSTRIP_WIDTH,
        info.duration,
        width,
        height,
        "filmstrip",
    )
}

#[tauri::command]
pub async fn media_proxy(
    app: AppHandle,
    source: String,
    job: String,
) -> Result<MediaArtifact, String> {
    tauri::async_runtime::spawn_blocking(move || proxy_blocking(&app, &source, &job))
        .await
        .map_err(|_| "The preview proxy stopped unexpectedly.".to_string())?
}

fn proxy_blocking(app: &AppHandle, source: &str, job: &str) -> Result<MediaArtifact, String> {
    validate_job(job)?;
    let source_path = canonical_file(Path::new(source))?;
    let info = media_info(app, &source_path)?;
    if !info.audio && !info.video {
        return Err("This file has no audio or video streams.".into());
    }
    if !info.duration.is_finite() || info.duration <= 0.0 {
        return Err("The duration could not be read, so a preview cannot be built.".into());
    }

    let directory = cache_directory(app, &source_path, true)?;
    let name = if info.video { "proxy.mp4" } else { "proxy.m4a" };
    if let Some(path) = cache_hit(&directory, name) {
        let artifact = if info.video {
            let probe = media_info(app, &path).ok();
            artifact_from_file(
                &path,
                0,
                probe.as_ref().map(|item| item.duration).unwrap_or(info.duration),
                probe.as_ref().map(|item| item.width).unwrap_or(0),
                probe.as_ref().map(|item| item.height).unwrap_or(0),
                "video",
            )?
        } else {
            artifact_from_file(&path, 0, info.duration, 0, 0, "audio")?
        };
        return Ok(artifact);
    }

    let extension = if info.video { "mp4" } else { "m4a" };
    let temp = temp_output(&directory, job, extension);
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
        .arg(&source_path);

    if info.video {
        command.args([
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-vf",
            "scale=w=min(1280\\,iw):h=min(720\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
        ]);
    } else {
        command.args([
            "-map",
            "0:a:0",
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
        ]);
    }
    command.args(["-progress", "pipe:1", "-nostats"]).arg(&temp);

    if let Err(error) = run_progress_job(app, job, "proxy", info.duration, command) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

    let target = directory.join(name);
    fs::rename(&temp, &target)
        .map_err(|_| "The preview could not be cached.".to_string())?;
    if let Err(error) = write_manifest(app, &directory, &source_path) {
        let _ = error;
    }

    if info.video {
        let probe = media_info(app, &target).ok();
        artifact_from_file(
            &target,
            0,
            probe.as_ref().map(|item| item.duration).unwrap_or(info.duration),
            probe.as_ref().map(|item| item.width).unwrap_or(0),
            probe.as_ref().map(|item| item.height).unwrap_or(0),
            "video",
        )
    } else {
        artifact_from_file(&target, 0, info.duration, 0, 0, "audio")
    }
}

#[tauri::command]
pub async fn clean_media_cache(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || cleanup_cache(&app))
        .await
        .map_err(|_| "The preview cache cleanup stopped unexpectedly.".to_string())?;
    Ok(())
}

fn cleanup_cache(app: &AppHandle) {
    let Ok(root) = cache_root(app) else {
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
        let modified = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok();
        let age = modified
            .and_then(|time| now.duration_since(time).ok())
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        let manifest = read_manifest(&path);
        let stale_version = manifest
            .as_ref()
            .map(|manifest| manifest.version != PREVIEW_VERSION)
            .unwrap_or(false);
        let orphaned = manifest.is_none() && age > 60 * 60;
        if stale_version || orphaned || age > CACHE_MAX_AGE_SECS {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downsamples_pcm_to_normalized_peaks() {
        let samples: [i16; 8] = [0, 16384, -16384, 32767, -32768, 0, 8192, -8192];
        let mut bytes = Vec::new();
        for sample in samples {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let mut builder = PeakBuilder::new(samples.len() as u64, 4);
        builder.push_bytes(&bytes);
        assert_eq!(builder.total_samples, 8);
        let peaks = builder.finish();
        assert_eq!(peaks.len(), 4);
        assert!(peaks.iter().all(|peak| peak[0] <= peak[1]));
        assert!(peaks.iter().any(|peak| peak[1] > 0.4));
    }

    #[test]
    fn fingerprints_a_fixture_stably() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample-video.mp4");
        let first = source_fingerprint(&path).expect("fingerprint");
        let second = source_fingerprint(&path).expect("fingerprint");
        assert_eq!(first, second);
        assert_eq!(first.len(), 16);
    }

    #[test]
    fn carries_an_odd_byte_between_chunks() {
        let samples: [i16; 4] = [0, 1000, -1000, 2000];
        let mut bytes = Vec::new();
        for sample in samples {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let mut builder = PeakBuilder::new(samples.len() as u64, 2);
        builder.push_bytes(&bytes[..3]);
        builder.push_bytes(&bytes[3..]);
        assert_eq!(builder.total_samples, 4);
    }
}
