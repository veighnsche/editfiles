mod archives;
mod batch_files;
mod documents;
mod files;
mod generator;
mod images;
mod macos_window;
mod media;
mod media_batch;
mod media_edit;
mod media_jobs;
mod media_preview;
mod office;
mod recents;
mod reveal;
mod save_in_place;
mod tables;

use files::FileInfo;
use documents::label_for_path;
use recents::AppState;
use std::path::Path;
use std::sync::Mutex;

#[tauri::command]
fn os_name() -> &'static str {
    std::env::consts::OS
}

static PENDING_OPEN_FILES: Mutex<Vec<std::path::PathBuf>> = Mutex::new(Vec::new());

fn open_paths(app: &tauri::AppHandle, paths: &[std::path::PathBuf]) {
    use tauri::Manager;

    if let Some(state) = app.try_state::<AppState>() {
        for path in paths {
            let _ = open_file(app, state.inner(), path);
        }
    } else if let Ok(mut pending) = PENDING_OPEN_FILES.lock() {
        pending.extend(paths.iter().cloned());
    }
}

fn paths_from_arguments_in_cwd(
    arguments: impl Iterator<Item = String>,
    cwd: Option<&Path>,
) -> Vec<std::path::PathBuf> {
    arguments
        .filter(|argument| !argument.starts_with('-'))
        .map(|argument| {
            let candidate = std::path::PathBuf::from(argument);
            if candidate.is_relative() {
                if let Some(base) = cwd {
                    return base.join(candidate);
                }
            }
            candidate
        })
        .filter(|path| path.is_file())
        .collect()
}

fn paths_from_arguments(arguments: impl Iterator<Item = String>) -> Vec<std::path::PathBuf> {
    paths_from_arguments_in_cwd(arguments, None)
}

fn open_argument_files(app: &tauri::AppHandle) {
    let paths = paths_from_arguments(std::env::args().skip(1));
    open_paths(app, &paths);
}

#[cfg(target_os = "macos")]
fn open_url_files(app: &tauri::AppHandle, urls: &[tauri::Url]) {
    let paths: Vec<std::path::PathBuf> = urls
        .iter()
        .filter_map(|url| url.to_file_path().ok())
        .collect();
    open_paths(app, &paths);
}

fn document_window_config(
    app: &tauri::AppHandle,
    label: String,
    title: String,
) -> Result<tauri::utils::config::WindowConfig, String> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .or_else(|| app.config().app.windows.first())
        .cloned()
        .ok_or_else(|| "Missing main window configuration".to_string())?;

    config.label = label;
    config.title = title;
    config.center = false;
    config.x = None;
    config.y = None;
    Ok(config)
}

fn focus_existing(app: &tauri::AppHandle, label: &str) -> bool {
    use tauri::Manager;

    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        true
    } else {
        false
    }
}

fn position_document_window(app: &tauri::AppHandle, config: &mut tauri::utils::config::WindowConfig) {
    use tauri::Manager;

    let anchor = app
        .webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| app.get_webview_window("main"));

    if let Some(anchor) = anchor {
        if let (Ok(position), Ok(scale)) = (anchor.outer_position(), anchor.scale_factor()) {
            let mut x = position.x as f64 / scale + 28.0;
            let mut y = position.y as f64 / scale + 28.0;
            if let Ok(Some(monitor)) = anchor.current_monitor() {
                let monitor_position =
                    monitor.position().to_logical::<f64>(monitor.scale_factor());
                let monitor_size = monitor.size().to_logical::<f64>(monitor.scale_factor());
                let max_x = (monitor_position.x + monitor_size.width - config.width - 16.0)
                    .max(monitor_position.x + 16.0);
                let max_y = (monitor_position.y + monitor_size.height - config.height - 16.0)
                    .max(monitor_position.y + 28.0);
                x = x.clamp(monitor_position.x + 16.0, max_x);
                y = y.clamp(monitor_position.y + 28.0, max_y);
            }
            config.x = Some(x);
            config.y = Some(y);
        }
    }
}

fn build_document_window(
    app: &tauri::AppHandle,
    label: String,
    title: String,
    script: String,
) -> Result<(), String> {
    let mut config = document_window_config(app, label, title)?;
    position_document_window(app, &mut config);

    tauri::WebviewWindowBuilder::from_config(app, &config)
        .map_err(|error| error.to_string())?
        .initialization_script(script)
        .build()
        .map_err(|error| error.to_string())?;

    Ok(())
}

fn document_script(payload: &serde_json::Value) -> String {
    #[cfg(debug_assertions)]
    if let Ok(tool) = std::env::var("EF_PDF_TOOL") {
        if matches!(tool.as_str(), "combine" | "split" | "rotate") {
            return format!(
                "window.__EF_DOC = {payload}; window.__EF_PDF_TOOL = {tool:?};"
            );
        }
    }
    format!("window.__EF_DOC = {payload};")
}

/// Untitled documents live here until their first Save puts them somewhere real.
fn untitled_root(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("untitled"))
        .map_err(|_| "The app data folder is unavailable.".to_string())
}

/// Remove untitled documents left by earlier sessions.
fn clean_untitled(app: &tauri::AppHandle) {
    if let Ok(root) = untitled_root(app) {
        let _ = std::fs::remove_dir_all(root);
    }
}

static UNTITLED_WINDOWS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// A blank text document or spreadsheet in its own window, not yet saved anywhere, like
/// File > New in TextEdit. The first Save asks where it goes (`adopt_untitled`).
#[tauri::command]
fn new_untitled(app: tauri::AppHandle, kind: String) -> Result<(), String> {
    let (name, contents, file_kind, extension) = match kind.as_str() {
        "text" => ("Untitled.txt", "", "text", "txt"),
        "spreadsheet" => ("Untitled.csv", ",,\n,,\n,,\n", "table", "csv"),
        _ => return Err("EditFiles can't make that kind of document.".into()),
    };
    let count = UNTITLED_WINDOWS.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    let folder = untitled_root(&app)?.join(count.to_string());
    std::fs::create_dir_all(&folder).map_err(|_| "The new document could not be created.".to_string())?;
    let path = folder.join(name);
    std::fs::write(&path, contents).map_err(|_| "The new document could not be created.".to_string())?;
    let path_text = path.to_string_lossy().to_string();
    let display = if count == 1 { name.to_string() } else { name.replacen(".", &format!(" {count}."), 1) };
    let payload = serde_json::json!({
        "kind": "file",
        "path": path_text,
        "name": display,
        "size": contents.len(),
        "fileKind": file_kind,
        "extension": extension,
        "pages": 0,
        "entries": [],
        "detail": "",
        "untitled": true
    });
    build_document_window(&app, format!("untitled-{count}"), display, document_script(&payload))
}

/// After an untitled document's first Save: `path` is now the window's file.
#[tauri::command]
fn adopt_untitled(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    window: tauri::WebviewWindow,
    path: String,
) -> Result<FileInfo, String> {
    use tauri::{Emitter, Manager};
    let info: FileInfo = files::inspect_file(Path::new(&path))?;
    files::protect_original(Path::new(&info.path));
    let _ = app.asset_protocol_scope().allow_file(Path::new(&info.path));
    let _ = window.set_title(&info.name);
    macos_window::set_represented_file(&window, &info.path);
    if let Ok(mut connection) = state.db.lock() {
        let _ = recents::record_meta(&mut connection, &info.path, &info.name, info.size, info.pages);
    }
    let _ = app.emit("recents-updated", ());
    Ok(info)
}

fn open_sample(app: &tauri::AppHandle, doc: &str) -> Result<(), String> {
    if doc.is_empty()
        || doc.len() > 64
        || !doc
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        return Err("Invalid document id".into());
    }

    let label = format!("doc-{doc}");
    if focus_existing(app, &label) {
        return Ok(());
    }

    let payload = serde_json::json!({ "kind": "sample", "id": doc });
    let script = document_script(&payload);
    build_document_window(app, label, format!("EditFiles: {doc}"), script)
}

fn open_file(app: &tauri::AppHandle, state: &AppState, path: &Path) -> Result<(), String> {
    use tauri::{Emitter, Manager};

    let info: FileInfo = files::inspect_file(path)?;
    files::protect_original(Path::new(&info.path));
    let _ = app.asset_protocol_scope().allow_file(Path::new(&info.path));
    let label = label_for_path(&info.path);
    if focus_existing(app, &label) {
        return Ok(());
    }

    let payload = serde_json::json!({
        "kind": "file",
        "path": info.path,
        "name": info.name,
        "size": info.size,
        "fileKind": info.kind,
        "extension": info.extension,
        "pages": info.pages,
        "entries": info.entries,
        "detail": info.detail
    });
    let script = document_script(&payload);

    build_document_window(app, label.clone(), info.name.clone(), script)?;
    if let Some(window) = app.get_webview_window(&label) {
        macos_window::set_represented_file(&window, &info.path);
    }

    if let Ok(mut connection) = state.db.lock() {
        let _ = recents::record_meta(
            &mut connection,
            &info.path,
            &info.name,
            info.size,
            info.pages,
        );
    }
    let _ = app.emit("recents-updated", ());
    Ok(())
}

#[tauri::command]
fn open_document(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    doc: Option<String>,
    path: Option<String>,
) -> Result<(), String> {
    if let Some(path) = path {
        open_file(&app, state.inner(), Path::new(&path))
    } else if let Some(doc) = doc {
        open_sample(&app, &doc)
    } else {
        Err("No document specified.".into())
    }
}

/// Labels of windows whose workspace holds edits that were not saved to a file.
static UNSAVED_WINDOWS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
    std::sync::OnceLock::new();

fn unsaved_windows() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    UNSAVED_WINDOWS.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

#[tauri::command]
fn set_window_unsaved(window: tauri::Window, unsaved: bool) {
    macos_window::set_document_edited(&window, unsaved);
    if let Ok(mut set) = unsaved_windows().lock() {
        if unsaved {
            set.insert(window.label().to_string());
        } else {
            set.remove(window.label());
        }
    }
}

/// Quit, but let every window with unsaved edits ask first. Each of those windows runs its
/// close guard; once the last of them has closed the app exits. Cancelling any prompt
/// (`cancel_quit`) abandons the quit and leaves every window as it was.
fn request_quit(app: &tauri::AppHandle) {
    use tauri::Manager;
    let dirty: Vec<String> = unsaved_windows()
        .lock()
        .map(|set| set.iter().cloned().collect())
        .unwrap_or_default();
    if dirty.is_empty() {
        app.exit(0);
        return;
    }
    QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
    for label in dirty {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.set_focus();
            let _ = window.close();
        }
    }
}

#[tauri::command]
fn cancel_quit() {
    QUITTING.store(false, std::sync::atomic::Ordering::SeqCst);
}

fn window_destroyed(app: &tauri::AppHandle, label: &str) {
    let now_clean = unsaved_windows()
        .lock()
        .map(|mut set| {
            set.remove(label);
            set.is_empty()
        })
        .unwrap_or(true);
    if now_clean && QUITTING.swap(false, std::sync::atomic::Ordering::SeqCst) {
        app.exit(0);
    }
}

static QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn copy_pdf(source: String, destination: String) -> Result<u64, String> {
    let source_path = documents::canonical_pdf(Path::new(&source))?;
    let destination_path = Path::new(&destination);
    files::refuse_same_path(&source_path, destination_path)?;
    let temp = files::temp_sibling(destination_path)?;
    if let Err(_) = std::fs::copy(&source_path, &temp) {
        let _ = std::fs::remove_file(&temp);
        return Err("The PDF copy could not be written.".into());
    }
    files::finish_atomic(&temp, destination_path)
}

#[tauri::command]
fn compress_pdf(source: String, destination: String) -> Result<(u64, u64), String> {
    let source_path = documents::canonical_pdf(Path::new(&source))?;
    let destination_path = Path::new(&destination);
    files::refuse_same_path(&source_path, destination_path)?;

    let bytes = std::fs::read(&source_path)
        .map_err(|_| "This PDF could not be read for compression.".to_string())?;
    let compressed = editfiles_core_pdf::compress_pdf(&bytes)?;
    let temp = files::temp_sibling(destination_path)?;
    if std::fs::write(&temp, &compressed).is_err() {
        let _ = std::fs::remove_file(&temp);
        return Err("The compressed copy could not be written.".into());
    }

    let before = std::fs::metadata(&source_path)
        .map_err(|_| "The source size could not be read.".to_string())?
        .len();
    let after = files::finish_atomic(&temp, destination_path)?;

    Ok((before, after))
}

const TEMPLATE_MODES: [(&str, &str); 7] = [
    ("invoice", "New invoice"),
    ("quote", "New quote"),
    ("receipt", "New receipt"),
    ("resume", "New résumé"),
    ("document", "New PDF document"),
    ("qr", "New QR code"),
    ("vcard", "New contact card"),
];

fn generator_script(mode: Option<&str>) -> String {
    match mode {
        Some(mode) => format!("window.__EF_GENERATOR = true; window.__EF_GENERATOR_MODE = {mode:?};"),
        None => "window.__EF_GENERATOR = true;".into(),
    }
}

static GENERATOR_WINDOWS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// Open a Templates window, on `mode` when given. Each call opens its own window, so
/// an invoice and a résumé can be made side by side.
#[tauri::command]
fn open_generator(app: tauri::AppHandle, mode: Option<String>) -> Result<(), String> {
    #[cfg(debug_assertions)]
    let mode = mode.or_else(|| std::env::var("EF_GENERATOR_MODE").ok());
    let entry = mode
        .as_deref()
        .and_then(|value| TEMPLATE_MODES.iter().find(|(id, _)| *id == value));
    let count = GENERATOR_WINDOWS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let label = if count == 0 { "generator".to_string() } else { format!("generator-{count}") };
    build_document_window(
        &app,
        label,
        entry.map(|(_, title)| *title).unwrap_or("Templates").into(),
        generator_script(entry.map(|(id, _)| *id)),
    )
}

#[tauri::command]
fn merge_pdfs(sources: Vec<String>, destination: String) -> Result<(usize, u64), String> {
    let destination_path = Path::new(&destination);
    let mut canonical_sources = Vec::with_capacity(sources.len());
    for source in &sources {
        let canonical = documents::canonical_pdf(Path::new(source))?;
        files::refuse_same_path(&canonical, destination_path)?;
        canonical_sources.push(canonical);
    }
    documents::merge_pdfs(&canonical_sources, destination_path)
}

#[tauri::command]
fn extract_pdf_pages(
    source: String,
    destination: String,
    pages: Vec<u32>,
) -> Result<u64, String> {
    let source_path = documents::canonical_pdf(Path::new(&source))?;
    let destination_path = Path::new(&destination);
    files::refuse_same_path(&source_path, destination_path)?;
    documents::extract_pdf_pages(&source_path, destination_path, &pages)
}

#[tauri::command]
fn rotate_pdf(
    source: String,
    destination: String,
    pages: Vec<u32>,
    degrees: i64,
) -> Result<u64, String> {
    let source_path = documents::canonical_pdf(Path::new(&source))?;
    let destination_path = Path::new(&destination);
    files::refuse_same_path(&source_path, destination_path)?;
    documents::rotate_pdf_pages(&source_path, destination_path, &pages, degrees)
}

#[tauri::command]
fn split_pdf(source: String, destination: String) -> Result<(usize, u64), String> {
    let source_path = documents::canonical_pdf(Path::new(&source))?;
    documents::split_pdf(&source_path, Path::new(&destination))
}

const MAX_BASE64_EXPORT_BYTES: usize = 128 * 1024 * 1024;
const MAX_BASE64_ENCODED_LEN: usize = 180 * 1024 * 1024;

#[tauri::command]
fn write_base64_file(
    destination: String,
    data: String,
    source: Option<String>,
) -> Result<u64, String> {
    use base64::Engine;

    let destination_path = Path::new(&destination);
    if let Some(source) = source {
        if let Ok(canonical_source) = std::fs::canonicalize(Path::new(&source)) {
            files::refuse_same_path(&canonical_source, destination_path)?;
        }
    }

    if data.len() > MAX_BASE64_ENCODED_LEN {
        return Err("The export payload is too large to write safely.".into());
    }

    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "The export data was invalid.".to_string())?;
    if bytes.len() > MAX_BASE64_EXPORT_BYTES {
        return Err("The export payload is too large to write safely.".into());
    }

    files::write_atomic(destination_path, &bytes)
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    files::read_text_file(Path::new(&path))
}

#[tauri::command]
fn copy_file(source: String, destination: String) -> Result<u64, String> {
    files::copy_file(Path::new(&source), Path::new(&destination))
}

#[tauri::command]
fn read_pdf_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let canonical = documents::canonical_pdf(Path::new(&path))?;
    let bytes = std::fs::read(&canonical)
        .map_err(|_| "This PDF could not be read from disk.".to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn list_archive(app: tauri::AppHandle, path: String) -> Result<archives::ArchiveData, String> {
    archives::list_archive_with(Some(&app), Path::new(&path))
}

#[tauri::command]
fn extract_archive(
    app: tauri::AppHandle,
    path: String,
    destination: String,
) -> Result<archives::ExtractResult, String> {
    archives::extract_archive_with(Some(&app), Path::new(&path), Path::new(&destination))
}

#[tauri::command]
fn create_zip(sources: Vec<String>, destination: String) -> Result<u64, String> {
    archives::create_zip(&sources, Path::new(&destination))
}

#[tauri::command]
fn create_7z(sources: Vec<String>, destination: String) -> Result<u64, String> {
    archives::create_7z(&sources, Path::new(&destination))
}

#[tauri::command]
fn create_tar(
    sources: Vec<String>,
    destination: String,
    gzip: bool,
) -> Result<u64, String> {
    archives::create_tar(&sources, Path::new(&destination), gzip)
}

#[tauri::command]
fn compress_gz(source: String, destination: String) -> Result<u64, String> {
    archives::compress_gz(Path::new(&source), Path::new(&destination))
}

#[tauri::command]
fn read_table(path: String) -> Result<tables::TableData, String> {
    tables::read_table(Path::new(&path))
}

#[tauri::command]
fn write_table_csv(
    destination: String,
    rows: Vec<Vec<String>>,
    source: Option<String>,
    sheet: Option<usize>,
) -> Result<u64, String> {
    let destination_path = Path::new(&destination);
    if let Some(source) = &source {
        if let Ok(canonical_source) = std::fs::canonicalize(Path::new(source)) {
            files::refuse_same_path(&canonical_source, destination_path)?;
        }
    }
    // A sheet index means the editor holds only a preview of that sheet: merge the edits
    // with the rows and columns that were never loaded, read fresh from the source.
    let rows = match (&source, sheet) {
        (Some(source), Some(sheet)) => tables::rows_for_export(Path::new(source), sheet, &rows)?,
        _ => rows,
    };
    tables::write_table_csv(destination_path, &rows)
}

#[tauri::command]
fn read_document_text(path: String) -> Result<String, String> {
    office::read_document_text(Path::new(&path))
}

#[tauri::command]
fn list_recents(state: tauri::State<'_, AppState>) -> Result<Vec<recents::RecentDoc>, String> {
    let connection = state
        .db
        .lock()
        .map_err(|_| "Recent files are unavailable.".to_string())?;
    recents::list(&connection).map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn install_menu(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::menu::{AboutMetadata, MenuBuilder, MenuItemBuilder, SubmenuBuilder};

    let about = AboutMetadata {
        name: Some("EditFiles".into()),
        version: Some(env!("CARGO_PKG_VERSION").into()),
        ..Default::default()
    };

    let new_item = MenuItemBuilder::with_id("new", "New…")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let open = MenuItemBuilder::with_id("open", "Open…")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let save = MenuItemBuilder::with_id("save", "Save")
        .accelerator("CmdOrCtrl+S")
        .build(app)?;
    let save_copy = MenuItemBuilder::with_id("save-copy", "Save a Copy…")
        .accelerator("CmdOrCtrl+Shift+S")
        .build(app)?;
    let export = MenuItemBuilder::with_id("export", "Export…")
        .accelerator("CmdOrCtrl+Shift+E")
        .build(app)?;
    let revert = MenuItemBuilder::with_id("revert", "Revert to Original").build(app)?;
    let print = MenuItemBuilder::with_id("print", "Print…")
        .accelerator("CmdOrCtrl+P")
        .build(app)?;
    let close_file = MenuItemBuilder::with_id("close-file", "Close Window")
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let undo = MenuItemBuilder::with_id("undo", "Undo")
        .accelerator("CmdOrCtrl+Z")
        .build(app)?;
    let redo = MenuItemBuilder::with_id("redo", "Redo")
        .accelerator("CmdOrCtrl+Shift+Z")
        .build(app)?;
    let search = MenuItemBuilder::with_id("search", "Search…")
        .accelerator("CmdOrCtrl+K")
        .build(app)?;
    let theme = MenuItemBuilder::with_id("toggle-theme", "Appearance").build(app)?;
    let help = MenuItemBuilder::with_id("help", "EditFiles help").build(app)?;
    let shortcuts = MenuItemBuilder::with_id("shortcuts", "Keyboard shortcuts").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit EditFiles")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;

    let app_menu = SubmenuBuilder::new(app, "EditFiles")
        .about(Some(about))
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;

    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&new_item)
        .item(&open)
        .item(&save)
        .item(&save_copy)
        .item(&export)
        .item(&revert)
        .separator()
        .item(&print)
        .separator()
        .item(&close_file)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .item(&undo)
        .item(&redo)
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&search)
        .item(&theme)
        .separator()
        .fullscreen()
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .bring_all_to_front()
        .build()?;

    let help_menu = SubmenuBuilder::new(app, "Help")
        .item(&help)
        .item(&shortcuts)
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &window_menu,
            &help_menu,
        ])
        .build()?;

    app.set_menu(menu)?;
    Ok(())
}

#[tauri::command]
fn print_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .print()
        .map_err(|_| "The system print dialog could not open.".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    #[cfg(any(target_os = "windows", target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        use tauri::Manager;

        let Some(state) = app.try_state::<AppState>() else {
            return;
        };
        let cwd_path = (!cwd.is_empty()).then(|| Path::new(&cwd));
        for path in paths_from_arguments_in_cwd(argv.iter().skip(1).cloned(), cwd_path) {
            let _ = open_file(app, state.inner(), &path);
        }
    }));

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            os_name,
            open_document,
            list_recents,
            read_pdf_bytes,
            read_text_file,
            copy_file,
            images::inspect_image,
            images::resize_image,
            images::crop_image,
            images::rotate_image,
            images::encode_image,
            images::strip_image_metadata,
            images::batch_images,
            images::batch_resize_images,
            batch_files::batch_files_info,
            batch_files::scan_batch_folder,
            open_generator,
            new_untitled,
            adopt_untitled,
            generator::generate_preview,
            generator::generate_qr,
            generator::preview_qr,
            media::inspect_media,
            media::trim_media,
            media::extract_audio,
            media::extract_frame,
            media::convert_media,
            media_jobs::cancel_media_job,
            media_preview::media_waveform,
            media_preview::media_filmstrip,
            media_preview::media_proxy,
            media_preview::clean_media_cache,
            media_edit::media_apply_edit,
            media_edit::clear_media_session,
            media_batch::batch_media,
            list_archive,
            extract_archive,
            create_zip,
            create_7z,
            create_tar,
            compress_gz,
            read_table,
            write_table_csv,
            read_document_text,
            copy_pdf,
            compress_pdf,
            merge_pdfs,
            extract_pdf_pages,
            rotate_pdf,
            split_pdf,
            write_base64_file,
            print_window,
            set_window_unsaved,
            cancel_quit,
            reveal::reveal_in_finder,
            reveal::open_with_default_app,
            save_in_place::save_text_in_place,
            save_in_place::save_table_in_place,
            save_in_place::replace_with_working,
            save_in_place::revert_to_original
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                use tauri::Manager;
                window_destroyed(window.app_handle(), window.label());
            }
        })
        .setup(|app| {
            use tauri::Manager;

            save_in_place::clean_kept(app.handle());
            clean_untitled(app.handle());

            let db_path = app
                .path()
                .app_data_dir()
                .ok()
                .map(|directory| directory.join("editfiles.sqlite"));

            let connection = db_path
                .as_ref()
                .and_then(|path| {
                    if let Some(parent) = path.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    match recents::open_db(path) {
                        Ok(conn) => Some(conn),
                        Err(error) => {
                            eprintln!(
                                "Warning: could not open recents database at {}: {error}",
                                path.display()
                            );
                            None
                        }
                    }
                })
                .unwrap_or_else(|| {
                    recents::open_memory_db().expect("in-memory recents database")
                });

            app.manage(AppState {
                db: Mutex::new(connection),
            });
            app.manage(media_jobs::MediaJobs::default());
            let prune_handle = app.handle().clone();
            std::thread::spawn(move || {
                media_edit::prune_working_cache(&prune_handle);
                images::prune_image_cache(&prune_handle);
            });

            if std::env::args().any(|argument| argument == "--generator") {
                let _ = open_generator(app.handle().clone(), None);
            }

            let pending: Vec<std::path::PathBuf> = PENDING_OPEN_FILES
                .lock()
                .map(|mut paths| std::mem::take(&mut *paths))
                .unwrap_or_default();
            open_paths(app.handle(), &pending);

            #[cfg(target_os = "macos")]
            install_menu(app.handle())?;

            #[cfg(debug_assertions)]
            if std::env::var("EF_GENERATOR_TEST").is_ok() {
                let _ = open_generator(app.handle().clone(), None);
            }
            #[cfg(debug_assertions)]
            if std::env::var("EF_GENERATOR_EDIT").is_ok() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    if let Some(window) = handle.get_webview_window("generator") {
                        let _ = window.eval(
                            r#"const input = document.querySelector('.gen-form input');
                            if (input) {
                              input.value = 'Reactive Test Studio';
                              input.dispatchEvent(new Event('input', { bubbles: true }));
                            }"#,
                        );
                    }
                });
            }
            #[cfg(debug_assertions)]
            if let Ok(paths) = std::env::var("EF_BATCH_UI_SMOKE") {
                let handle = app.handle().clone();
                let paths: Vec<String> = std::env::split_paths(&paths)
                    .map(|path| path.to_string_lossy().to_string())
                    .collect();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    if let Some(window) = handle.get_webview_window("main") {
                        let payload = serde_json::to_string(&paths).unwrap_or_else(|_| "[]".into());
                        let _ = window.eval(&format!(
                            "window.__EF_OPEN_BATCH && window.__EF_OPEN_BATCH('images', {payload});"
                        ));
                    }
                });
            }

            #[cfg(debug_assertions)]
            if let Ok(destination) = std::env::var("EF_IMAGE_BATCH_SMOKE") {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let source = Path::new(env!("CARGO_MANIFEST_DIR"))
                        .join("../../../fixtures/sample-image.png");
                    let request = images::ImageBatchRequest {
                        sources: vec![source.to_string_lossy().to_string()],
                        destination_directory: destination,
                        width: Some(320),
                        height: None,
                        percent: None,
                        preserve_aspect: true,
                        allow_upscale: false,
                        format: "webp".into(),
                        quality: Some(75),
                    };
                    let result = tauri::async_runtime::block_on(images::batch_images(
                        handle,
                        "batch-smoke".into(),
                        request,
                    ));
                    eprintln!("EF_IMAGE_BATCH_SMOKE: {result:?}");
                });
            }

            #[cfg(debug_assertions)]
            if let Ok(doc) = std::env::var("EF_OPEN_DOC") {
                let _ = open_sample(app.handle(), &doc);
            }
            #[cfg(debug_assertions)]
            if let Ok(source) = std::env::var("EF_MEDIA_TEST") {
                let handle = app.handle().clone();
                let output = std::env::temp_dir().join("editfiles-media-test");
                let _ = std::fs::create_dir_all(&output);
                let info = media::inspect_media(handle.clone(), source.clone());
                eprintln!("EF_MEDIA_INFO: {:?}", info);
                let _ = tauri::async_runtime::block_on(media::trim_media(
                    handle.clone(),
                    "debug-trim".into(),
                    media::TrimRequest {
                        source: source.clone(),
                        destination: output.join("trim.mp4").to_string_lossy().to_string(),
                        start: 0.2,
                        end: 0.8,
                        mode: "copy".into(),
                        format: "source".into(),
                        height: None,
                        quality: "balanced".into(),
                        audio: "keep".into(),
                    },
                ));
                let _ = tauri::async_runtime::block_on(media::extract_audio(
                    handle.clone(),
                    source.clone(),
                    output.join("audio.m4a").to_string_lossy().to_string(),
                ));
                let _ = tauri::async_runtime::block_on(media::extract_frame(
                    handle.clone(),
                    source.clone(),
                    output.join("frame.png").to_string_lossy().to_string(),
                    0.5,
                ));
                let wave = tauri::async_runtime::block_on(
                    media_preview::media_waveform(
                        handle.clone(),
                        source.clone(),
                        "debug-waveform".into(),
                    ),
                );
                eprintln!(
                    "EF_MEDIA_WAVEFORM: {:?}",
                    wave.as_ref().map(|peaks| (peaks.duration, peaks.buckets.len()))
                );
                let strip = tauri::async_runtime::block_on(
                    media_preview::media_filmstrip(
                        handle.clone(),
                        source.clone(),
                        "debug-filmstrip".into(),
                    ),
                );
                eprintln!("EF_MEDIA_FILMSTRIP: {:?}", strip);
                let proxy = tauri::async_runtime::block_on(media_preview::media_proxy(
                    handle.clone(),
                    source.clone(),
                    "debug-proxy".into(),
                ));
                eprintln!("EF_MEDIA_PROXY: {:?}", proxy);
                let edit_session = "debug-media-session";
                let crop = tauri::async_runtime::block_on(media_edit::media_apply_edit(
                    handle.clone(),
                    "debug-edit-crop".into(),
                    edit_session.into(),
                    source.clone(),
                    media_edit::MediaEdit::Crop {
                        x: 100,
                        y: 100,
                        width: 600,
                        height: 400,
                    },
                ));
                eprintln!(
                    "EF_MEDIA_CROP: {:?}",
                    crop.as_ref().map(|item| (item.info.width, item.info.height, item.bytes))
                );
                if let Ok(crop) = &crop {
                    let resize = tauri::async_runtime::block_on(media_edit::media_apply_edit(
                        handle.clone(),
                        "debug-edit-resize".into(),
                        edit_session.into(),
                        crop.path.clone(),
                        media_edit::MediaEdit::Resize {
                            width: None,
                            height: None,
                            percent: Some(50.0),
                            preserve_aspect: true,
                            allow_upscale: false,
                        },
                    ));
                    eprintln!(
                        "EF_MEDIA_RESIZE: {:?}",
                        resize.as_ref().map(|item| (item.info.width, item.info.height))
                    );
                    if let Ok(resize) = &resize {
                        let rotate = tauri::async_runtime::block_on(media_edit::media_apply_edit(
                            handle.clone(),
                            "debug-edit-rotate".into(),
                            edit_session.into(),
                            resize.path.clone(),
                            media_edit::MediaEdit::Rotate {
                                quarter_turns: 1,
                                flip_horizontal: false,
                                flip_vertical: false,
                            },
                        ));
                        eprintln!(
                            "EF_MEDIA_ROTATE: {:?}",
                            rotate.as_ref().map(|item| (item.info.width, item.info.height))
                        );
                        if let Ok(rotate) = &rotate {
                            let speed = tauri::async_runtime::block_on(media_edit::media_apply_edit(
                                handle.clone(),
                                "debug-edit-speed".into(),
                                edit_session.into(),
                                rotate.path.clone(),
                                media_edit::MediaEdit::Speed { factor: 2.0 },
                            ));
                            eprintln!(
                                "EF_MEDIA_SPEED: {:?}",
                                speed.as_ref().map(|item| item.info.duration)
                            );
                        }
                    }
                }
                let compress = tauri::async_runtime::block_on(media_edit::media_apply_edit(
                    handle.clone(),
                    "debug-edit-compress".into(),
                    edit_session.into(),
                    source.clone(),
                    media_edit::MediaEdit::Compress {
                        quality: "balanced".into(),
                        max_height: Some(720),
                        audio_bitrate: Some(128),
                    },
                ));
                eprintln!(
                    "EF_MEDIA_COMPRESS: {:?}",
                    compress.as_ref().map(|item| (item.bytes, item.info.width, item.info.height))
                );
                let batch_output = output.join("batch");
                let batch = tauri::async_runtime::block_on(media_batch::batch_media(
                    handle.clone(),
                    "debug-batch".into(),
                    media_batch::BatchRequest {
                        sources: vec![
                            source.clone(),
                            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                                .join("../../../fixtures/sample.wav")
                                .to_string_lossy()
                                .to_string(),
                        ],
                        destination: batch_output.to_string_lossy().to_string(),
                        operation: media_batch::BatchOperation::Compress {
                            quality: "balanced".into(),
                            max_height: Some(480),
                            audio_bitrate: Some(96),
                        },
                    },
                ));
                eprintln!(
                    "EF_MEDIA_BATCH: {:?}",
                    batch.as_ref().map(|result| {
                        (
                            result.items.len(),
                            result.canceled,
                            result.items.iter().filter(|item| item.error.is_none()).count(),
                        )
                    })
                );
                let gif = tauri::async_runtime::block_on(media::convert_media(
                    handle.clone(),
                    source.clone(),
                    output.join("clip.gif").to_string_lossy().to_string(),
                    "gif".into(),
                ));
                let audio = tauri::async_runtime::block_on(media::convert_media(
                    handle.clone(),
                    source,
                    output.join("audio.mp3").to_string_lossy().to_string(),
                    "mp3".into(),
                ));
                eprintln!("EF_MEDIA_CONVERT: {:?} {:?}", gif, audio);
                eprintln!("EF_MEDIA_TEST complete: {}", output.display());
            }

            #[cfg(debug_assertions)]
            if let Ok(script) = std::env::var("EF_MEDIA_EVAL") {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    if let Some(window) = handle
                        .webview_windows()
                        .into_values()
                        .find(|window| window.label().starts_with("doc-"))
                    {
                        let _ = window.eval(&script);
                    }
                });
            }

            #[cfg(debug_assertions)]
            if let Ok(source) = std::env::var("EF_IMAGE_TEST") {
                let handle = app.handle().clone();
                let output = std::env::temp_dir().join("editfiles-image-test");
                let _ = std::fs::create_dir_all(&output);
                let source = std::path::PathBuf::from(source);
                let resized = output.join("resized.png");
                let cropped = output.join("cropped.png");
                let rotated = output.join("rotated.png");
                let encoded = output.join("encoded.jpg");
                let _ = images::resize_image(
                    handle.clone(),
                    source.to_string_lossy().to_string(),
                    Some(resized.to_string_lossy().to_string()),
                    Some(600),
                    None,
                    None,
                    Some(true),
                    Some("png".into()),
                    None,
                );
                let _ = images::crop_image(
                    handle.clone(),
                    resized.to_string_lossy().to_string(),
                    Some(cropped.to_string_lossy().to_string()),
                    0,
                    0,
                    300,
                    200,
                    Some("png".into()),
                    None,
                );
                let _ = images::rotate_image(
                    handle.clone(),
                    cropped.to_string_lossy().to_string(),
                    Some(rotated.to_string_lossy().to_string()),
                    1,
                    false,
                    false,
                    Some("png".into()),
                    None,
                );
                let _ = images::encode_image(
                    handle.clone(),
                    rotated.to_string_lossy().to_string(),
                    Some(encoded.to_string_lossy().to_string()),
                    "jpg".into(),
                    Some(70),
                );
                let batch_dir = output.join("batch");
                let batch_results = images::batch_resize_images(
                    handle.clone(),
                    vec![source.to_string_lossy().to_string()],
                    batch_dir.to_string_lossy().to_string(),
                    Some(320),
                    None,
                    None,
                    "webp".into(),
                    Some(75),
                );
                eprintln!("EF_IMAGE_BATCH: {:?}", batch_results);
                eprintln!("EF_IMAGE_TEST complete: {}", output.display());
            }

            // Developer hook for automated smoke tests. Normal launches ignore it.
            // EF_OPEN_FILE accepts an OS path list; EF_OPEN_PDF is kept for compatibility.
            #[cfg(debug_assertions)]
            if let Ok(paths) =
                std::env::var("EF_OPEN_FILE").or_else(|_| std::env::var("EF_OPEN_PDF"))
            {
                let state = app.state::<AppState>();
                for path in std::env::split_paths(&paths) {
                    let _ = open_file(app.handle(), state.inner(), &path);
                }
            }

            #[cfg(debug_assertions)]
            if let Ok(query) = std::env::var("EF_PDF_SEARCH") {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    let payload = serde_json::to_string(&query).unwrap_or_else(|_| "\"\"".into());
                    for window in handle.webview_windows().into_values() {
                        let _ = window.eval(&format!(
                            "window.__EF_PDF_SEARCH && window.__EF_PDF_SEARCH({payload});"
                        ));
                    }
                });
            }

            open_argument_files(app.handle());

            Ok(())
        })
        .on_menu_event(|app, event| {
            #[cfg(target_os = "macos")]
            {
                use tauri::{Emitter, Manager};

                let id = event.id().as_ref();
                if id == "quit" {
                    request_quit(app);
                    return;
                }
                if matches!(
                    id,
                    "new"
                        | "open"
                        | "save"
                        | "save-copy"
                        | "export"
                        | "revert"
                        | "print"
                        | "close-file"
                        | "undo"
                        | "redo"
                        | "search"
                        | "toggle-theme"
                        | "help"
                        | "shortcuts"
                ) {
                    let target = app
                        .webview_windows()
                        .into_values()
                        .find(|window| window.is_focused().unwrap_or(false))
                        .or_else(|| app.get_webview_window("main"));
                    if let Some(window) = target {
                        let _ = app.emit_to(window.label(), "shell-menu", id);
                    }
                }
            }

            #[cfg(not(target_os = "macos"))]
            {
                let _ = (app, event);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building EditFiles");

    app.run(|app_handle, event| {
        match &event {
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                media_jobs::kill_all(app_handle);
                media_edit::clear_active_sessions(app_handle);
            }
            _ => {}
        }

        #[cfg(target_os = "macos")]
        match event {
            tauri::RunEvent::Opened { urls } => {
                open_url_files(app_handle, &urls);
            }
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                if !focus_existing(app_handle, "main") {
                    if let Ok(config) = document_window_config(
                        app_handle,
                        "main".into(),
                        "EditFiles".into(),
                    ) {
                        let _ = tauri::WebviewWindowBuilder::from_config(app_handle, &config)
                            .and_then(|builder| builder.build());
                    }
                }
            }
            _ => {}
        }

        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample-3-page.pdf")
    }

    fn temp_path(extension: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "editfiles-test-{}-{stamp}.{extension}",
            std::process::id()
        ))
    }

    #[test]
    fn copies_pdf_and_refuses_to_overwrite_the_source() {
        let source = fixture();
        let destination = temp_path("pdf");
        let bytes = copy_pdf(
            source.to_string_lossy().to_string(),
            destination.to_string_lossy().to_string(),
        )
        .expect("copy should succeed");
        assert!(bytes > 0);
        assert!(destination.exists());
        let _ = std::fs::remove_file(&destination);

        let refused = copy_pdf(
            source.to_string_lossy().to_string(),
            source.to_string_lossy().to_string(),
        );
        assert!(refused.is_err());
    }

    #[test]
    fn compresses_a_copy() {
        let source = fixture();
        let destination = temp_path("pdf");
        let (before, after) = compress_pdf(
            source.to_string_lossy().to_string(),
            destination.to_string_lossy().to_string(),
        )
        .expect("compression should produce a copy");
        assert!(before > 0);
        assert!(after > 0);
        assert!(destination.exists());
        let _ = std::fs::remove_file(&destination);
    }

    #[test]
    fn writes_base64_files() {
        let destination = temp_path("txt");
        let data = base64::engine::general_purpose::STANDARD.encode(b"hello from editfiles");
        let bytes =
            write_base64_file(destination.to_string_lossy().to_string(), data.clone(), None)
                .expect("write should succeed");
        assert_eq!(bytes, 20);
        assert_eq!(
            std::fs::read_to_string(&destination).expect("read"),
            "hello from editfiles"
        );
        let same_dest = destination.to_string_lossy().to_string();
        assert!(write_base64_file(same_dest.clone(), data, Some(same_dest.clone())).is_err());
        assert!(
            write_table_csv(
                same_dest.clone(),
                vec![vec!["a".into()]],
                Some(same_dest),
                None,
            )
            .is_err()
        );
        let _ = std::fs::remove_file(&destination);
    }
    #[test]
    fn reads_file_arguments_and_skips_flags() {
        let path = temp_path("pdf");
        std::fs::write(&path, b"placeholder").expect("fixture");
        let arguments = vec![
            "--flag".to_string(),
            path.to_string_lossy().to_string(),
            "/definitely/not/here.pdf".to_string(),
        ];
        let files = paths_from_arguments(arguments.into_iter());
        assert_eq!(files, vec![path.clone()]);
        let _ = std::fs::remove_file(path);
    }

}
