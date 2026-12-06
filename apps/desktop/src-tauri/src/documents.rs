use editfiles_core_pdf as pdf_core;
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
        return Err("This operation requires a PDF file.".into());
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

    let mut document = lopdf::Document::load(&canonical).map_err(|error| {
        let message = error.to_string().to_lowercase();
        if message.contains("encrypt") || message.contains("password") {
            "This PDF is password-protected. Unlock it first.".to_string()
        } else {
            "Could not read this PDF. It may be damaged or use an unsupported format.".to_string()
        }
    })?;

    if document.is_encrypted() && document.decrypt("").is_err() {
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

fn read_pdf_bytes(source: &Path) -> Result<Vec<u8>, String> {
    let canonical = canonical_pdf(source)?;
    fs::read(&canonical).map_err(|_| "This PDF could not be read from disk.".to_string())
}

fn write_pdf_bytes(destination: &Path, bytes: &[u8]) -> Result<u64, String> {
    let temp = crate::files::temp_sibling(destination)?;
    if fs::write(&temp, bytes).is_err() {
        let _ = fs::remove_file(&temp);
        return Err("The PDF copy could not be written.".to_string());
    }
    crate::files::finish_atomic(&temp, destination)
}

pub fn extract_pdf_pages(
    source: &Path,
    destination: &Path,
    pages: &[u32],
) -> Result<u64, String> {
    let bytes = read_pdf_bytes(source)?;
    let output = pdf_core::extract_pdf_pages(&bytes, pages)?;
    write_pdf_bytes(destination, &output)
}

pub fn merge_pdfs<P: AsRef<Path>>(sources: &[P], destination: &Path) -> Result<(usize, u64), String> {
    let mut documents = Vec::with_capacity(sources.len());
    for source in sources {
        documents.push(read_pdf_bytes(source.as_ref())?);
    }
    let (output, pages) = pdf_core::merge_pdfs(&documents)?;
    let bytes = write_pdf_bytes(destination, &output)?;
    Ok((pages, bytes))
}

pub fn rotate_pdf_pages(
    source: &Path,
    destination: &Path,
    pages: &[u32],
    degrees: i64,
) -> Result<u64, String> {
    let bytes = read_pdf_bytes(source)?;
    let output = pdf_core::rotate_pdf_pages(&bytes, pages, degrees)?;
    write_pdf_bytes(destination, &output)
}

pub fn split_pdf(source: &Path, destination: &Path) -> Result<(usize, u64), String> {
    let bytes = read_pdf_bytes(source)?;
    let pages = pdf_core::split_pdf(&bytes)?;
    if pages.is_empty() {
        return Err("This PDF has no pages.".into());
    }
    fs::create_dir_all(destination)
        .map_err(|_| "The output folder could not be created.".to_string())?;
    let stem = source
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("document");
    let width = pages.len().to_string().len().max(2);
    let mut written = 0;
    for (index, page) in pages.iter().enumerate() {
        let number = index + 1;
        let base = format!("{stem}-page-{number:0width$}");
        let mut path = destination.join(format!("{base}.pdf"));
        let mut suffix = 2;
        while path.exists() {
            path = destination.join(format!("{base}-{suffix}.pdf"));
            suffix += 1;
        }
        written += write_pdf_bytes(&path, page)?;
    }
    Ok((pages.len(), written))
}

#[cfg(test)]
mod page_operation_tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample-3-page.pdf")
    }

    fn temp_dir() -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let sequence = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "editfiles-pdf-{}-{stamp}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&path).expect("temp dir");
        path
    }

    #[test]
    fn extracts_pages_in_requested_order() {
        let directory = temp_dir();
        let destination = directory.join("two-pages.pdf");
        let bytes = extract_pdf_pages(&fixture(), &destination, &[2, 1]).expect("extract");
        assert!(bytes > 0);
        let info = inspect_pdf(&destination).expect("inspect extracted");
        assert_eq!(info.pages, 2);
        let document = lopdf::Document::load(&destination).expect("load extracted");
        assert_eq!(document.get_pages().len(), 2);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn merges_two_pdfs() {
        let directory = temp_dir();
        let destination = directory.join("merged.pdf");
        let sources = vec![
            fixture().to_string_lossy().to_string(),
            fixture().to_string_lossy().to_string(),
        ];
        let (pages, bytes) = merge_pdfs(&sources, &destination).expect("merge");
        assert_eq!(pages, 6);
        assert!(bytes > 0);
        assert_eq!(inspect_pdf(&destination).expect("inspect merged").pages, 6);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rotates_one_page() {
        let directory = temp_dir();
        let destination = directory.join("rotated.pdf");
        let bytes = rotate_pdf_pages(&fixture(), &destination, &[1], 90).expect("rotate");
        assert!(bytes > 0);
        let document = lopdf::Document::load(&destination).expect("load rotated");
        let page_id = *document.get_pages().get(&1).expect("page 1");
        let rotation = document
            .get_dictionary(page_id)
            .expect("page dict")
            .get(b"Rotate")
            .and_then(|value| value.as_i64())
            .unwrap_or(0);
        assert_eq!(rotation, 90);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn splits_every_page() {
        let directory = temp_dir();
        let (count, bytes) = split_pdf(&fixture(), &directory).expect("split");
        assert_eq!(count, 3);
        assert!(bytes > 0);
        for number in 1..=3 {
            let page = directory.join(format!("sample-3-page-page-{number:02}.pdf"));
            assert!(page.exists(), "missing {page:?}");
            assert_eq!(inspect_pdf(&page).expect("inspect page").pages, 1);
        }
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn extract_does_not_leak_unselected_pages_and_sets_valid_parent() {
        let directory = temp_dir();
        let source_path = directory.join("two-page-secret.pdf");
        let extracted_path = directory.join("only-page-1.pdf");

        let mut doc = lopdf::Document::with_version("1.5");
        let catalog_id = doc.new_object_id(); // (1, 0) in source!
        let pages_id = doc.new_object_id();
        let content1 = doc.add_object(lopdf::Stream::new(
            lopdf::Dictionary::new(),
            b"BT (PUBLIC-PAGE-1) Tj ET".to_vec(),
        ));
        let content2 = doc.add_object(lopdf::Stream::new(
            lopdf::Dictionary::new(),
            b"BT (CONFIDENTIAL-PAGE-2) Tj ET".to_vec(),
        ));
        let mut p1 = lopdf::Dictionary::new();
        p1.set("Type", "Page");
        p1.set("Parent", pages_id);
        p1.set("MediaBox", vec![0.into(), 0.into(), 612.into(), 792.into()]);
        p1.set("Contents", content1);
        let p1_id = doc.add_object(p1);

        let mut p2 = lopdf::Dictionary::new();
        p2.set("Type", "Page");
        p2.set("Parent", pages_id);
        p2.set("MediaBox", vec![0.into(), 0.into(), 612.into(), 792.into()]);
        p2.set("Contents", content2);
        let p2_id = doc.add_object(p2);

        let mut pages = lopdf::Dictionary::new();
        pages.set("Type", "Pages");
        pages.set("Kids", vec![p1_id.into(), p2_id.into()]);
        pages.set("Count", 2);
        doc.objects.insert(pages_id, lopdf::Object::Dictionary(pages));

        let mut catalog = lopdf::Dictionary::new();
        catalog.set("Type", "Catalog");
        catalog.set("Pages", pages_id);
        doc.objects.insert(catalog_id, lopdf::Object::Dictionary(catalog));
        doc.trailer.set("Root", catalog_id);
        doc.save(&source_path).expect("save source");

        extract_pdf_pages(&source_path, &extracted_path, &[1]).expect("extract page 1");

        let extracted = lopdf::Document::load(&extracted_path).expect("load extracted");
        assert_eq!(extracted.get_pages().len(), 1);
        let root_pages = extracted
            .catalog()
            .expect("catalog")
            .get(b"Pages")
            .expect("Pages ref")
            .as_reference()
            .expect("ref");
        let extracted_page_id = *extracted.get_pages().get(&1).expect("page 1");
        let page_parent = extracted
            .get_dictionary(extracted_page_id)
            .expect("page dict")
            .get(b"Parent")
            .expect("Parent")
            .as_reference()
            .expect("parent ref");
        assert_eq!(page_parent, root_pages);

        // Verify page 2's content stream was never cloned into the extracted PDF.
        for object in extracted.objects.values() {
            if let lopdf::Object::Stream(stream) = object {
                let raw = stream
                    .decompressed_content()
                    .unwrap_or_else(|_| stream.content.clone());
                let text = String::from_utf8_lossy(&raw);
                assert!(
                    !text.contains("CONFIDENTIAL-PAGE-2"),
                    "unselected page content leaked into extracted PDF"
                );
            }
        }
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn rotate_inherits_parent_rotation_and_deduplicates_pages() {
        let directory = temp_dir();
        let source_path = directory.join("inherited-rotate.pdf");
        let rotated_path = directory.join("rotated.pdf");

        let mut doc = lopdf::Document::load(fixture()).expect("load fixture");
        let pages_id = doc
            .catalog()
            .expect("catalog")
            .get(b"Pages")
            .expect("pages")
            .as_reference()
            .expect("ref");
        doc.get_object_mut(pages_id)
            .expect("pages obj")
            .as_dict_mut()
            .expect("pages dict")
            .set("Rotate", 90);
        doc.save(&source_path).expect("save inherited");

        rotate_pdf_pages(&source_path, &rotated_path, &[1, 1], 90).expect("rotate");
        let rotated = lopdf::Document::load(&rotated_path).expect("load rotated");
        let page_id = *rotated.get_pages().get(&1).expect("page 1");
        let angle = rotated
            .get_dictionary(page_id)
            .expect("page dict")
            .get(b"Rotate")
            .and_then(|value| value.as_i64())
            .unwrap_or(0);
        assert_eq!(angle, 180);
        let _ = fs::remove_dir_all(directory);
    }
}
