//! Large text sessions (docs/LARGE_FILES_PLAN.md Phase 3B). Registered in Phase 1 so later
//! lanes never edit lib.rs's command list.

#[tauri::command]
pub async fn text_open() -> Result<(), String> {
    Err("Not available yet.".into())
}

#[tauri::command]
pub async fn text_lines() -> Result<(), String> {
    Err("Not available yet.".into())
}

#[tauri::command]
pub async fn text_search() -> Result<(), String> {
    Err("Not available yet.".into())
}
