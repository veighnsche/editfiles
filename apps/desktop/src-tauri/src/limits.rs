//! Per-kind size limits, read from src/lib/limits.json (docs/LARGE_FILES_PLAN.md 3.8).
//!
//! The JSON file is the one source of truth for the numbers; the browser reads the same
//! file. Messages are built here in the same words the TypeScript helpers use.

use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;

const LIMITS_JSON: &str = include_str!("../../src/lib/limits.json");

#[derive(Debug, Deserialize)]
struct LimitsFile {
    kinds: HashMap<String, Kind>,
    operations: HashMap<String, Operation>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kind {
    label: String,
    plural: String,
    edit_bytes: Option<u64>,
    read_only_above: Option<u64>,
    native: HostLimit,
    web: HostLimit,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostLimit {
    open_bytes: Option<u64>,
    next_step: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Operation {
    label: String,
    kind: String,
    unit: String,
    native: Option<u64>,
    web: Option<u64>,
}

static LIMITS: OnceLock<LimitsFile> = OnceLock::new();

fn limits() -> &'static LimitsFile {
    LIMITS.get_or_init(|| {
        serde_json::from_str(LIMITS_JSON).expect("src/lib/limits.json is not valid limits JSON")
    })
}

fn host_entry<'a>(kind: &'a Kind, host: &str) -> &'a HostLimit {
    if host == "web" { &kind.web } else { &kind.native }
}

/// The largest size of `kind` that opens on `host`, or None when the app has no cap.
pub fn open_limit(kind: &str, host: &str) -> Option<u64> {
    let entry = limits().kinds.get(kind)?;
    host_entry(entry, host).open_bytes
}

#[allow(dead_code)]
pub fn read_only_above(kind: &str) -> Option<u64> {
    limits().kinds.get(kind).and_then(|entry| entry.read_only_above)
}

pub fn edit_limit(kind: &str) -> Option<u64> {
    limits().kinds.get(kind).and_then(|entry| entry.edit_bytes)
}

/// "This file is 65.0 MB, so it opens read-only. Editing works on files up to 64.0 MB."
pub fn read_only_message(size: u64, cap: Option<u64>) -> String {
    let limit = cap.or_else(|| edit_limit("text")).unwrap_or(64 * 1024 * 1024);
    format!(
        "This file is {}, so it opens read-only. Editing works on files up to {}.",
        format_bytes(size),
        format_bytes(limit)
    )
}

pub fn operation_limit(operation: &str, host: &str) -> Option<u64> {
    let entry = limits().operations.get(operation)?;
    if host == "web" { entry.web } else { entry.native }
}

/// Match src/lib/format.ts so a message reads the same on both hosts.
pub fn format_bytes(bytes: u64) -> String {
    if bytes == 0 {
        return "0 B".into();
    }
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    if bytes < 1024 * 1024 {
        let kb = ((bytes as f64) / 1024.0).round().max(1.0) as u64;
        return format!("{kb} KB");
    }
    if bytes < 1024 * 1024 * 1024 {
        return format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0));
    }
    format!("{:.1} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
}

fn format_count(value: u64) -> String {
    let text = value.to_string();
    let mut out = String::with_capacity(text.len() + text.len() / 3);
    for (index, character) in text.chars().enumerate() {
        if index > 0 && (text.len() - index) % 3 == 0 {
            out.push(',');
        }
        out.push(character);
    }
    out
}

fn format_limit(unit: &str, value: u64) -> String {
    match unit {
        "bytes" => format_bytes(value),
        "pages" => format!("{} {}", format_count(value), if value == 1 { "page" } else { "pages" }),
        "files" => format!("{} {}", format_count(value), if value == 1 { "file" } else { "files" }),
        "seconds" => format!("{} {}", format_count(value), if value == 1 { "second" } else { "seconds" }),
        _ => format!("{} MP", format_count(value)),
    }
}

fn sentence_case(text: &str) -> String {
    let mut characters = text.chars();
    match characters.next() {
        Some(first) => first.to_uppercase().collect::<String>() + characters.as_str(),
        None => String::new(),
    }
}

fn place(host: &str) -> &'static str {
    if host == "web" { "in the browser" } else { "here" }
}

fn next_step(kind: &Kind, host: &str) -> String {
    host_entry(kind, host)
        .next_step
        .as_ref()
        .map(|step| format!(" {step}"))
        .unwrap_or_default()
}

/// "This PDF is 600.0 MB. EditFiles opens PDFs up to 512.0 MB here. Use a smaller PDF."
pub fn too_large_at_open(kind_key: &str, host: &str, size: u64) -> String {
    let Some(kind) = limits().kinds.get(kind_key) else {
        return format!("This file is {} and cannot be opened.", format_bytes(size));
    };
    let Some(cap) = host_entry(kind, host).open_bytes else {
        return format!("This {} is {}.", kind.label, format_bytes(size));
    };
    format!(
        "This {} is {}. EditFiles opens {} up to {} {}.{}",
        kind.label,
        format_bytes(size),
        kind.plural,
        format_bytes(cap),
        place(host),
        next_step(kind, host)
    )
}

/// "Split Every Page works on PDFs up to 500 pages in the browser."
pub fn too_large_for_operation(operation_key: &str, host: &str, cap: Option<u64>) -> String {
    let Some(operation) = limits().operations.get(operation_key) else {
        return "This operation cannot run on this file.".into();
    };
    let Some(kind) = limits().kinds.get(&operation.kind) else {
        return "This operation cannot run on this file.".into();
    };
    let Some(limit) = cap.or_else(|| operation_limit(operation_key, host)) else {
        return format!("{} cannot run on this file.", operation.label);
    };
    format!(
        "{} works on {} up to {}{}.",
        operation.label,
        kind.plural,
        format_limit(&operation.unit, limit),
        if host == "web" { " in the browser" } else { "" }
    )
}

/// Refuse before a read, copy or decode. None when the file is within the limit.
pub fn check_open(kind: &str, host: &str, size: u64) -> Result<(), String> {
    match open_limit(kind, host) {
        Some(cap) if size > cap => Err(too_large_at_open(kind, host, size)),
        _ => Ok(()),
    }
}

/// Refuse one operation before it starts. None when the file is within the limit.
pub fn check_operation(operation: &str, host: &str, size: u64) -> Result<(), String> {
    match operation_limit(operation, host) {
        Some(cap) if size > cap => Err(too_large_for_operation(operation, host, Some(cap))),
        _ => Ok(()),
    }
}

/// The open check for a path whose kind and extension are already known.
pub fn check_open_file(kind: &str, extension: &str, host: &str, size: u64) -> Result<(), String> {
    match kind {
        "text" => check_open("text", host, size),
        "table" if matches!(extension, "xlsx" | "xls" | "ods") => {
            check_operation("table.workbook", host, size)
        }
        "document" if extension == "rtf" => check_operation("document.rtf", host, size),
        "document" => check_open("document", host, size),
        "pdf" => check_open("pdf", host, size),
        "archive" => check_open("archive", host, size),
        _ => Ok(()),
    }
}

/// The words Help uses, so the native Help and the size checks cannot drift apart.
#[allow(dead_code)]
pub fn sizes_help(host: &str) -> String {
    let mut lines = Vec::new();
    let mut kinds: Vec<_> = limits().kinds.iter().collect();
    kinds.sort_by_key(|(key, _)| *key);
    for (_, kind) in kinds {
        if let Some(cap) = host_entry(kind, host).open_bytes {
            lines.push(format!("{}: up to {}.", sentence_case(&kind.plural), format_bytes(cap)));
        }
    }
    let mut operations: Vec<_> = limits().operations.iter().collect();
    operations.sort_by_key(|(key, _)| *key);
    for (key, operation) in operations {
        if let Some(cap) = operation_limit(key, host) {
            let plural = limits()
                .kinds
                .get(&operation.kind)
                .map(|kind| kind.plural.as_str())
                .unwrap_or("files");
            lines.push(format!(
                "{}: {} up to {}.",
                operation.label,
                plural,
                format_limit(&operation.unit, cap)
            ));
        }
    }
    format!(
        "These are the limits {}. {}",
        if host == "web" { "in the browser" } else { "in the desktop app" },
        lines.join(" ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_shared_json() {
        assert_eq!(open_limit("pdf", "native"), Some(2 * 1024 * 1024 * 1024));
        assert_eq!(open_limit("pdf", "web"), Some(2 * 1024 * 1024 * 1024));
        assert_eq!(open_limit("video", "native"), None);
        assert_eq!(open_limit("archive", "native"), None);
        assert_eq!(operation_limit("pdf.split", "web"), Some(500));
        assert_eq!(operation_limit("archive.extractFiles", "native"), Some(100_000));
        assert_eq!(read_only_above("text"), Some(64 * 1024 * 1024));
    }

    #[test]
    fn formats_like_the_typescript_helper() {
        assert_eq!(format_bytes(0), "0 B");
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(1536), "2 KB");
        assert_eq!(format_bytes(5 * 1024 * 1024), "5.0 MB");
        assert_eq!(format_bytes((3.4 * 1024.0 * 1024.0 * 1024.0) as u64), "3.4 GB");
        assert_eq!(format_count(1204), "1,204");
        assert_eq!(format_count(50000), "50,000");
        assert_eq!(format_limit("pages", 500), "500 pages");
        assert_eq!(format_limit("files", 1), "1 file");
        assert_eq!(format_limit("megapixels", 40), "40 MP");
    }

    #[test]
    fn builds_the_agreed_open_message() {
        assert_eq!(
            too_large_at_open("pdf", "native", 3 * 1024 * 1024 * 1024),
            "This PDF is 3.0 GB. EditFiles opens PDFs up to 2.0 GB here. Use a smaller PDF."
        );
        assert!(check_open("pdf", "web", 3 * 1024 * 1024 * 1024)
            .unwrap_err()
            .contains("Open it in the desktop app."));
    }

    #[test]
    fn builds_the_agreed_operation_message() {
        assert_eq!(
            too_large_for_operation("pdf.split", "web", None),
            "Split Every Page works on PDFs up to 500 pages in the browser."
        );
    }
}
