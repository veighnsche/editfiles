// The macOS menu bar (docs/REDESIGN.md 1.1). Items are enabled from the focused window's
// capabilities, which each window sends with `set_menu_state` when it gains focus or when
// what it can do changes. Open Recent is rebuilt whenever the recent files change.

use serde::Deserialize;

/// What the focused window can do right now. Everything defaults to off, so a window that
/// sends nothing (or Home) gets only the always-available items.
#[derive(Debug, Default, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MenuState {
    pub home: bool,
    pub save: bool,
    pub save_copy: bool,
    pub export: bool,
    pub revert: bool,
    pub print: bool,
    pub rename: bool,
    pub reveal: bool,
    pub find: bool,
    pub find_step: bool,
    pub find_replace: bool,
    pub go_to_page: bool,
    pub go_to_line: bool,
    /// Which of "actual", "in", "out" and "fit" the workspace supports.
    pub zoom: Vec<String>,
    /// "Crop" for "Undo Crop"; None disables Undo.
    pub undo: Option<String>,
    pub redo: Option<String>,
    /// Ids of the Tools menu items that apply, without the "tool:" prefix.
    pub tools: Vec<String>,
    /// Ids of the Transform menu items that apply, without the "transform:" prefix.
    pub transforms: Vec<String>,
}

/// Tools menu items: (id, label, accelerator). Shared ids (rotate) serve PDF and Image.
pub const TOOL_ITEMS: &[(&str, &str, Option<&str>)] = &[
    ("rotate-left", "Rotate Left", Some("CmdOrCtrl+L")),
    ("rotate-right", "Rotate Right", Some("CmdOrCtrl+R")),
    ("delete-pages", "Delete Pages", None),
    ("insert-pages", "Insert Pages from File…", None),
    ("extract-page", "Extract Pages…", None),
    ("split", "Split into Pages…", None),
    ("compress", "Compress…", None),
    ("resize", "Adjust Size…", None),
    ("crop", "Crop…", None),
    ("strip-metadata", "Strip Metadata", None),
    ("flip-horizontal", "Flip Horizontal", None),
    ("flip-vertical", "Flip Vertical", None),
    ("extract", "Extract All", None),
    ("extract-to", "Extract To…", None),
];

/// Transform menu items (docs/REDESIGN.md 9, docs/VISUAL_AUDIT.md 2.11): (id, label, kind,
/// group, submenu). The same ids, labels, groups and submenus as src/lib/workspaces/transforms.ts;
/// a separator goes between groups. The native menu uses the static layout from the 2.11 spec:
/// the table groups inline, then every text item inside a submenu ("Structured" for the text
/// items that have no submenu of their own).
pub const TRANSFORM_ITEMS: &[(&str, &str, &str, &str, &str)] = &[
    ("inspect-columns", "Inspect Columns…", "table", "Clean up", ""),
    ("trim-spaces", "Trim Spaces…", "table", "Clean up", ""),
    ("remove-empty-rows", "Remove Empty Rows", "table", "Clean up", ""),
    ("remove-duplicate-rows", "Remove Duplicate Rows…", "table", "Clean up", ""),
    ("remove-empty-columns", "Remove Empty Columns", "table", "Clean up", ""),
    ("even-out-rows", "Even Out Rows", "table", "Clean up", ""),
    ("change-case", "Change Case…", "table", "Clean up", ""),
    ("sort-rows", "Sort Rows…", "table", "Reshape", ""),
    ("filter-rows", "Filter Rows…", "table", "Reshape", ""),
    ("split-column", "Split Column…", "table", "Reshape", ""),
    ("join-columns", "Join Columns…", "table", "Reshape", ""),
    ("transpose", "Transpose", "table", "Reshape", ""),
    ("convert", "Convert to…", "table", "New files", ""),
    ("append-files", "Append Files…", "table", "New files", ""),
    ("merge-file", "Merge with File…", "table", "New files", ""),
    ("split-file", "Split File…", "table", "New files", ""),
    ("pretty-print", "Pretty-Print…", "text", "Structured", ""),
    ("minify", "Minify", "text", "Structured", ""),
    ("validate", "Validate", "text", "Structured", ""),
    ("convert-text", "Convert to…", "text", "Structured", ""),
    ("sort-lines", "Sort Lines…", "text", "Order lines", "Lines"),
    ("reverse-lines", "Reverse Lines", "text", "Order lines", "Lines"),
    ("shuffle-lines", "Shuffle Lines", "text", "Order lines", "Lines"),
    ("number-lines", "Number Lines…", "text", "Order lines", "Lines"),
    ("remove-duplicate-lines", "Remove Duplicate Lines…", "text", "Remove lines", "Lines"),
    ("remove-empty-lines", "Remove Empty Lines", "text", "Remove lines", "Lines"),
    ("remove-trailing-spaces", "Remove Trailing Spaces", "text", "Remove lines", "Lines"),
    ("upper-case", "UPPERCASE", "text", "Change case", "Change Case"),
    ("lower-case", "lowercase", "text", "Change case", "Change Case"),
    ("title-case", "Title Case", "text", "Change case", "Change Case"),
    ("slug-case", "Make Slug", "text", "Change case", "Change Case"),
    ("tabs-to-spaces", "Tabs to Spaces…", "text", "Spaces and characters", "Spaces and Characters"),
    ("spaces-to-tabs", "Spaces to Tabs…", "text", "Spaces and characters", "Spaces and Characters"),
    ("remove-invisible", "Remove Invisible Characters…", "text", "Spaces and characters", "Spaces and Characters"),
    ("base64-encode", "Encode as Base64", "text", "Base64", "Encode and Decode"),
    ("base64-decode", "Decode Base64", "text", "Base64", "Encode and Decode"),
    ("url-encode", "URL-Encode", "text", "URL", "Encode and Decode"),
    ("url-decode", "URL-Decode", "text", "URL", "Encode and Decode"),
    ("convert-utf8", "Convert to UTF-8", "text", "Encoding", "Line Endings and UTF-8"),
    ("line-endings-lf", "Use LF Line Endings", "text", "Line endings", "Line Endings and UTF-8"),
    ("line-endings-crlf", "Use CRLF Line Endings", "text", "Line endings", "Line Endings and UTF-8"),
];

/// Ids sent to the focused window as a "shell-menu" event.
pub fn routes_to_window(id: &str) -> bool {
    matches!(
        id,
        "new"
            | "open"
            | "save"
            | "save-copy"
            | "export"
            | "revert"
            | "print"
            | "close-file"
            | "rename"
            | "reveal"
            | "combine"
            | "batch"
            | "compress-files"
            | "undo"
            | "redo"
            | "find"
            | "find-replace"
            | "find-next"
            | "find-previous"
            | "zoom-actual"
            | "zoom-in"
            | "zoom-out"
            | "zoom-fit"
            | "go-to-page"
            | "search"
            | "help"
            | "shortcuts"
            | "formats"
    ) || id.starts_with("tool:")
        || id.starts_with("transform:")
}

/// "Undo Crop", or "Undo" when there is nothing to name.
pub fn history_label(verb: &str, action: Option<&str>) -> String {
    match action {
        Some(action) if !action.is_empty() => format!("{verb} {action}"),
        _ => verb.to_string(),
    }
}

/// Recent file menu titles: the name, with the folder added when two names collide.
pub fn recent_titles(paths: &[String]) -> Vec<String> {
    let name_of = |path: &str| {
        std::path::Path::new(path)
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string())
    };
    let names: Vec<String> = paths.iter().map(|path| name_of(path)).collect();
    paths
        .iter()
        .zip(names.iter())
        .map(|(path, name)| {
            if names.iter().filter(|other| *other == name).count() > 1 {
                let folder = std::path::Path::new(path)
                    .parent()
                    .and_then(|parent| parent.file_name())
                    .map(|folder| folder.to_string_lossy().to_string())
                    .unwrap_or_default();
                if folder.is_empty() {
                    name.clone()
                } else {
                    format!("{name} — {folder}")
                }
            } else {
                name.clone()
            }
        })
        .collect()
}

#[cfg(target_os = "macos")]
pub use native::*;

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use tauri::menu::{
        AboutMetadata, MenuBuilder, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu,
        SubmenuBuilder,
    };
    use tauri::{AppHandle, Manager, Wry};

    pub struct MenuHandles {
        items: HashMap<String, MenuItem<Wry>>,
        tools_menu: Submenu<Wry>,
        transform_menu: Submenu<Wry>,
        /// The text submenus inside Transform, with the ids each one holds.
        transform_submenus: Vec<(Submenu<Wry>, Vec<String>)>,
        recent_menu: Submenu<Wry>,
        recent_paths: Mutex<Vec<String>>,
    }

    impl MenuHandles {
        /// The path behind an Open Recent item id such as "recent:3".
        pub fn recent_path(&self, id: &str) -> Option<String> {
            let index: usize = id.strip_prefix("recent:")?.parse().ok()?;
            self.recent_paths.lock().ok()?.get(index).cloned()
        }
    }

    fn item(
        app: &AppHandle,
        items: &mut HashMap<String, MenuItem<Wry>>,
        id: &str,
        label: &str,
        accelerator: Option<&str>,
    ) -> tauri::Result<MenuItem<Wry>> {
        let mut builder = MenuItemBuilder::with_id(id, label);
        if let Some(accelerator) = accelerator {
            builder = builder.accelerator(accelerator);
        }
        let built = builder.build(app)?;
        items.insert(id.to_string(), built.clone());
        Ok(built)
    }

    pub fn install(app: &AppHandle) -> tauri::Result<()> {
        let mut items: HashMap<String, MenuItem<Wry>> = HashMap::new();
        let about = AboutMetadata {
            name: Some("EditFiles".into()),
            version: Some(env!("CARGO_PKG_VERSION").into()),
            ..Default::default()
        };

        let settings = item(app, &mut items, "settings", "Settings…", Some("CmdOrCtrl+,"))?;
        let quit = item(app, &mut items, "quit", "Quit EditFiles", Some("CmdOrCtrl+Q"))?;
        let app_menu = SubmenuBuilder::new(app, "EditFiles")
            .about(Some(about))
            .separator()
            .item(&settings)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .item(&quit)
            .build()?;

        let recent_menu = SubmenuBuilder::new(app, "Open Recent").build()?;
        let file_menu = SubmenuBuilder::new(app, "File")
            .item(&item(app, &mut items, "new", "New…", Some("CmdOrCtrl+N"))?)
            .item(&item(app, &mut items, "open", "Open…", Some("CmdOrCtrl+O"))?)
            .item(&recent_menu)
            .separator()
            .item(&item(app, &mut items, "close-file", "Close Window", Some("CmdOrCtrl+W"))?)
            .item(&item(app, &mut items, "save", "Save", Some("CmdOrCtrl+S"))?)
            .item(&item(app, &mut items, "save-copy", "Save a Copy…", Some("CmdOrCtrl+Shift+S"))?)
            .item(&item(app, &mut items, "export", "Export…", Some("CmdOrCtrl+Shift+E"))?)
            .item(&item(app, &mut items, "revert", "Revert to Original", None)?)
            .separator()
            .item(&item(app, &mut items, "rename", "Rename…", None)?)
            .item(&item(app, &mut items, "reveal", "Show in Finder", None)?)
            .separator()
            .item(&item(app, &mut items, "combine", "Combine PDFs…", None)?)
            .item(&item(app, &mut items, "batch", "Batch…", None)?)
            .item(&item(app, &mut items, "compress-files", "Compress Files…", None)?)
            .separator()
            .item(&item(app, &mut items, "print", "Print…", Some("CmdOrCtrl+P"))?)
            .build()?;

        let find_menu = SubmenuBuilder::new(app, "Find")
            .item(&item(app, &mut items, "find", "Find…", Some("CmdOrCtrl+F"))?)
            .item(&item(app, &mut items, "find-replace", "Find and Replace…", Some("CmdOrCtrl+Alt+F"))?)
            .item(&item(app, &mut items, "find-next", "Find Next", Some("CmdOrCtrl+G"))?)
            .item(&item(app, &mut items, "find-previous", "Find Previous", Some("CmdOrCtrl+Shift+G"))?)
            .build()?;
        let edit_menu = SubmenuBuilder::new(app, "Edit")
            .item(&item(app, &mut items, "undo", "Undo", Some("CmdOrCtrl+Z"))?)
            .item(&item(app, &mut items, "redo", "Redo", Some("CmdOrCtrl+Shift+Z"))?)
            .separator()
            .cut()
            .copy()
            .paste()
            .select_all()
            .separator()
            .item(&find_menu)
            .build()?;

        let view_menu = SubmenuBuilder::new(app, "View")
            .item(&item(app, &mut items, "zoom-actual", "Actual Size", Some("CmdOrCtrl+0"))?)
            .item(&item(app, &mut items, "zoom-in", "Zoom In", Some("CmdOrCtrl+="))?)
            .item(&item(app, &mut items, "zoom-out", "Zoom Out", Some("CmdOrCtrl+-"))?)
            .item(&item(app, &mut items, "zoom-fit", "Zoom to Fit", Some("CmdOrCtrl+9"))?)
            .separator()
            .item(&item(app, &mut items, "go-to-page", "Go to Page…", Some("CmdOrCtrl+Alt+G"))?)
            .separator()
            .item(&item(app, &mut items, "search", "Search…", Some("CmdOrCtrl+K"))?)
            .separator()
            .fullscreen()
            .build()?;

        let mut transform_builder = SubmenuBuilder::new(app, "Transform");
        let mut group = "";
        for (id, label, kind, item_group, _) in TRANSFORM_ITEMS {
            if *kind != "table" {
                continue;
            }
            if !group.is_empty() && group != *item_group {
                transform_builder = transform_builder.separator();
            }
            group = item_group;
            let full_id = format!("transform:{id}");
            transform_builder = transform_builder.item(&item(app, &mut items, &full_id, label, None)?);
        }
        // Text items: one submenu each, in first-appearance order.
        let mut submenu_names: Vec<&str> = Vec::new();
        for (_, _, kind, _, submenu) in TRANSFORM_ITEMS {
            let name = if submenu.is_empty() { "Structured" } else { *submenu };
            if *kind == "text" && !submenu_names.contains(&name) {
                submenu_names.push(name);
            }
        }
        let mut transform_submenus: Vec<(Submenu<Wry>, Vec<String>)> = Vec::new();
        if !submenu_names.is_empty() {
            transform_builder = transform_builder.separator();
        }
        for name in submenu_names {
            let mut builder = SubmenuBuilder::new(app, name);
            let mut ids = Vec::new();
            let mut group = "";
            for (id, label, kind, item_group, submenu) in TRANSFORM_ITEMS {
                let item_submenu = if submenu.is_empty() { "Structured" } else { *submenu };
                if *kind != "text" || item_submenu != name {
                    continue;
                }
                if !group.is_empty() && group != *item_group {
                    builder = builder.separator();
                }
                group = item_group;
                ids.push(id.to_string());
                let full_id = format!("transform:{id}");
                builder = builder.item(&item(app, &mut items, &full_id, label, None)?);
            }
            let built = builder.build()?;
            transform_builder = transform_builder.item(&built);
            transform_submenus.push((built, ids));
        }
        let transform_menu = transform_builder.build()?;

        let mut tools_builder = SubmenuBuilder::new(app, "Tools");
        for (id, label, accelerator) in TOOL_ITEMS {
            let full_id = format!("tool:{id}");
            tools_builder = tools_builder.item(&item(app, &mut items, &full_id, label, *accelerator)?);
        }
        let tools_menu = tools_builder.build()?;

        let window_menu = SubmenuBuilder::new(app, "Window")
            .minimize()
            .maximize()
            .separator()
            .item(&item(app, &mut items, "home", "Home", Some("CmdOrCtrl+Shift+H"))?)
            .bring_all_to_front()
            .build()?;
        window_menu.set_as_windows_menu_for_nsapp()?;

        let help_menu = SubmenuBuilder::new(app, "Help")
            .item(&item(app, &mut items, "help", "EditFiles Help", None)?)
            .item(&item(app, &mut items, "shortcuts", "Keyboard Shortcuts", None)?)
            .item(&item(app, &mut items, "formats", "Supported File Types", None)?)
            .build()?;

        let menu = MenuBuilder::new(app)
            .items(&[
                &app_menu,
                &file_menu,
                &edit_menu,
                &transform_menu,
                &view_menu,
                &tools_menu,
                &window_menu,
                &help_menu,
            ])
            .build()?;
        app.set_menu(menu)?;

        app.manage(MenuHandles {
            items,
            tools_menu,
            transform_menu,
            transform_submenus,
            recent_menu,
            recent_paths: Mutex::new(Vec::new()),
        });
        apply(app, &MenuState { home: true, ..Default::default() });
        Ok(())
    }

    /// Enable the items the focused window can use.
    pub fn apply(app: &AppHandle, state: &MenuState) {
        let Some(handles) = app.try_state::<MenuHandles>() else {
            return;
        };
        let set = |id: &str, enabled: bool| {
            if let Some(item) = handles.items.get(id) {
                let _ = item.set_enabled(enabled);
            }
        };
        set("save", state.save);
        set("save-copy", state.save_copy);
        set("export", state.export);
        set("revert", state.revert);
        set("print", state.print);
        set("rename", state.rename);
        set("reveal", state.reveal);
        set("find", state.find);
        set("find-replace", state.find_replace);
        set("find-next", state.find_step);
        set("find-previous", state.find_step);
        if let Some(item) = handles.items.get("go-to-page") {
            let _ = item.set_text(if state.go_to_line { "Go to Line…" } else { "Go to Page…" });
            let _ = item.set_enabled(state.go_to_page || state.go_to_line);
        }
        set("close-file", true);
        for (id, key) in [("zoom-actual", "actual"), ("zoom-in", "in"), ("zoom-out", "out"), ("zoom-fit", "fit")] {
            set(id, state.zoom.iter().any(|value| value == key));
        }
        for (id, verb, action) in [("undo", "Undo", &state.undo), ("redo", "Redo", &state.redo)] {
            if let Some(item) = handles.items.get(id) {
                let _ = item.set_text(history_label(verb, action.as_deref()));
                let _ = item.set_enabled(action.is_some());
            }
        }
        for (id, _, _) in TOOL_ITEMS {
            set(&format!("tool:{id}"), state.tools.iter().any(|tool| tool == id));
        }
        let _ = handles.tools_menu.set_enabled(!state.home && !state.tools.is_empty());
        let applies = |id: &str| state.transforms.iter().any(|transform| transform == id);
        for (id, _, _, _, _) in TRANSFORM_ITEMS {
            set(&format!("transform:{id}"), applies(id));
        }
        // A submenu whose items are all disabled is disabled too.
        for (submenu, ids) in &handles.transform_submenus {
            let _ = submenu.set_enabled(ids.iter().any(|id| applies(id)));
        }
        let _ = handles.transform_menu.set_enabled(!state.home && !state.transforms.is_empty());
    }

    /// Rebuild File > Open Recent from `paths`, newest first.
    pub fn set_recent(app: &AppHandle, paths: Vec<String>) {
        let Some(handles) = app.try_state::<MenuHandles>() else {
            return;
        };
        let menu = &handles.recent_menu;
        if let Ok(existing) = menu.items() {
            for entry in existing {
                let _ = menu.remove(&entry);
            }
        }
        for (index, title) in recent_titles(&paths).into_iter().enumerate() {
            if let Ok(entry) = MenuItemBuilder::with_id(format!("recent:{index}"), title).build(app) {
                let _ = menu.append(&entry);
            }
        }
        if !paths.is_empty() {
            if let Ok(separator) = PredefinedMenuItem::separator(app) {
                let _ = menu.append(&separator);
            }
        }
        if let Ok(clear) = MenuItemBuilder::with_id("clear-recents", "Clear Menu")
            .enabled(!paths.is_empty())
            .build(app)
        {
            let _ = menu.append(&clear);
        }
        if let Ok(mut stored) = handles.recent_paths.lock() {
            *stored = paths;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_history_items() {
        assert_eq!(history_label("Undo", Some("Crop")), "Undo Crop");
        assert_eq!(history_label("Redo", None), "Redo");
        assert_eq!(history_label("Undo", Some("")), "Undo");
    }

    #[test]
    fn adds_the_folder_when_recent_names_collide() {
        let titles = recent_titles(&[
            "/Users/a/Finance/Budget.csv".into(),
            "/Users/a/Old/Budget.csv".into(),
            "/Users/a/Contract.pdf".into(),
        ]);
        assert_eq!(titles, vec!["Budget.csv — Finance", "Budget.csv — Old", "Contract.pdf"]);
    }

    #[test]
    fn reads_a_partial_menu_state() {
        let state: MenuState = serde_json::from_str(r#"{"save":true,"zoom":["fit"],"undo":"Crop"}"#).unwrap();
        assert!(state.save && !state.export);
        assert_eq!(state.zoom, vec!["fit"]);
        assert_eq!(state.undo.as_deref(), Some("Crop"));
        assert!(routes_to_window("tool:crop") && routes_to_window("save") && !routes_to_window("quit"));
        assert!(routes_to_window("transform:trim-spaces"));
    }
}
