//! Show a written file in the system file manager, or open it with its default app.
//! These end every save, export and extract with a next step (docs/REDESIGN.md 2.5).

use std::path::{Path, PathBuf};
use std::process::Command;

/// The program and arguments that reveal `path` in the platform's file manager.
pub fn reveal_command(path: &Path) -> (String, Vec<String>) {
    let shown = path.to_string_lossy().to_string();
    if cfg!(target_os = "macos") {
        ("open".into(), vec!["-R".into(), shown])
    } else if cfg!(target_os = "windows") {
        ("explorer".into(), vec![format!("/select,{shown}")])
    } else {
        // Most Linux file managers cannot select a file; open its folder instead.
        let folder = if path.is_dir() {
            path.to_path_buf()
        } else {
            path.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("/"))
        };
        ("xdg-open".into(), vec![folder.to_string_lossy().to_string()])
    }
}

/// The program and arguments that open `path` with its default app.
pub fn open_command(path: &Path) -> (String, Vec<String>) {
    let shown = path.to_string_lossy().to_string();
    if cfg!(target_os = "macos") {
        ("open".into(), vec![shown])
    } else if cfg!(target_os = "windows") {
        // `start` treats the first quoted argument as a window title, so pass an empty one.
        ("cmd".into(), vec!["/C".into(), "start".into(), String::new(), shown])
    } else {
        ("xdg-open".into(), vec![shown])
    }
}

fn existing(path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err("That location is not a full path.".into());
    }
    if !path.exists() {
        return Err("That file is no longer there. It may have been moved or deleted.".into());
    }
    Ok(path)
}

fn run((program, args): (String, Vec<String>)) -> Result<(), String> {
    Command::new(&program)
        .args(&args)
        .spawn()
        .map(|_| ())
        .map_err(|_| "The file manager could not be opened.".into())
}

#[tauri::command]
pub fn reveal_in_finder(path: String) -> Result<(), String> {
    run(reveal_command(&existing(&path)?))
}

#[tauri::command]
pub fn open_with_default_app(path: String) -> Result<(), String> {
    run(open_command(&existing(&path)?))
}

fn validated_external_url(url: &str) -> Result<&str, String> {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.bytes().any(|b| {
            b <= 0x20 || b == 0x7f || matches!(b, b'"' | b'<' | b'>' | b'`' | b'|' | b'^')
        })
    {
        return Err("That link cannot be opened.".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:") {
        Ok(trimmed)
    } else {
        Err("Only web and mail links can be opened.".into())
    }
}

fn open_url_command(url: &str) -> (String, Vec<String>) {
    if cfg!(target_os = "macos") {
        ("open".into(), vec![url.to_string()])
    } else if cfg!(target_os = "windows") {
        // Avoid `cmd /C start` so shell metacharacters like `&` in query strings are never parsed.
        (
            "rundll32".into(),
            vec!["url.dll,FileProtocolHandler".into(), url.to_string()],
        )
    } else {
        ("xdg-open".into(), vec![url.to_string()])
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let safe = validated_external_url(&url)?;
    run(open_url_command(safe))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reveal_and_open_name_the_file() {
        let path = Path::new("/tmp/Report copy.pdf");
        let (_, reveal) = reveal_command(path);
        let (_, open) = open_command(path);
        assert!(reveal.iter().any(|arg| arg.contains("Report copy.pdf") || arg == "/tmp"));
        assert!(open.iter().any(|arg| arg.ends_with("Report copy.pdf")));
        #[cfg(target_os = "macos")]
        assert_eq!(reveal, vec!["-R".to_string(), "/tmp/Report copy.pdf".to_string()]);
    }

    #[test]
    fn refuses_relative_and_missing_paths() {
        assert!(existing("relative/file.txt").is_err());
        assert!(existing("/definitely/not/here/editfiles.txt").is_err());
        assert!(existing(&std::env::temp_dir().to_string_lossy()).is_ok());
    }

    #[test]
    fn validates_external_urls() {
        assert_eq!(validated_external_url("https://example.com/docs?a=1&b=2").unwrap(), "https://example.com/docs?a=1&b=2");
        assert_eq!(validated_external_url("mailto:hi@example.com").unwrap(), "mailto:hi@example.com");
        assert!(validated_external_url("file:///etc/passwd").is_err());
        assert!(validated_external_url("javascript:alert(1)").is_err());
        assert!(validated_external_url("https://example.com/a b").is_err());
        assert!(validated_external_url("https://example.com/\"bad").is_err());
        let (program, _) = open_url_command("https://example.com");
        assert_ne!(program, "cmd");
    }
}
