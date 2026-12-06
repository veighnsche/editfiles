use crate::files::canonical_file;
use std::fs;
use std::path::Path;

const MAX_DOCUMENT_BYTES: u64 = 64 * 1024 * 1024;
const MAX_RTF_BYTES: u64 = 4 * 1024 * 1024;

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

pub fn read_document_text(path: &Path) -> Result<String, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "This document could not be read.".to_string())?;
    let limit = if extension == "rtf" {
        MAX_RTF_BYTES
    } else {
        MAX_DOCUMENT_BYTES
    };
    if metadata.len() > limit {
        return Err(if extension == "rtf" {
            "This RTF document is larger than the preview limit.".into()
        } else {
            "This document is larger than the 64 MB preview limit.".into()
        });
    }
    let bytes = fs::read(&canonical)
        .map_err(|_| "This document could not be read.".to_string())?;
    editfiles_core_office::read_document_text(&bytes, &extension)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_rtf_text() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.rtf");
        let text = read_document_text(&fixture).expect("rtf text");
        assert!(text.contains("EditFiles RTF fixture"));
        assert!(text.contains("café"));
        assert!(text.contains("second"));
        assert!(text.contains('€'));
    }

    #[test]
    fn reads_docx_text() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.docx");
        let text = read_document_text(&fixture).expect("docx text");
        assert!(text.contains("EditFiles Office fixture"));
        assert!(text.contains("second paragraph"));
    }
}
