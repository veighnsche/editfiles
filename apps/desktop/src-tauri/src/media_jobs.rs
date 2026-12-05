use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Live ffmpeg jobs, keyed by a frontend-generated id.
#[derive(Default)]
pub struct MediaJobs {
    controls: Mutex<HashMap<String, Arc<JobControl>>>,
}

struct JobControl {
    child: Mutex<Option<Child>>,
    cancelled: AtomicBool,
}

impl JobControl {
    fn new() -> Self {
        Self {
            child: Mutex::new(None),
            cancelled: AtomicBool::new(false),
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn kill(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut slot) = self.child.lock() {
            if let Some(child) = slot.as_mut() {
                let _ = child.kill();
            }
        }
    }

    fn attach(&self, child: Child) -> Result<(), String> {
        let mut child = child;
        match self.child.lock() {
            Ok(mut slot) => {
                *slot = Some(child);
                drop(slot);
                if self.is_cancelled() {
                    self.kill();
                }
                Ok(())
            }
            Err(_) => {
                let _ = child.kill();
                Err("The media job state is unavailable.".into())
            }
        }
    }

    fn take_child(&self) -> Option<Child> {
        self.child.lock().ok().and_then(|mut slot| slot.take())
    }
}

/// Registration guard. Dropping it kills any live child and removes the job id.
pub(crate) struct JobHandle {
    app: AppHandle,
    job: String,
    control: Arc<JobControl>,
}

impl JobHandle {
    pub(crate) fn start(app: &AppHandle, job: &str) -> Result<Self, String> {
        validate_job(job)?;
        let state = app.state::<MediaJobs>();
        let mut controls = state
            .controls
            .lock()
            .map_err(|_| "The media job state is unavailable.".to_string())?;
        if controls.contains_key(job) {
            return Err("That media job is already running.".into());
        }
        let control = Arc::new(JobControl::new());
        controls.insert(job.to_string(), control.clone());
        Ok(Self {
            app: app.clone(),
            job: job.to_string(),
            control,
        })
    }

    fn attach(&self, child: Child) -> Result<(), String> {
        self.control.attach(child)
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.control.is_cancelled()
    }

    fn take_child(&self) -> Option<Child> {
        self.control.take_child()
    }
}

impl Drop for JobHandle {
    fn drop(&mut self) {
        // A job that returned early must not leave ffmpeg or its temp files behind.
        self.control.kill();
        if let Some(mut child) = self.take_child() {
            let _ = child.wait();
        }
        if let Some(state) = self.app.try_state::<MediaJobs>() {
            if let Ok(mut controls) = state.controls.lock() {
                controls.remove(&self.job);
            }
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaProgressEvent {
    job: String,
    stage: String,
    percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    index: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
}

pub(crate) fn validate_job(job: &str) -> Result<(), String> {
    if job.is_empty()
        || job.len() > 64
        || !job
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_')
    {
        return Err("The media job identifier is invalid.".into());
    }
    Ok(())
}

fn emit_progress_full(
    app: &AppHandle,
    job: &str,
    stage: &str,
    percent: Option<f64>,
    index: Option<u32>,
    total: Option<u32>,
    label: Option<String>,
) {
    let _ = app.emit(
        "media-progress",
        MediaProgressEvent {
            job: job.to_string(),
            stage: stage.to_string(),
            percent: percent.map(|value| value.clamp(0.0, 100.0)),
            index,
            total,
            label,
        },
    );
}

pub(crate) fn emit_progress(
    app: &AppHandle,
    job: &str,
    stage: &str,
    percent: Option<f64>,
) {
    emit_progress_full(app, job, stage, percent, None, None, None);
}

pub(crate) fn emit_batch_progress(
    app: &AppHandle,
    job: &str,
    percent: Option<f64>,
    index: u32,
    total: u32,
    label: String,
) {
    emit_progress_full(app, job, "batch", percent, Some(index), Some(total), Some(label));
}

fn wait_for(handle: &JobHandle) -> Option<std::process::ExitStatus> {
    let mut child = handle.take_child()?;
    child.wait().ok()
}

fn engine_error(text: &str) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("the engine returned an error without details");
    let line: String = line.chars().take(400).collect();
    format!("ffmpeg: {line}")
}

fn progress_percent(line: &str, duration: f64) -> Option<f64> {
    if !(duration > 0.0) {
        return None;
    }
    let value = line.strip_prefix("out_time_us=")?;
    let micros = value.trim().parse::<f64>().ok()?;
    Some((micros / 1_000_000.0 / duration * 100.0).clamp(0.0, 100.0))
}

/// Run ffmpeg while parsing `-progress pipe:1` on stdout. The caller is
/// responsible for adding `-progress pipe:1 -nostats` to the command.
pub(crate) fn run_progress_job(
    app: &AppHandle,
    job: &str,
    stage: &str,
    duration: f64,
    command: Command,
) -> Result<(), String> {
    let handle = JobHandle::start(app, job)?;
    run_progress_with(&handle, duration, command, |percent| {
        emit_progress(app, job, stage, Some(percent));
    })
}

/// Run one ffmpeg child under an existing job. Batch jobs reuse one handle
/// across files so a single cancel id stops the whole batch.
pub(crate) fn run_progress_with<F>(
    handle: &JobHandle,
    duration: f64,
    mut command: Command,
    mut report: F,
) -> Result<(), String>
where
    F: FnMut(f64),
{
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("The media engine could not start: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "The media engine did not return progress.".to_string())?;
    let stderr = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut stderr) = stderr {
            let _ = stderr.read_to_string(&mut text);
        }
        text
    });

    handle.attach(child)?;
    report(0.0);

    let reader = BufReader::new(stdout);
    let mut last_emit = Instant::now();
    let mut last_percent = -1.0_f64;
    for line in reader.lines() {
        let Ok(line) = line else {
            break;
        };
        let Some(percent) = progress_percent(&line, duration) else {
            continue;
        };
        if percent - last_percent >= 0.5 || last_emit.elapsed() >= Duration::from_millis(100) {
            report(percent);
            last_percent = percent;
            last_emit = Instant::now();
        }
    }

    let status = wait_for(handle);
    let error_text = stderr_handle.join().unwrap_or_default();
    if handle.is_cancelled() {
        return Err("Canceled.".into());
    }
    match status {
        Some(status) if status.success() => {
            report(100.0);
            Ok(())
        }
        _ => Err(engine_error(&error_text)),
    }
}

/// Run ffmpeg with binary PCM on stdout. Progress is estimated from the number
/// of bytes read against the expected total, so no progress stream is needed.
pub(crate) fn run_pcm_job<F>(
    app: &AppHandle,
    job: &str,
    stage: &str,
    expected_bytes: u64,
    mut command: Command,
    mut on_chunk: F,
) -> Result<(), String>
where
    F: FnMut(&[u8]) -> Result<(), String>,
{
    let handle = JobHandle::start(app, job)?;

    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("The media engine could not start: {error}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "The media engine did not return audio data.".to_string())?;
    let stderr = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut stderr) = stderr {
            let _ = stderr.read_to_string(&mut text);
        }
        text
    });

    handle.attach(child)?;
    emit_progress(app, job, stage, Some(0.0));

    let mut buffer = vec![0_u8; 32 * 1024];
    let mut total = 0_u64;
    let mut last_emit = Instant::now();
    loop {
        let read = match stdout.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) => {
                if handle.is_cancelled() {
                    break;
                }
                return Err(format!("The audio data could not be read: {error}"));
            }
        };
        total += read as u64;
        on_chunk(&buffer[..read])?;
        if last_emit.elapsed() >= Duration::from_millis(100) {
            let percent = if expected_bytes > 0 {
                Some((total as f64 / expected_bytes as f64 * 100.0).clamp(0.0, 100.0))
            } else {
                None
            };
            emit_progress(app, job, stage, percent);
            last_emit = Instant::now();
        }
    }

    let status = wait_for(&handle);
    let error_text = stderr_handle.join().unwrap_or_default();
    if handle.is_cancelled() {
        return Err("Canceled.".into());
    }
    match status {
        Some(status) if status.success() => {
            emit_progress(app, job, stage, Some(100.0));
            Ok(())
        }
        _ => Err(engine_error(&error_text)),
    }
}

#[tauri::command]
pub fn cancel_media_job(app: AppHandle, job: String) -> Result<(), String> {
    let state = app.state::<MediaJobs>();
    let control = state
        .controls
        .lock()
        .map_err(|_| "The media job state is unavailable.".to_string())?
        .get(&job)
        .cloned();
    if let Some(control) = control {
        control.kill();
    }
    Ok(())
}

pub(crate) fn kill_all(app: &AppHandle) {
    let Some(state) = app.try_state::<MediaJobs>() else {
        return;
    };
    let Ok(controls) = state.controls.lock() else {
        return;
    };
    for control in controls.values() {
        control.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_safe_job_ids() {
        assert!(validate_job("6f0e2a5b-1d7f-4e63-9a55-6c1a2b3c4d5e").is_ok());
        assert!(validate_job("job_123").is_ok());
    }

    #[test]
    fn rejects_unsafe_job_ids() {
        assert!(validate_job("").is_err());
        assert!(validate_job("../escape").is_err());
        assert!(validate_job("space id").is_err());
    }

    #[test]
    fn parses_progress_percentages() {
        assert_eq!(progress_percent("out_time_us=500000", 1.0), Some(50.0));
        assert_eq!(progress_percent("out_time_us=2000000", 2.0), Some(100.0));
        assert_eq!(progress_percent("out_time_us=3000000", 2.0), Some(100.0));
        assert_eq!(progress_percent("out_time_us=nope", 2.0), None);
        assert_eq!(progress_percent("progress=end", 2.0), None);
        assert_eq!(progress_percent("out_time_us=500000", 0.0), None);
    }

    #[test]
    fn keeps_the_first_engine_error_line() {
        assert_eq!(engine_error("\n  boom\nsecond line"), "ffmpeg: boom");
        assert_eq!(
            engine_error(""),
            "ffmpeg: the engine returned an error without details"
        );
    }
}
