//! Install Font: copy a font file into the user's font folder (docs/REDESIGN.md 5, Font).

use std::path::{Path, PathBuf};

const FONT_EXTENSIONS: [&str; 4] = ["ttf", "otf", "woff", "woff2"];

/// The folder fonts are installed into for this user.
fn user_fonts_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("Your home folder could not be found.")?;
    if cfg!(target_os = "macos") {
        Ok(PathBuf::from(home).join("Library").join("Fonts"))
    } else {
        Ok(PathBuf::from(home).join(".local").join("share").join("fonts"))
    }
}

/// Copy `source` into `fonts_dir`, refusing to replace a font that is already there.
pub fn install_font_into(source: &Path, fonts_dir: &Path) -> Result<PathBuf, String> {
    let ext = source
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !FONT_EXTENSIONS.contains(&ext.as_str()) {
        return Err("Only TTF, OTF, WOFF and WOFF2 files can be installed.".into());
    }
    if !source.is_file() {
        return Err("That font file is no longer there. It may have been moved or deleted.".into());
    }
    let name = source.file_name().ok_or("That font file has no name.")?;
    std::fs::create_dir_all(fonts_dir).map_err(|_| "Your font folder could not be created.".to_string())?;
    let destination = fonts_dir.join(name);
    if destination.exists() {
        return Err(format!(
            "{} is already installed.",
            Path::new(name).to_string_lossy()
        ));
    }
    std::fs::copy(source, &destination).map_err(|_| "The font could not be copied into your font folder.".to_string())?;
    Ok(destination)
}

#[tauri::command]
pub fn install_font(path: String) -> Result<String, String> {
    let installed = install_font_into(Path::new(&path), &user_fonts_dir()?)?;
    Ok(installed.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installs_once_and_refuses_other_files() {
        let root = std::env::temp_dir().join(format!("editfiles-fonts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let font = root.join("Sample.ttf");
        std::fs::write(&font, b"\0\x01\0\0").unwrap();
        let fonts_dir = root.join("Fonts");

        let installed = install_font_into(&font, &fonts_dir).unwrap();
        assert_eq!(installed, fonts_dir.join("Sample.ttf"));
        assert!(install_font_into(&font, &fonts_dir).unwrap_err().contains("already installed"));

        let text = root.join("notes.txt");
        std::fs::write(&text, b"hi").unwrap();
        assert!(install_font_into(&text, &fonts_dir).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
