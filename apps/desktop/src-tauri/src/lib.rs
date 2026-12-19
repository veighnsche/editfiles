mod archives;
mod batch_data;
mod batch_files;
mod documents;
mod duckdb;
mod files;
mod fonts;
mod generator;
mod images;
mod jobs;
mod limits;
mod macos_window;
mod media;
mod media_batch;
mod media_edit;
mod media_jobs;
mod media_preview;
mod menu;
mod office;
mod print;
mod recents;
mod reveal;
mod save_in_place;
mod tables;
mod text_view;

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

    // Finder, the Dock and the command line report their errors in a native dialog (F5).
    // Inspection happens off the main thread, so opening a large PDF never freezes Home.
    if app.try_state::<AppState>().is_none() {
        if let Ok(mut pending) = PENDING_OPEN_FILES.lock() {
            pending.extend(paths.iter().cloned());
        }
        return;
    }
    for path in paths {
        let app = app.clone();
        let path = path.clone();
        std::thread::spawn(move || {
            let Some(state) = app.try_state::<AppState>() else {
                return;
            };
            if let Err(message) = open_file(&app, state.inner(), &path) {
                report_open_error(&app, &path, &message);
            }
        });
    }
}

/// A failed open from outside the app must say why, not fail in silence (NATIVE-SHELL-F5).
fn report_open_error(app: &tauri::AppHandle, path: &Path, message: &str) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("This file");
    let _ = app
        .dialog()
        .message(format!("{name}: {message}"))
        .title("EditFiles")
        .kind(MessageDialogKind::Error)
        .blocking_show();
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

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct FileSignature {
    exists: bool,
    size: u64,
    modified_ms: u64,
    modified_nanos: u32,
    inode: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct FileInspectorInfo {
    size: u64,
    modified_ms: u64,
    created_ms: Option<u64>,
    read_only: bool,
}

fn system_time_ms(time: std::time::SystemTime) -> u64 {
    time.duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn system_time_parts(time: std::time::SystemTime) -> (u64, u32) {
    match time.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => (d.as_millis() as u64, d.subsec_nanos()),
        Err(_) => (0, 0),
    }
}

#[cfg(unix)]
fn metadata_inode(meta: &std::fs::Metadata) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    Some(meta.ino().to_string())
}

#[cfg(not(unix))]
fn metadata_inode(_meta: &std::fs::Metadata) -> Option<String> {
    None
}

fn read_file_signature(path: &Path) -> Result<FileSignature, String> {
    let meta = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(FileSignature {
                exists: false,
                size: 0,
                modified_ms: 0,
                modified_nanos: 0,
                inode: None,
            });
        }
        Err(_) => return Err("This file could not be read.".to_string()),
    };
    if !meta.is_file() {
        return Ok(FileSignature {
            exists: false,
            size: 0,
            modified_ms: 0,
            modified_nanos: 0,
            inode: None,
        });
    }
    let (modified_ms, modified_nanos) = meta.modified().map(system_time_parts).unwrap_or((0, 0));
    Ok(FileSignature {
        exists: true,
        size: meta.len(),
        modified_ms,
        modified_nanos,
        inode: metadata_inode(&meta),
    })
}

#[tauri::command]
fn file_signature(path: String) -> Result<FileSignature, String> {
    read_file_signature(Path::new(&path))
}

#[tauri::command]
fn file_inspector_info(path: String) -> Result<FileInspectorInfo, String> {
    let canonical = files::canonical_file(Path::new(&path))?;
    let meta = std::fs::metadata(&canonical).map_err(|_| "This file could not be read.".to_string())?;
    let modified_ms = meta.modified().map(system_time_ms).unwrap_or(0);
    let created_ms = meta.created().ok().map(system_time_ms);
    Ok(FileInspectorInfo {
        size: meta.len(),
        modified_ms,
        created_ms,
        read_only: meta.permissions().readonly(),
    })
}

#[tauri::command]
async fn file_sha256(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use sha2::{Digest, Sha256};
        use std::io::Read;
        let canonical = files::canonical_file(Path::new(&path))?;
        let mut file =
            std::fs::File::open(&canonical).map_err(|_| "This file could not be read.".to_string())?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 65536];
        loop {
            let n = file
                .read(&mut buf)
                .map_err(|_| "This file could not be read.".to_string())?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        let digest = hasher.finalize();
        let mut hex = String::with_capacity(digest.len() * 2);
        for byte in digest {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{byte:02x}");
        }
        Ok(hex)
    })
    .await
    .map_err(|_| "Checksum stopped unexpectedly.".to_string())?
}

/// Create a new untitled window pre-populated from the clipboard (text or image).
#[tauri::command]
fn new_from_clipboard(
    app: tauri::AppHandle,
    name: String,
    extension: String,
    contents_base64: String,
    file_kind: String,
) -> Result<(), String> {
    use base64::Engine;
    if !matches!(file_kind.as_str(), "text" | "image") {
        return Err("EditFiles can't open that clipboard content.".into());
    }
    let clean_ext: String = extension
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    let ext = if clean_ext.is_empty() { "txt".to_string() } else { clean_ext };
    let clean_name = Path::new(&name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("Clipboard.{ext}"));
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(contents_base64.trim())
        .map_err(|_| "The clipboard content could not be decoded.".to_string())?;
    let count = UNTITLED_WINDOWS.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    let folder = untitled_root(&app)?.join(count.to_string());
    std::fs::create_dir_all(&folder)
        .map_err(|_| "The new document could not be created.".to_string())?;
    let path = folder.join(&clean_name);
    std::fs::write(&path, &bytes)
        .map_err(|_| "The new document could not be created.".to_string())?;
    let path_text = path.to_string_lossy().to_string();
    let display = if count == 1 {
        clean_name
    } else if let Some(dot) = clean_name.rfind('.') {
        format!("{} {}{}", &clean_name[..dot], count, &clean_name[dot..])
    } else {
        format!("{clean_name} {count}")
    };
    let detail = if file_kind == "image" {
        format!("{} image", ext.to_uppercase())
    } else {
        format!("{} text", ext.to_uppercase())
    };
    let payload = serde_json::json!({
        "kind": "file",
        "path": path_text,
        "name": display,
        "size": bytes.len(),
        "fileKind": file_kind,
        "extension": ext,
        "pages": 0,
        "entries": [],
        "detail": detail,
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
    use tauri::Manager;
    let info: FileInfo = files::inspect_file(Path::new(&path))?;
    files::protect_original(Path::new(&info.path));
    let _ = app.asset_protocol_scope().allow_file(Path::new(&info.path));
    let _ = window.set_title(&info.name);
    macos_window::set_represented_file(&window, &info.path);
    if let Ok(mut connection) = state.db.lock() {
        let _ = recents::record_meta(&mut connection, &info.path, &info.name, info.size, info.pages);
    }
    recents_changed(&app);
    Ok(info)
}

fn open_file(app: &tauri::AppHandle, state: &AppState, path: &Path) -> Result<(), String> {
    let info: FileInfo = files::inspect_file(path)?;
    open_file_info(app, state, info)
}

fn open_file_info(app: &tauri::AppHandle, state: &AppState, info: FileInfo) -> Result<(), String> {
    use tauri::Manager;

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
    recents_changed(app);
    Ok(())
}

#[tauri::command]
async fn inspect_file_path(path: String) -> Result<FileInfo, String> {
    tauri::async_runtime::spawn_blocking(move || files::inspect_file(Path::new(&path)))
        .await
        .map_err(|_| "Reading the file stopped unexpectedly.".to_string())?
}

#[tauri::command]
async fn open_document(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri::Manager;

    let inspect = {
        let path = path.clone();
        tauri::async_runtime::spawn_blocking(move || files::inspect_file(Path::new(&path)))
            .await
            .map_err(|_| "Opening the file stopped unexpectedly.".to_string())?
    };
    let info = inspect?;
    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| "The app is still starting. Try again.".to_string())?;
    open_file_info(&app, state.inner(), info)
}

/// Tell every window, and File > Open Recent, that the recent files changed.
fn recents_changed(app: &tauri::AppHandle) {
    use tauri::{Emitter, Manager};
    let _ = app.emit("recents-updated", ());
    #[cfg(target_os = "macos")]
    if let Some(state) = app.try_state::<AppState>() {
        let paths = state
            .db
            .lock()
            .ok()
            .and_then(|connection| recents::list(&connection).ok())
            .unwrap_or_default()
            .into_iter()
            .map(|recent| recent.path)
            .collect();
        menu::set_recent(app, paths);
    }
}

#[tauri::command]
fn remove_recent(app: tauri::AppHandle, state: tauri::State<'_, AppState>, path: String) -> Result<(), String> {
    {
        let connection = state.db.lock().map_err(|_| "Recent files are unavailable.".to_string())?;
        recents::remove(&connection, &path).map_err(|error| error.to_string())?;
    }
    recents_changed(&app);
    Ok(())
}

#[tauri::command]
fn clear_recents(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    {
        let connection = state.db.lock().map_err(|_| "Recent files are unavailable.".to_string())?;
        recents::clear(&connection).map_err(|error| error.to_string())?;
    }
    recents_changed(&app);
    Ok(())
}

/// Rename the window's file on disk, in the same folder, like Rename… in a Mac app's title
/// menu. Refuses names that would replace another file.
#[tauri::command]
fn rename_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    window: tauri::WebviewWindow,
    path: String,
    name: String,
) -> Result<FileInfo, String> {
    use tauri::Manager;
    let name = name.trim();
    if name.is_empty() || name.contains('/') || name.contains('\\') || name == "." || name == ".." {
        return Err("Use a name without slashes.".into());
    }
    let from = Path::new(&path);
    let to = from.with_file_name(name);
    if to == from {
        return files::inspect_file(from);
    }
    if to.exists() {
        return Err(format!("A file named “{name}” is already in that folder."));
    }
    std::fs::rename(from, &to).map_err(|_| "The file could not be renamed.".to_string())?;
    let info: FileInfo = files::inspect_file(&to)?;
    files::protect_original(Path::new(&info.path));
    let _ = app.asset_protocol_scope().allow_file(Path::new(&info.path));
    let _ = window.set_title(&info.name);
    macos_window::set_represented_file(&window, &info.path);
    if let Ok(connection) = state.db.lock() {
        let _ = recents::rename(&connection, &path, &info.path, &info.name);
    }
    recents_changed(&app);
    Ok(info)
}

/// The focused window's capabilities, for the menu bar's enabled states.
#[tauri::command]
fn set_menu_state(app: tauri::AppHandle, state: menu::MenuState) {
    #[cfg(target_os = "macos")]
    menu::apply(&app, &state);
    #[cfg(not(target_os = "macos"))]
    let _ = (app, state);
}

/// The Settings window (⌘,): one at a time.
#[tauri::command]
fn open_settings(app: tauri::AppHandle) -> Result<(), String> {
    if focus_existing(&app, "settings") {
        return Ok(());
    }
    let mut config = document_window_config(&app, "settings".into(), "Settings".into())?;
    config.width = 480.0;
    config.height = 380.0;
    config.min_width = Some(420.0);
    config.min_height = Some(320.0);
    config.center = true;
    tauri::WebviewWindowBuilder::from_config(&app, &config)
        .map_err(|error| error.to_string())?
        .initialization_script("window.__EF_SETTINGS = true;")
        .build()
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// A Home action waiting for a Home window that is still opening: (id, paths).
static PENDING_HOME_ACTION: Mutex<Option<(String, Vec<String>)>> = Mutex::new(None);

/// Run `id` (such as "batch" or "open") in the Home window, opening Home first if it is
/// closed. Document windows use this for work that replaces a window's content.
fn queue_home_action(app: &tauri::AppHandle, id: &str, paths: Vec<String>) {
    use tauri::{Emitter, Manager};
    if app.get_webview_window("main").is_some() {
        show_home(app);
        let _ = app.emit_to("main", "home-action", (id, paths));
    } else {
        if let Ok(mut pending) = PENDING_HOME_ACTION.lock() {
            *pending = Some((id.to_string(), paths));
        }
        show_home(app);
    }
}

#[tauri::command]
fn home_action(app: tauri::AppHandle, id: String, paths: Vec<String>) {
    queue_home_action(&app, &id, paths);
}

/// Called by a Home window when it opens: the action it was opened for, if any.
#[tauri::command]
fn take_home_action() -> Option<(String, Vec<String>)> {
    PENDING_HOME_ACTION.lock().ok().and_then(|mut pending| pending.take())
}

/// Window > Home: bring the Home window forward, or open a new one.
fn show_home(app: &tauri::AppHandle) {
    if focus_existing(app, "main") {
        return;
    }
    if let Ok(config) = document_window_config(app, "main".into(), "EditFiles".into()) {
        if let Ok(builder) = tauri::WebviewWindowBuilder::from_config(app, &config) {
            let _ = builder.build();
        }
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

const MAX_BASE64_EXPORT_BYTES: usize = 128 * 1024 * 1024;
const MAX_BASE64_ENCODED_LEN: usize = 180 * 1024 * 1024;

#[tauri::command]
async fn write_base64_file(
    destination: String,
    data: String,
    source: Option<String>,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_base64_file_blocking(destination, data, source)
    })
    .await
    .map_err(|_| "Writing the file stopped unexpectedly.".to_string())?
}

pub(crate) fn write_base64_file_blocking(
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
async fn read_text_file(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || files::read_text_file(Path::new(&path)))
        .await
        .map_err(|_| "Reading the text file stopped unexpectedly.".to_string())?
}

#[tauri::command]
async fn copy_file(source: String, destination: String) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        files::copy_file(Path::new(&source), Path::new(&destination))
    })
    .await
    .map_err(|_| "Copying the file stopped unexpectedly.".to_string())?
}

#[tauri::command]
async fn read_table(path: String) -> Result<tables::TableData, String> {
    tauri::async_runtime::spawn_blocking(move || tables::read_table(Path::new(&path)))
        .await
        .map_err(|_| "Reading the spreadsheet stopped unexpectedly.".to_string())?
}

fn table_cache(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_cache_dir()
        .map_err(|_| "The table work folder is unavailable.".to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn transform_table(
    app: tauri::AppHandle,
    path: String,
    sheet: usize,
    rows: Vec<Vec<String>>,
    truncated: bool,
    base: Option<String>,
    op: editfiles_core_table::TableOp,
    dry_run: bool,
) -> Result<tables::TableTransformResult, String> {
    let cache = table_cache(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        tables::transform_table(&cache, Path::new(&path), sheet, rows, truncated, base.as_deref(), &op, dry_run)
    })
    .await
    .map_err(|_| "The transform stopped unexpectedly.".to_string())?
}

#[derive(serde::Serialize)]
struct TextTransformResult {
    text: String,
    summary: editfiles_core_text::Summary,
}

#[tauri::command]
async fn transform_text(text: String, op: editfiles_core_text::TextOp) -> Result<TextTransformResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        editfiles_core_text::transform_text(&text, &op).map(|(text, summary)| TextTransformResult { text, summary })
    })
    .await
    .map_err(|_| "The transform stopped unexpectedly.".to_string())?
}

/// Validate (docs/REDESIGN.md 9.4): the first problem in `text`, or None when it is valid.
#[tauri::command]
async fn validate_text(text: String, format: editfiles_core_text::DataFormat) -> Result<Option<editfiles_core_text::Problem>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(editfiles_core_text::validate(&text, format)))
        .await
        .map_err(|_| "The check stopped unexpectedly.".to_string())?
}

/// The Markdown preview's HTML (raw HTML shown as text, no images from the web).
#[tauri::command]
fn markdown_preview_html(text: String) -> String {
    editfiles_core_text::markdown::html_fragment(&text)
}

fn data_format(name: &str) -> Result<editfiles_core_text::DataFormat, String> {
    serde_json::from_value(serde_json::Value::String(name.into())).map_err(|_| "That format is not supported.".to_string())
}

/// The start of what the text Convert to… writes, for the panel. Not for PDF.
#[tauri::command]
async fn convert_text_preview(text: String, from: String, to: String, title: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || editfiles_core_text::convert_structured(&text, data_format(&from)?, data_format(&to)?, &title))
        .await
        .map_err(|_| "The conversion stopped unexpectedly.".to_string())?
}

/// Convert to… for text: write `text` converted to `to` at `destination`. Markdown → PDF
/// is typeset with Typst. The open document is not changed.
#[tauri::command]
async fn convert_text(
    app: tauri::AppHandle,
    destination: String,
    source: String,
    text: String,
    from: String,
    to: String,
    title: String,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let destination = Path::new(&destination);
        if let Ok(canonical) = std::fs::canonicalize(Path::new(&source)) {
            files::refuse_same_path(&canonical, destination)?;
        }
        if to == "pdf" {
            if data_format(&from)? != editfiles_core_text::DataFormat::Markdown {
                return Err("Only Markdown can be converted to PDF here.".into());
            }
            let body = editfiles_core_text::markdown::typst(&text);
            let data = serde_json::json!({ "title": title, "body": body }).to_string();
            return generator::typeset_markdown(&app, &data, destination);
        }
        let out = editfiles_core_text::convert_structured(&text, data_format(&from)?, data_format(&to)?, &title)?;
        files::write_atomic(destination, out.as_bytes())
    })
    .await
    .map_err(|_| "The conversion stopped unexpectedly.".to_string())?
}

/// Convert to… (docs/REDESIGN.md 9.3): write the whole sheet to `destination` in `format`,
/// or typeset it as a PDF. The open document is not changed.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn convert_table(
    app: tauri::AppHandle,
    destination: String,
    rows: Vec<Vec<String>>,
    source: String,
    sheet: Option<usize>,
    base: Option<String>,
    format: String,
    options: editfiles_core_table::WriteOptions,
) -> Result<u64, String> {
    let cache = table_cache(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let destination = Path::new(&destination);
        if let Ok(canonical) = std::fs::canonicalize(Path::new(&source)) {
            files::refuse_same_path(&canonical, destination)?;
        }
        let rows = tables::rows_to_write(&cache, Path::new(&source), sheet, base.as_deref(), rows)?;
        if format == "pdf" {
            let data = editfiles_core_table::typst_table_data(&rows, &options)?;
            return generator::typeset_table(&app, &data, destination);
        }
        let format: editfiles_core_table::TableFormat = serde_json::from_value(serde_json::Value::String(format))
            .map_err(|_| "That format is not supported.".to_string())?;
        let bytes = editfiles_core_table::write_rows(&rows, format, &options)?;
        files::write_atomic(destination, &bytes)
    })
    .await
    .map_err(|_| "The conversion stopped unexpectedly.".to_string())?
}

/// The start of what Convert to… would write, for the panel's preview. Text formats only.
#[tauri::command]
fn convert_table_preview(rows: Vec<Vec<String>>, format: String, options: editfiles_core_table::WriteOptions) -> Result<String, String> {
    let format: editfiles_core_table::TableFormat = serde_json::from_value(serde_json::Value::String(format))
        .map_err(|_| "That format is not supported.".to_string())?;
    let bytes = editfiles_core_table::write_rows(&rows, format, &options)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Write every sheet into one XLSX workbook at `destination` (Save As XLSX for XLS and ODS).
#[tauri::command]
async fn write_table_workbook(
    app: tauri::AppHandle,
    destination: String,
    source: String,
    sheets: Vec<save_in_place::WorkbookSheet>,
    options: editfiles_core_table::WriteOptions,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let destination = Path::new(&destination);
        if let Ok(canonical) = std::fs::canonicalize(Path::new(&source)) {
            files::refuse_same_path(&canonical, destination)?;
        }
        let sheets = save_in_place::workbook_rows(&app, Path::new(&source), sheets)?;
        let bytes = editfiles_core_table::write_workbook(&sheets, &options)?;
        files::write_atomic(destination, &bytes)
    })
    .await
    .map_err(|_| "The workbook could not be written.".to_string())?
}

/// Stats for each column of the whole sheet, for the Inspect panel.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn table_column_stats(
    app: tauri::AppHandle,
    path: String,
    sheet: usize,
    rows: Vec<Vec<String>>,
    truncated: bool,
    base: Option<String>,
    header: bool,
    decimal_comma: bool,
) -> Result<Vec<editfiles_core_table::ColumnStats>, String> {
    let cache = table_cache(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let rows = if truncated || base.is_some() {
            tables::rows_to_write(&cache, Path::new(&path), Some(sheet), base.as_deref(), rows)?
        } else {
            rows
        };
        Ok(editfiles_core_table::column_stats(&rows, header, decimal_comma))
    })
    .await
    .map_err(|_| "The column stats stopped unexpectedly.".to_string())?
}

/// A file picked for Append or Merge: its column names (the first row), for the key picker.
#[tauri::command]
async fn read_table_first_row(path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(tables::read_first_sheet(Path::new(&path))?.into_iter().next().unwrap_or_default())
    })
    .await
    .map_err(|_| "That file could not be read.".to_string())?
}

/// A Combine dry run: each new file's name, first rows and row count.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn combine_tables_preview(
    app: tauri::AppHandle,
    path: String,
    sheet: usize,
    rows: Vec<Vec<String>>,
    truncated: bool,
    base: Option<String>,
    header: bool,
    files: Vec<String>,
    op: editfiles_core_table::CombineOp,
) -> Result<editfiles_core_table::CombinePreview, String> {
    let cache = table_cache(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let source = Path::new(&path);
        let result = tables::combine_job(&cache, source, sheet, rows, truncated, base.as_deref(), header, &files, &op)?;
        let name = source.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
        Ok(editfiles_core_table::combine_preview(&result, &op, &name, header, 20))
    })
    .await
    .map_err(|_| "The job stopped unexpectedly.".to_string())?
}

/// Run a Combine job and write its files: one to `destination`, or several into a new folder.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn combine_tables_write(
    app: tauri::AppHandle,
    path: String,
    sheet: usize,
    rows: Vec<Vec<String>>,
    truncated: bool,
    base: Option<String>,
    header: bool,
    files: Vec<String>,
    op: editfiles_core_table::CombineOp,
    destination: Option<String>,
) -> Result<tables::CombineWritten, String> {
    let cache = table_cache(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let source = Path::new(&path);
        let result = tables::combine_job(&cache, source, sheet, rows, truncated, base.as_deref(), header, &files, &op)?;
        tables::write_combined(source, &result, &op, header, destination.as_deref().map(Path::new))
    })
    .await
    .map_err(|_| "The job stopped unexpectedly.".to_string())?
}

#[tauri::command]
async fn write_table_csv(
    app: tauri::AppHandle,
    destination: String,
    rows: Vec<Vec<String>>,
    source: Option<String>,
    sheet: Option<usize>,
    base: Option<String>,
) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_table_csv_with(&table_cache(&app)?, destination, rows, source, sheet, base)
    })
    .await
    .map_err(|_| "Writing the spreadsheet stopped unexpectedly.".to_string())?
}

fn write_table_csv_with(
    cache: &Path,
    destination: String,
    rows: Vec<Vec<String>>,
    source: Option<String>,
    sheet: Option<usize>,
    base: Option<String>,
) -> Result<u64, String> {
    let destination_path = Path::new(&destination);
    if let Some(source) = &source {
        if let Ok(canonical_source) = std::fs::canonicalize(Path::new(source)) {
            files::refuse_same_path(&canonical_source, destination_path)?;
        }
    }
    // A sheet index means the editor holds only a preview of that sheet: merge the edits
    // with the rows and columns that were never loaded, read fresh from the source.
    let rows = match &source {
        Some(source) => tables::rows_to_write(cache, Path::new(source), sheet, base.as_deref(), rows)?,
        None => rows,
    };
    tables::write_table_csv(destination_path, &rows)
}

#[tauri::command]
async fn read_document_text(
    app: tauri::AppHandle,
    path: String,
    job: Option<String>,
    on_event: crate::documents::OptionalChannel,
) -> Result<String, String> {
    let job = crate::jobs::Job::start(&app, job, on_event.0)?;
    tauri::async_runtime::spawn_blocking(move || {
        job.run(|job| office::read_document_text_with_job(Path::new(&path), job))
    })
    .await
    .map_err(|_| "Reading the document stopped unexpectedly.".to_string())?
}

#[tauri::command]
fn list_recents(state: tauri::State<'_, AppState>) -> Result<Vec<recents::RecentDoc>, String> {
    let connection = state
        .db
        .lock()
        .map_err(|_| "Recent files are unavailable.".to_string())?;
    recents::list(&connection).map_err(|error| error.to_string())
}

#[tauri::command]
fn print_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .print()
        .map_err(|_| "The system print dialog could not open.".to_string())
}

/// Debug-only save-panel override for automated acceptance runs. Compiled out of release.
#[tauri::command]
fn debug_destination() -> Option<String> {
    #[cfg(debug_assertions)]
    {
        return std::env::var("EF_TEST_DESTINATION").ok().filter(|path| !path.is_empty());
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}

/// Debug only: if the main thread stops answering for over 100 ms, say so in the log.
/// The acceptance checks use this instead of guessing from a spinning beach ball.
#[cfg(debug_assertions)]
fn start_main_thread_watchdog(app: &tauri::AppHandle) {
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    let app = app.clone();
    std::thread::spawn(move || {
        let (tx, rx) = mpsc::channel::<()>();
        loop {
            let sent = Instant::now();
            let sender = tx.clone();
            if app
                .run_on_main_thread(move || {
                    let _ = sender.send(());
                })
                .is_err()
            {
                break;
            }
            match rx.recv_timeout(Duration::from_millis(150)) {
                Ok(()) => {
                    let lag = sent.elapsed();
                    if lag > Duration::from_millis(100) {
                        eprintln!("[watchdog] main thread stalled for {} ms", lag.as_millis());
                    }
                }
                Err(_) => eprintln!("[watchdog] main thread stalled for more than 150 ms"),
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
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
            inspect_file_path,
            open_document,
            list_recents,
            documents::read_pdf_bytes,
            read_text_file,
            transform_table,
            transform_text,
            convert_table,
            convert_table_preview,
            write_table_workbook,
            table_column_stats,
            read_table_first_row,
            validate_text,
            markdown_preview_html,
            convert_text_preview,
            convert_text,
            combine_tables_preview,
            combine_tables_write,
            save_in_place::save_workbook_in_place,
            copy_file,
            images::inspect_image,
            images::resize_image,
            images::crop_image,
            images::rotate_image,
            images::encode_image,
            images::compress_image,
            images::strip_image_metadata,
            images::batch_images,
            images::batch_resize_images,
            batch_data::batch_data,
            batch_files::batch_files_info,
            batch_files::scan_batch_folder,
            open_generator,
            new_untitled,
            new_from_clipboard,
            adopt_untitled,
            file_signature,
            file_inspector_info,
            file_sha256,
            remove_recent,
            clear_recents,
            rename_file,
            set_menu_state,
            open_settings,
            home_action,
            take_home_action,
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
            archives::list_archive,
            archives::extract_archive,
            archives::create_zip,
            archives::create_7z,
            archives::create_tar,
            archives::compress_gz,
            read_table,
            write_table_csv,
            read_document_text,
            documents::copy_pdf,
            documents::compress_pdf,
            documents::merge_pdfs,
            documents::extract_pdf_pages,
            documents::rotate_pdf,
            documents::split_pdf,
            documents::pdf_apply_op,
            documents::pdf_versions_clear,
            print::print_pdf_file,
            documents::write_file,
            text_view::text_open,
            text_view::text_lines,
            text_view::text_search,
            text_view::text_close,
            tables::table_open,
            tables::table_rows,
            tables::table_save_patch,
            tables::table_close,
            crate::duckdb::duckdb_transform,
            archives::archive_list_page,
            jobs::cancel_job,
            debug_destination,
            write_base64_file,
            print_window,
            set_window_unsaved,
            cancel_quit,
            reveal::reveal_in_finder,
            reveal::open_with_default_app,
            reveal::open_external_url,
            fonts::install_font,
            files::available_file_path,
            save_in_place::save_text_in_place,
            save_in_place::describe_text_file,
            save_in_place::save_pdf_in_place,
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
            app.manage(jobs::Jobs::default());
            #[cfg(debug_assertions)]
            start_main_thread_watchdog(app.handle());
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
            menu::install(app.handle())?;
            recents_changed(app.handle());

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
                        ..Default::default()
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
            if let Ok(source) = std::env::var("EF_MEDIA_TEST") {
                let handle = app.handle().clone();
                let output = std::env::temp_dir().join("editfiles-media-test");
                let _ = std::fs::create_dir_all(&output);
                let info = tauri::async_runtime::block_on(media::inspect_media(handle.clone(), source.clone()));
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
                    None,
                    None,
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
                    "debug-gif".into(),
                    source.clone(),
                    output.join("clip.gif").to_string_lossy().to_string(),
                    "gif".into(),
                    None,
                    None,
                ));
                let audio = tauri::async_runtime::block_on(media::convert_media(
                    handle.clone(),
                    "debug-audio".into(),
                    source,
                    output.join("audio.mp3").to_string_lossy().to_string(),
                    "mp3".into(),
                    None,
                    None,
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
                let _ = images::resize_image_blocking(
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
                let _ = images::crop_image_blocking(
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
                let _ = images::rotate_image_blocking(
                    handle.clone(),
                    cropped.to_string_lossy().to_string(),
                    Some(rotated.to_string_lossy().to_string()),
                    1,
                    false,
                    false,
                    Some("png".into()),
                    None,
                );
                let _ = images::encode_image_blocking(
                    handle.clone(),
                    rotated.to_string_lossy().to_string(),
                    Some(encoded.to_string_lossy().to_string()),
                    "jpg".into(),
                    Some(70),
                );
                let batch_dir = output.join("batch");
                let batch_results = images::batch_resize_images_blocking(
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
                let paths: Vec<std::path::PathBuf> = std::env::split_paths(&paths).collect();
                open_paths(app.handle(), &paths);
            }


            open_argument_files(app.handle());

            Ok(())
        })
        .on_menu_event(|app, event| {
            #[cfg(target_os = "macos")]
            {
                use tauri::{Emitter, Manager};

                let id = event.id().as_ref();
                match id {
                    "quit" => request_quit(app),
                    "settings" => {
                        let _ = open_settings(app.clone());
                    }
                    "home" => show_home(app),
                    "clear-recents" => {
                        if let Some(state) = app.try_state::<AppState>() {
                            if let Ok(connection) = state.db.lock() {
                                let _ = recents::clear(&connection);
                            }
                        }
                        recents_changed(app);
                    }
                    _ if id.starts_with("recent:") => {
                        let path = app
                            .try_state::<menu::MenuHandles>()
                            .and_then(|handles| handles.recent_path(id));
                        if let (Some(path), Some(state)) = (path, app.try_state::<AppState>()) {
                            let _ = open_file(app, state.inner(), Path::new(&path));
                        }
                    }
                    _ if menu::routes_to_window(id) => {
                        let target = app
                            .webview_windows()
                            .into_values()
                            .find(|window| window.is_focused().unwrap_or(false) && window.label() != "settings")
                            .or_else(|| app.get_webview_window("main"));
                        match target {
                            Some(window) => {
                                let _ = app.emit_to(window.label(), "shell-menu", id);
                            }
                            None if matches!(id, "new" | "open" | "combine" | "batch" | "compress-files") => {
                                queue_home_action(app, id, Vec::new());
                            }
                            None => {}
                        }
                    }
                    _ => {}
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
        let bytes = documents::copy_pdf_blocking(&source, &destination)
            .expect("copy should succeed");
        assert!(bytes > 0);
        assert!(destination.exists());
        let _ = std::fs::remove_file(&destination);

        let refused = documents::copy_pdf_blocking(&source, &source);
        assert!(refused.is_err());
    }

    #[test]
    fn compresses_a_copy() {
        let source = fixture();
        let destination = temp_path("pdf");
        let (before, after) = documents::compress_pdf_blocking(&source, &destination)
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
            write_base64_file_blocking(destination.to_string_lossy().to_string(), data.clone(), None)
                .expect("write should succeed");
        assert_eq!(bytes, 20);
        assert_eq!(
            std::fs::read_to_string(&destination).expect("read"),
            "hello from editfiles"
        );
        let same_dest = destination.to_string_lossy().to_string();
        assert!(write_base64_file_blocking(same_dest.clone(), data, Some(same_dest.clone())).is_err());
        assert!(
            write_table_csv_with(
                &std::env::temp_dir(),
                same_dest.clone(),
                vec![vec!["a".into()]],
                Some(same_dest),
                None,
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

    #[test]
    fn file_signature_tracks_missing_and_atomic_replacements() {
        let path = temp_path("txt");
        let missing = read_file_signature(&path).expect("missing file should not error");
        assert!(!missing.exists);

        std::fs::write(&path, b"alpha").expect("write initial");
        let first = read_file_signature(&path).expect("first signature");
        assert!(first.exists);
        assert_eq!(first.size, 5);

        // Atomic rename with the same byte length must still change signature on Unix via inode.
        let replacement = temp_path("txt");
        std::fs::write(&replacement, b"omega").expect("write replacement");
        std::fs::rename(&replacement, &path).expect("atomic rename");
        let second = read_file_signature(&path).expect("second signature");
        assert!(second.exists);
        assert_eq!(second.size, 5);
        #[cfg(unix)]
        assert_ne!(first.inode, second.inode);

        let _ = std::fs::remove_file(&path);
        let gone = read_file_signature(&path).expect("removed file should report exists=false");
        assert!(!gone.exists);
    }

}
