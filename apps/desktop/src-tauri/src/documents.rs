use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
pub struct PdfInfo {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub pages: usize,
}

pub fn canonical_pdf(path: &Path) -> Result<PathBuf, String> {
    let canonical = fs::canonicalize(path)
        .map_err(|_| "This file could not be found.".to_string())?;
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "This file could not be read.".to_string())?;
    if !metadata.is_file() {
        return Err("That path is not a file.".into());
    }
    let is_pdf = canonical
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false);
    if !is_pdf {
        return Err("EditFiles can only open PDF files for now.".into());
    }
    if metadata.len() > 512 * 1024 * 1024 {
        return Err("This PDF is larger than the 512 MB limit.".into());
    }
    Ok(canonical)
}

pub fn inspect_pdf(path: &Path) -> Result<PdfInfo, String> {
    let canonical = canonical_pdf(path)?;
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "This file could not be read.".to_string())?;

    let document = lopdf::Document::load(&canonical).map_err(|error| {
        let message = error.to_string().to_lowercase();
        if message.contains("encrypt") || message.contains("password") {
            "This PDF is password-protected. Unlock it first.".to_string()
        } else {
            "Could not read this PDF. It may be damaged or use an unsupported format.".to_string()
        }
    })?;

    if document.is_encrypted() {
        return Err("This PDF is password-protected. Unlock it first.".into());
    }

    let pages = document.get_pages().len();
    if pages == 0 {
        return Err("This PDF has no pages.".into());
    }

    let name = canonical
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Document.pdf")
        .to_string();

    Ok(PdfInfo {
        path: canonical.to_string_lossy().to_string(),
        name,
        size: metadata.len(),
        pages,
    })
}

pub fn label_for_path(path: &str) -> String {
    let digest = Sha256::digest(path.as_bytes());
    let mut label = String::with_capacity(20);
    label.push_str("doc-");
    for byte in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(label, "{byte:02x}");
    }
    label
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_stable_and_unique() {
        let first = label_for_path("/tmp/a.pdf");
        let second = label_for_path("/tmp/a.pdf");
        let third = label_for_path("/tmp/b.pdf");
        assert_eq!(first, second);
        assert_ne!(first, third);
        assert!(first.starts_with("doc-"));
        assert_eq!(first.len(), 20);
    }

    #[test]
    fn reads_the_fixture_page_count() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample-3-page.pdf");
        let info = inspect_pdf(&fixture).expect("fixture should parse");
        assert_eq!(info.pages, 3);
        assert!(info.size > 0);
        assert_eq!(info.name, "sample-3-page.pdf");
    }
}
