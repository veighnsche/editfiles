use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const TEMPLATE: &str = include_str!("../templates/generator.typ");
const TABLE_TEMPLATE: &str = include_str!("../templates/table.typ");
const MARKDOWN_TEMPLATE: &str = include_str!("../templates/markdown.typ");
const MAX_DATA_BYTES: usize = 256 * 1024;
static TYPST_VERSION_CACHE: OnceLock<String> = OnceLock::new();
static STAGE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize)]
pub struct GeneratorPreview {
    pub path: String,
    pub bytes: u64,
    pub pages: usize,
    pub engine: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct QrResult {
    pub path: String,
    pub bytes: u64,
}

fn tool_path(app: &AppHandle, name: &str) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    {
        let environment_key = format!("EDITFILES_{}", name.to_ascii_uppercase());
        if let Ok(value) = std::env::var(&environment_key) {
            let path = PathBuf::from(value);
            if path.is_file() {
                return Some(path);
            }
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
                return Some(candidate);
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
                return Some(path);
            }
        }

        // Dev-only fallback: let the process search PATH.
        return Some(PathBuf::from(name));
    }

    #[cfg(not(debug_assertions))]
    None
}

fn cache_root(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|_| "The generator cache folder is unavailable.".to_string())?
        .join("generator");
    fs::create_dir_all(&directory)
        .map_err(|_| "The generator cache folder could not be created.".to_string())?;
    Ok(directory)
}

fn typst_command(typst: &Path) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(typst);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn engine_version(typst: &Path) -> String {
    TYPST_VERSION_CACHE
        .get_or_init(|| {
            typst_command(typst)
                .arg("--version")
                .output()
                .ok()
                .filter(|output| output.status.success())
                .map(|output| {
                    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
                    let short = raw.split(" (").next().unwrap_or(&raw).to_string();
                    short.replacen("typst", "Typst", 1)
                })
                .filter(|version| !version.is_empty())
                .unwrap_or_else(|| "Typst".into())
        })
        .clone()
}

fn prune_generator_cache(root: &Path, keep: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let now = SystemTime::now();
    let max_age = Duration::from_secs(10 * 60);
    let mut work_dirs: Vec<(SystemTime, PathBuf)> = Vec::new();
    let mut qr_files: Vec<(SystemTime, PathBuf)> = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .unwrap_or(UNIX_EPOCH);
        if name.starts_with("work-") {
            work_dirs.push((modified, path));
        } else if name.starts_with("qr-") && name.ends_with(".png") {
            qr_files.push((modified, path));
        }
    }

    work_dirs.sort_by(|a, b| b.0.cmp(&a.0));
    for (index, (modified, path)) in work_dirs.into_iter().enumerate() {
        let old = now.duration_since(modified).unwrap_or_default() > max_age;
        if index >= 8 && old {
            let _ = fs::remove_dir_all(path);
        }
    }

    qr_files.sort_by(|a, b| b.0.cmp(&a.0));
    for (index, (modified, path)) in qr_files.into_iter().enumerate() {
        let old = now.duration_since(modified).unwrap_or_default() > max_age;
        if index >= 16 && old {
            let _ = fs::remove_file(path);
        }
    }
}

#[tauri::command]
pub fn generate_preview(
    app: AppHandle,
    kind: String,
    data: String,
) -> Result<GeneratorPreview, String> {
    if !matches!(kind.as_str(), "invoice" | "receipt" | "quote" | "resume" | "document") {
        return Err("That document type is not supported.".into());
    }
    if data.len() > MAX_DATA_BYTES {
        return Err("The document data is too large.".into());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(&data).map_err(|_| "The document data is not valid JSON.".to_string())?;
    if !parsed.is_object() {
        return Err("The document data must be a JSON object.".into());
    }

    let mut hasher = Sha256::new();
    hasher.update(TEMPLATE.as_bytes());
    hasher.update(b"\n");
    hasher.update(kind.as_bytes());
    hasher.update(b"\n");
    hasher.update(data.as_bytes());
    let mut digest = String::with_capacity(64);
    for byte in hasher.finalize() {
        use std::fmt::Write;
        let _ = write!(digest, "{byte:02x}");
    }
    let key = &digest[..24];

    let root = cache_root(&app)?;
    let work = root.join(format!("work-{key}"));
    let output = work.join("preview.pdf");
    let typst = tool_path(&app, "typst")
        .ok_or_else(|| "The Typst engine could not be found.".to_string())?;

    if !output.is_file() {
        let seq = STAGE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let stage = root.join(format!("stage-{key}-{}-{seq}", std::process::id()));
        let stage_pdf = stage.join("preview.pdf");
        fs::create_dir_all(&stage)
            .map_err(|_| "The generator workspace could not be created.".to_string())?;
        let compile_result = (|| -> Result<(), String> {
            fs::write(stage.join("data.json"), &data)
                .map_err(|_| "The document data could not be written.".to_string())?;
            fs::write(stage.join("main.typ"), TEMPLATE)
                .map_err(|_| "The document template could not be written.".to_string())?;

            let missing_message = if cfg!(debug_assertions) {
                "The Typst engine is not installed on this computer. Install it or set EDITFILES_TYPST."
            } else {
                "The bundled Typst engine could not be started."
            };

            let result = typst_command(&typst)
                .arg("compile")
                .arg("--ignore-system-fonts")
                .arg("--root")
                .arg(&stage)
                .arg(stage.join("main.typ"))
                .arg(&stage_pdf)
                .output()
                .map_err(|_| missing_message.to_string())?;
            if !result.status.success() {
                let error = String::from_utf8_lossy(&result.stderr);
                let message = error
                    .lines()
                    .find(|line| !line.trim().is_empty())
                    .unwrap_or("the template did not compile");
                return Err(format!("The document could not be generated: {message}"));
            }
            fs::create_dir_all(&work)
                .map_err(|_| "The generator workspace could not be created.".to_string())?;
            fs::rename(&stage_pdf, &output)
                .map_err(|_| "The generated PDF could not be finalized.".to_string())?;
            Ok(())
        })();
        let _ = fs::remove_dir_all(&stage);
        compile_result?;
    }

    prune_generator_cache(&root, &work);

    let info = crate::documents::inspect_pdf(&output)?;
    Ok(GeneratorPreview {
        path: output.to_string_lossy().to_string(),
        bytes: info.size,
        pages: info.pages,
        engine: engine_version(&typst),
    })
}

/// Typeset a sheet as a PDF at `destination` with the table template. `data` is
/// core-table's `typst_table_data`.
pub(crate) fn typeset_table(app: &AppHandle, data: &str, destination: &Path) -> Result<u64, String> {
    typeset_with(app, TABLE_TEMPLATE, data, destination, "the table did not typeset")
}

/// Typeset Markdown as a PDF at `destination`. `data` is `{ title, body }` with core-text's
/// Typst markup as the body.
pub(crate) fn typeset_markdown(app: &AppHandle, data: &str, destination: &Path) -> Result<u64, String> {
    typeset_with(app, MARKDOWN_TEMPLATE, data, destination, "the document did not typeset")
}

fn typeset_with(app: &AppHandle, template: &str, data: &str, destination: &Path, fallback: &str) -> Result<u64, String> {
    let typst = tool_path(app, "typst").ok_or_else(|| "The Typst engine could not be found.".to_string())?;
    let seq = STAGE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let stage = cache_root(app)?.join(format!("table-{}-{seq}", std::process::id()));
    fs::create_dir_all(&stage).map_err(|_| "The PDF workspace could not be created.".to_string())?;
    let result = (|| -> Result<u64, String> {
        fs::write(stage.join("data.json"), data).map_err(|_| "The table could not be written.".to_string())?;
        fs::write(stage.join("main.typ"), template).map_err(|_| "The PDF template could not be written.".to_string())?;
        let pdf = stage.join("table.pdf");
        let output = typst_command(&typst)
            .arg("compile")
            .arg("--ignore-system-fonts")
            .arg("--root")
            .arg(&stage)
            .arg(stage.join("main.typ"))
            .arg(&pdf)
            .output()
            .map_err(|_| "The bundled Typst engine could not be started.".to_string())?;
        if !output.status.success() {
            let error = String::from_utf8_lossy(&output.stderr);
            let message = error.lines().find(|line| !line.trim().is_empty()).unwrap_or(fallback);
            return Err(format!("The PDF could not be made: {message}"));
        }
        let temp = crate::files::temp_sibling_with_ext(destination, "pdf")?;
        fs::copy(&pdf, &temp).map_err(|_| "The PDF could not be written.".to_string())?;
        crate::files::finish_atomic(&temp, destination)
    })();
    let _ = fs::remove_dir_all(&stage);
    result
}

fn write_qr(text: &str, format: &str, path: &Path, size: u32) -> Result<u64, String> {
    if text.trim().is_empty() {
        return Err("Type something to encode first.".into());
    }
    if text.len() > 4096 {
        return Err("The QR text is limited to 4 KB.".into());
    }
    if !matches!(format, "png" | "svg") {
        return Err("Choose PNG or SVG.".into());
    }

    let pixels = size.clamp(128, 2048);
    let code = qrcode::QrCode::new(text.as_bytes())
        .map_err(|_| "This text is too long for a QR code.".to_string())?;

    let temp = crate::files::temp_sibling_with_ext(path, format)?;
    if format == "svg" {
        let svg = code
            .render::<qrcode::render::svg::Color>()
            .min_dimensions(pixels, pixels)
            .quiet_zone(true)
            .build();
        if let Err(_) = fs::write(&temp, svg) {
            let _ = fs::remove_file(&temp);
            return Err("The QR image could not be written.".into());
        }
    } else {
        let image = code
            .render::<image::Luma<u8>>()
            .min_dimensions(pixels, pixels)
            .quiet_zone(true)
            .build();
        if let Err(_) = image.save(&temp) {
            let _ = fs::remove_file(&temp);
            return Err("The QR image could not be written.".into());
        }
    }

    crate::files::finish_atomic(&temp, path)
}

#[tauri::command]
pub fn generate_qr(
    text: String,
    format: String,
    destination: String,
    size: u32,
) -> Result<QrResult, String> {
    let mut path = PathBuf::from(&destination);
    if path.extension().is_none() {
        path.set_extension(&format);
    }
    let bytes = write_qr(&text, &format, &path, size)?;
    Ok(QrResult {
        path: path.to_string_lossy().to_string(),
        bytes,
    })
}

#[tauri::command]
pub fn preview_qr(app: AppHandle, text: String, size: u32) -> Result<QrResult, String> {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hasher.update(b"\n");
    hasher.update(size.to_le_bytes());
    let mut digest = String::with_capacity(64);
    for byte in hasher.finalize() {
        use std::fmt::Write;
        let _ = write!(digest, "{byte:02x}");
    }
    let root = cache_root(&app)?;
    let path = root.join(format!("qr-{}.png", &digest[..24]));
    let bytes = write_qr(&text, "png", &path, size)?;
    prune_generator_cache(&root, &path);
    Ok(QrResult {
        path: path.to_string_lossy().to_string(),
        bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    fn temp_dir() -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "editfiles-generator-{}-{stamp}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("temp dir");
        path
    }

    fn sample_data(kind: &str) -> String {
        serde_json::json!({
            "kind": kind,
            "title": "Invoice",
            "number": "INV-1042",
            "date": "March 14, 2026",
            "due": "April 14, 2026",
            "currency": "$",
            "from": {"name": "Northwind Studio", "lines": ["1200 Market Street"]},
            "to": {"name": "Acme Corporation", "lines": ["Accounts Payable"]},
            "items": [
                {"description": "Discovery workshop", "quantity": 2, "rate": 450},
                {"description": "Logo system", "quantity": 1, "rate": 1800}
            ],
            "discount": 5,
            "taxRate": 8.5,
            "notes": "Payment by bank transfer.",
            "paper": "a4",
            "paymentMethod": "Card",
            "document": {"title": "Project update", "paragraphs": ["First paragraph.", "Second paragraph."]},
            "resume": {
                "name": "Avery Morgan",
                "role": "Product Designer",
                "email": "avery@example.com",
                "phone": "+1 415 555 0134",
                "location": "San Francisco, CA",
                "summary": "Product designer with eight years of experience.",
                "experience": [
                    {"role": "Senior Product Designer", "company": "Northwind Studio", "period": "2022 — present", "details": "Led the design system."}
                ]
            }
        })
        .to_string()
    }

    #[test]
    fn generates_document_pdfs() {
        let Some(typst) = tool_path_for_test() else {
            eprintln!("Typst is not installed; generator compile check skipped.");
            return;
        };
        for kind in ["invoice", "receipt", "quote", "resume", "document"] {
            let directory = temp_dir().join(kind);
            fs::create_dir_all(&directory).expect("work dir");
            fs::write(directory.join("data.json"), sample_data(kind)).expect("data");
            fs::write(directory.join("main.typ"), TEMPLATE).expect("template");
            let output = directory.join("preview.pdf");
            let result = Command::new(&typst)
                .arg("compile")
                .arg("--ignore-system-fonts")
                .arg("--root")
                .arg(&directory)
                .arg(directory.join("main.typ"))
                .arg(&output)
                .output()
                .expect("typst run");
            assert!(
                result.status.success(),
                "{kind} failed: {}",
                String::from_utf8_lossy(&result.stderr)
            );
            let info = crate::documents::inspect_pdf(&output).expect("inspect");
            assert_eq!(info.pages, 1);
            let _ = fs::remove_dir_all(directory);
        }
    }

    fn tool_path_for_test() -> Option<PathBuf> {
        let bundled = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/bin/typst");
        if bundled.is_file() {
            return Some(bundled);
        }
        for candidate in [
            "/opt/homebrew/bin/typst",
            "/usr/local/bin/typst",
            "/usr/bin/typst",
        ] {
            let path = PathBuf::from(candidate);
            if path.is_file() {
                return Some(path);
            }
        }
        Command::new("typst")
            .arg("--version")
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|_| PathBuf::from("typst"))
    }

    #[test]
    fn generates_negative_amounts_and_resume_without_items() {
        let Some(typst) = tool_path_for_test() else {
            return;
        };
        let directory = temp_dir().join("negative-money");
        fs::create_dir_all(&directory).expect("work dir");
        let negative_invoice = serde_json::json!({
            "kind": "invoice",
            "title": "Credit Note",
            "number": "CN-1",
            "date": "March 14, 2026",
            "due": "",
            "currency": "$",
            "from": {"name": "Studio", "lines": []},
            "to": {"name": "Client", "lines": []},
            "items": [
                {"description": "Small credit", "quantity": 1, "rate": -0.5},
                {"description": "Large credit", "quantity": 1, "rate": -100}
            ],
            "discount": 0,
            "taxRate": 0,
            "notes": "",
            "resume": {}
        })
        .to_string();
        fs::write(directory.join("data.json"), negative_invoice).expect("data");
        fs::write(directory.join("main.typ"), TEMPLATE).expect("template");
        let output = directory.join("preview.pdf");
        let result = Command::new(&typst)
            .args(["compile", "--ignore-system-fonts", "--root"])
            .arg(&directory)
            .arg(directory.join("main.typ"))
            .arg(&output)
            .output()
            .expect("typst run");
        assert!(
            result.status.success(),
            "negative invoice failed: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_eq!(crate::documents::inspect_pdf(&output).expect("inspect").pages, 1);

        // Resume without `items` key should also compile cleanly.
        let resume_only = serde_json::json!({
            "kind": "resume",
            "currency": "$",
            "resume": {
                "name": "Avery Morgan",
                "role": "Designer",
                "email": "avery@example.com",
                "phone": "",
                "location": "",
                "summary": "",
                "experience": []
            }
        })
        .to_string();
        fs::write(directory.join("data.json"), resume_only).expect("resume data");
        let resume_out = directory.join("resume.pdf");
        let result = Command::new(&typst)
            .args(["compile", "--ignore-system-fonts", "--root"])
            .arg(&directory)
            .arg(directory.join("main.typ"))
            .arg(&resume_out)
            .output()
            .expect("typst resume run");
        assert!(
            result.status.success(),
            "resume without items failed: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn writes_qr_png_and_svg() {
        let directory = temp_dir();
        let png = directory.join("code.png");
        let svg = directory.join("code.svg");
        let code = qrcode::QrCode::new(b"https://example.com").expect("qr");
        let image = code
            .render::<image::Luma<u8>>()
            .min_dimensions(256, 256)
            .quiet_zone(true)
            .build();
        image.save(&png).expect("png");
        let svg_text = code
            .render::<qrcode::render::svg::Color>()
            .min_dimensions(256, 256)
            .quiet_zone(true)
            .build();
        fs::write(&svg, svg_text).expect("svg");
        assert!(fs::metadata(&png).expect("png meta").len() > 0);
        assert!(fs::metadata(&svg).expect("svg meta").len() > 0);
        let _ = fs::remove_dir_all(directory);
    }
}
