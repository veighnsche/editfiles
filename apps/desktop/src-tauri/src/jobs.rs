//! Long native jobs: a Channel for progress, an atomic flag for Cancel, and one
//! `cancel_job` command (docs/LARGE_FILES_PLAN.md 3.1 and 3.7).
//!
//! A job that is asked to cancel must check `Job::check` between pieces of work and delete
//! its temp output before returning. `Job::run` sends the matching final event.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};

#[derive(Clone, Serialize, Debug, PartialEq)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum JobEvent {
    Started { total: Option<u64> },
    Progress {
        done: u64,
        total: Option<u64>,
        label: String,
    },
    Finished,
    Failed { message: String },
}

#[derive(Default)]
pub struct Jobs {
    controls: Mutex<HashMap<String, Arc<JobControl>>>,
}

struct JobControl {
    cancelled: AtomicBool,
}

impl JobControl {
    fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }
}

pub const CANCELLED: &str = "Cancelled.";

/// Registration guard. Dropping it removes the job id, so a cancelled job cannot be
/// cancelled again by a later request with the same id.
pub struct Job {
    app: Option<AppHandle>,
    id: Option<String>,
    control: Arc<JobControl>,
    channel: Option<Channel<JobEvent>>,
}

impl Job {
    /// A real job when the frontend passed an id; a no-op otherwise, so old callers keep
    /// working while they are moved to jobs one by one.
    pub fn start(
        app: &AppHandle,
        id: Option<String>,
        channel: Option<Channel<JobEvent>>,
    ) -> Result<Self, String> {
        let Some(id) = id else {
            return Ok(Self {
                app: None,
                id: None,
                control: Arc::new(JobControl::new()),
                channel,
            });
        };
        validate_job(&id)?;
        let state = app.state::<Jobs>();
        let mut controls = state
            .controls
            .lock()
            .map_err(|_| "The job state is unavailable.".to_string())?;
        if controls.contains_key(&id) {
            return Err("That job is already running.".into());
        }
        let control = Arc::new(JobControl::new());
        controls.insert(id.clone(), control.clone());
        Ok(Self {
            app: Some(app.clone()),
            id: Some(id),
            control,
            channel,
        })
    }

    fn emit(&self, event: JobEvent) {
        if let Some(channel) = &self.channel {
            let _ = channel.send(event);
        }
    }

    pub fn started(&self, total: Option<u64>) {
        self.emit(JobEvent::Started { total });
    }

    pub fn progress(&self, done: u64, total: Option<u64>, label: impl Into<String>) {
        self.emit(JobEvent::Progress {
            done,
            total,
            label: label.into(),
        });
    }

    pub fn check(&self) -> Result<(), String> {
        if self.control.is_cancelled() {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }

    #[allow(dead_code)]
    pub fn is_cancelled(&self) -> bool {
        self.control.is_cancelled()
    }

    pub fn finish(&self) {
        self.emit(JobEvent::Finished);
    }

    pub fn fail(&self, message: impl Into<String>) {
        self.emit(JobEvent::Failed {
            message: message.into(),
        });
    }

    /// Run the body, send its final event and turn a user's stop into the shared error.
    pub fn run<T>(&self, body: impl FnOnce(&Self) -> Result<T, String>) -> Result<T, String> {
        match body(self) {
            Ok(value) => {
                self.finish();
                Ok(value)
            }
            Err(error) if error == CANCELLED => {
                self.fail(CANCELLED);
                Err(error)
            }
            Err(error) => {
                self.fail(error.clone());
                Err(error)
            }
        }
    }
}

#[cfg(test)]
impl Job {
    /// A job with no app or channel, for large-fixture engine benchmarks.
    pub fn for_test() -> Self {
        Self {
            app: None,
            id: None,
            control: Arc::new(JobControl::new()),
            channel: None,
        }
    }

    pub fn cancel_for_test(&self) {
        self.control.cancel();
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        let (Some(app), Some(id)) = (&self.app, &self.id) else {
            return;
        };
        if let Some(state) = app.try_state::<Jobs>() {
            if let Ok(mut controls) = state.controls.lock() {
                controls.remove(id);
            }
        }
    }
}

pub fn validate_job(job: &str) -> Result<(), String> {
    if job.is_empty()
        || job.len() > 80
        || !job
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_')
    {
        return Err("The job identifier is invalid.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_job(app: AppHandle, job: String) -> Result<(), String> {
    let state = app.state::<Jobs>();
    let control = state
        .controls
        .lock()
        .map_err(|_| "The job state is unavailable.".to_string())?
        .get(&job)
        .cloned();
    if let Some(control) = control {
        control.cancel();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_safe_job_ids() {
        assert!(validate_job("job-6f0e2a5b-1d7f-4e63-9a55-6c1a2b3c4d5e").is_ok());
        assert!(validate_job("job_123").is_ok());
    }

    #[test]
    fn rejects_unsafe_job_ids() {
        assert!(validate_job("").is_err());
        assert!(validate_job("../escape").is_err());
        assert!(validate_job("space id").is_err());
    }

    #[test]
    fn a_cancel_control_reports_cancelled() {
        let control = JobControl::new();
        assert!(!control.is_cancelled());
        control.cancel();
        assert!(control.is_cancelled());
    }
}
