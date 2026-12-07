use crate::files::canonical_file;
use editfiles_core_office::ReadOptions;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::Path;

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

/// Read the document's text parts only. The package is opened as a stream and each text
/// part is decompressed straight into the XML parser, so embedded images, fonts and other
/// media are never loaded (docs/LARGE_FILES_PLAN.md 4D). The caps live in the shared core.
pub fn read_document_text(path: &Path) -> Result<String, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);
    let metadata = fs::metadata(&canonical)
        .map_err(|_| "This document could not be read.".to_string())?;
    let file = File::open(&canonical)
        .map_err(|_| "This document could not be read.".to_string())?;
    let reader = BufReader::new(file);
    // The native command has no job id, so there is nowhere to send progress yet.
    let mut progress = |_done: u64, _total: u64| {};
    editfiles_core_office::read_document_text_stream(
        reader,
        Some(metadata.len()),
        &extension,
        &ReadOptions::default(),
        &mut progress,
    )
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

    #[test]
    fn opens_a_media_heavy_package_without_reading_its_picture() {
        // A stored (uncompressed) 8 MB picture in front of the text: if the reader touched
        // the media part's bytes, the elapsed time or the allocation count would show it.
        // The core has the byte-range proof; here we check the path opens and reads text.
        use std::io::Write;
        let directory = std::env::temp_dir().join(format!(
            "editfiles-office-media-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).expect("directory");
        let path = directory.join("media-heavy.docx");
        {
            let mut buffer = std::io::Cursor::new(Vec::new());
            {
                let mut writer = zip::ZipWriter::new(&mut buffer);
                let stored = zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored);
                writer.start_file("word/media/image1.png", stored).expect("media");
                writer.write_all(&vec![0x7f; 8 * 1024 * 1024]).expect("media bytes");
                let text = r#"<w:document><w:body><w:p><w:r><w:t>Media-heavy note</w:t></w:r></w:p></w:body></w:document>"#;
                writer.start_file("word/document.xml", stored).expect("document");
                writer.write_all(text.as_bytes()).expect("document bytes");
                writer.finish().expect("finish");
            }
            fs::write(&path, buffer.into_inner()).expect("write package");
        }
        let started = std::time::Instant::now();
        let text = read_document_text(&path).expect("docx text");
        assert_eq!(text, "Media-heavy note");
        assert!(
            started.elapsed() < std::time::Duration::from_secs(5),
            "the media part was read instead of skipped"
        );
        fs::remove_dir_all(&directory).expect("cleanup");
    }
}
