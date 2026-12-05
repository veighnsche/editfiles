mod documents;
mod recents;

use documents::{inspect_pdf, label_for_path, PdfInfo};
use recents::AppState;
use std::path::Path;
use std::sync::Mutex;

#[tauri::command]
fn os_name() -> &'static str {
    std::env::consts::OS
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
    let script = format!("window.__EF_DOC = {payload};");
    build_document_window(app, label, format!("EditFiles: {doc}"), script)
}

fn open_file(app: &tauri::AppHandle, state: &AppState, path: &Path) -> Result<(), String> {
    use tauri::Emitter;

    let info: PdfInfo = inspect_pdf(path)?;
    let label = label_for_path(&info.path);
    if focus_existing(app, &label) {
        return Ok(());
    }

    let payload = serde_json::json!({
        "kind": "file",
        "path": info.path,
        "name": info.name,
        "size": info.size,
        "pages": info.pages
    });
    let script = format!("window.__EF_DOC = {payload};");

    build_document_window(app, label, format!("EditFiles: {}", info.name), script)?;

    if let Ok(mut connection) = state.db.lock() {
        let _ = recents::record(&mut connection, &info);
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

#[tauri::command]
fn read_pdf_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let canonical = documents::canonical_pdf(Path::new(&path))?;
    let bytes = std::fs::read(&canonical)
        .map_err(|_| "This PDF could not be read from disk.".to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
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

    let open = MenuItemBuilder::with_id("open", "Open…")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let save = MenuItemBuilder::with_id("save", "Save")
        .accelerator("CmdOrCtrl+S")
        .build(app)?;
    let export = MenuItemBuilder::with_id("export", "Export a copy…")
        .accelerator("CmdOrCtrl+Shift+E")
        .build(app)?;
    let close_file = MenuItemBuilder::with_id("close-file", "Close file")
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let undo = MenuItemBuilder::with_id("undo", "Undo")
        .accelerator("CmdOrCtrl+Z")
        .build(app)?;
    let redo = MenuItemBuilder::with_id("redo", "Redo")
        .accelerator("CmdOrCtrl+Shift+Z")
        .build(app)?;
    let search = MenuItemBuilder::with_id("search", "Search tools…")
        .accelerator("CmdOrCtrl+K")
        .build(app)?;
    let theme = MenuItemBuilder::with_id("toggle-theme", "Switch appearance").build(app)?;
    let help = MenuItemBuilder::with_id("help", "EditFiles help").build(app)?;
    let shortcuts = MenuItemBuilder::with_id("shortcuts", "Keyboard shortcuts").build(app)?;

    let app_menu = SubmenuBuilder::new(app, "EditFiles")
        .about(Some(about))
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&open)
        .item(&save)
        .item(&export)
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            os_name,
            open_document,
            list_recents,
            read_pdf_bytes
        ])
        .setup(|app| {
            use tauri::Manager;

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
                    recents::open_db(path).ok()
                })
                .unwrap_or_else(|| {
                    recents::open_memory_db().expect("in-memory recents database")
                });

            app.manage(AppState {
                db: Mutex::new(connection),
            });

            #[cfg(target_os = "macos")]
            install_menu(app.handle())?;

            #[cfg(debug_assertions)]
            if let Ok(doc) = std::env::var("EF_OPEN_DOC") {
                let _ = open_sample(app.handle(), &doc);
            }

            #[cfg(debug_assertions)]
            if let Ok(path) = std::env::var("EF_OPEN_PDF") {
                let state = app.state::<AppState>();
                let _ = open_file(app.handle(), state.inner(), Path::new(&path));
            }

            Ok(())
        })
        .on_menu_event(|app, event| {
            #[cfg(target_os = "macos")]
            {
                use tauri::{Emitter, Manager};

                let id = event.id().as_ref();
                if matches!(
                    id,
                    "open"
                        | "save"
                        | "export"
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
                        .find(|window| window.is_focused().unwrap_or(false));
                    if let Some(window) = target {
                        let _ = window.emit("shell-menu", id);
                    } else if let Some(window) = app.get_webview_window("main") {
                        let _ = window.emit("shell-menu", id);
                    }
                }
            }

            #[cfg(not(target_os = "macos"))]
            {
                let _ = (app, event);
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running EditFiles");
}
