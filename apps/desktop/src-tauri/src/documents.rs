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

fn load_pdf(path: &Path) -> Result<lopdf::Document, String> {
    let canonical = canonical_pdf(path)?;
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
    Ok(document)
}

fn inherited_page_attribute(
    doc: &lopdf::Document,
    page_id: lopdf::ObjectId,
    key: &[u8],
) -> Option<lopdf::Object> {
    let mut current = page_id;
    let mut visited = std::collections::HashSet::new();
    loop {
        if !visited.insert(current) {
            return None;
        }
        let node = doc.get_dictionary(current).ok()?;
        if let Ok(value) = node.get(key) {
            match doc.dereference(value) {
                Ok((_, lopdf::Object::Null)) | Err(_) => {}
                Ok(_) => return Some(value.clone()),
            }
        }
        match node.get(b"Parent") {
            Err(_) | Ok(lopdf::Object::Null) => return None,
            Ok(parent) => current = parent.as_reference().ok()?,
        }
    }
}

fn materialized_page(
    doc: &lopdf::Document,
    page_id: lopdf::ObjectId,
) -> Result<lopdf::Dictionary, String> {
    let mut page = doc
        .get_dictionary(page_id)
        .map_err(|_| "A PDF page could not be read.".to_string())?
        .clone();
    for key in [b"MediaBox".as_slice(), b"CropBox", b"Resources", b"Rotate"] {
        if let Some(value) = inherited_page_attribute(doc, page_id, key) {
            page.set(key.to_vec(), value);
        }
    }
    page.remove(b"Parent");
    Ok(page)
}

fn copy_object(
    source: &lopdf::Document,
    object: &lopdf::Object,
    target: &mut lopdf::Document,
    copied: &mut std::collections::HashMap<lopdf::ObjectId, lopdf::ObjectId>,
) -> Result<lopdf::Object, String> {
    match object {
        lopdf::Object::Reference(id) => {
            if let Some(mapped) = copied.get(id) {
                return Ok(lopdf::Object::Reference(*mapped));
            }
            let value = source
                .get_object(*id)
                .map_err(|_| "A PDF object could not be copied.".to_string())?;
            let new_id = target.new_object_id();
            copied.insert(*id, new_id);
            let cloned = copy_object(source, value, target, copied)?;
            target.objects.insert(new_id, cloned);
            Ok(lopdf::Object::Reference(new_id))
        }
        lopdf::Object::Array(items) => {
            let mut copy = Vec::with_capacity(items.len());
            for item in items {
                copy.push(copy_object(source, item, target, copied)?);
            }
            Ok(lopdf::Object::Array(copy))
        }
        lopdf::Object::Dictionary(dictionary) => {
            let mut copy = lopdf::Dictionary::new();
            for (key, value) in dictionary.iter() {
                copy.set(key.clone(), copy_object(source, value, target, copied)?);
            }
            Ok(lopdf::Object::Dictionary(copy))
        }
        lopdf::Object::Stream(stream) => {
            let mut dictionary = lopdf::Dictionary::new();
            for (key, value) in stream.dict.iter() {
                dictionary.set(key.clone(), copy_object(source, value, target, copied)?);
            }
            Ok(lopdf::Object::Stream(lopdf::Stream::new(
                dictionary,
                stream.content.clone(),
            )))
        }
        other => Ok(other.clone()),
    }
}

fn write_pages(
    source: &lopdf::Document,
    destination: &Path,
    pages: &[u32],
) -> Result<u64, String> {
    if pages.is_empty() {
        return Err("Choose at least one page.".into());
    }
    let available = source.get_pages();
    let mut target = lopdf::Document::with_version("1.5");
    let pages_id = target.new_object_id();
    let mut page_refs = Vec::with_capacity(pages.len());

    for number in pages {
        let page_id = *available
            .get(number)
            .ok_or_else(|| format!("Page {number} does not exist in this PDF."))?;
        let mut page = materialized_page(source, page_id)?;
        page.set("Parent", pages_id);
        let mut copied = std::collections::HashMap::new();
        let page_object = copy_object(
            source,
            &lopdf::Object::Dictionary(page),
            &mut target,
            &mut copied,
        )?;
        page_refs.push(target.add_object(page_object));
    }

    let kids: Vec<lopdf::Object> = page_refs
        .iter()
        .map(|id| lopdf::Object::Reference(*id))
        .collect();
    let mut pages_dictionary = lopdf::Dictionary::new();
    pages_dictionary.set("Type", "Pages");
    pages_dictionary.set("Kids", kids);
    pages_dictionary.set("Count", page_refs.len() as u32);
    target
        .objects
        .insert(pages_id, lopdf::Object::Dictionary(pages_dictionary));
    let mut catalog = lopdf::Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = target.add_object(catalog);
    target.trailer.set("Root", catalog_id);
    target.compress();
    let temp = crate::files::temp_sibling(destination)?;
    if let Err(_) = target.save(&temp) {
        let _ = fs::remove_file(&temp);
        return Err("The PDF copy could not be written.".into());
    }
    crate::files::finish_atomic(&temp, destination)
}

pub fn extract_pdf_pages(
    source: &Path,
    destination: &Path,
    pages: &[u32],
) -> Result<u64, String> {
    let document = load_pdf(source)?;
    write_pages(&document, destination, pages)
}

pub fn merge_pdfs(sources: &[String], destination: &Path) -> Result<(usize, u64), String> {
    if sources.len() < 2 {
        return Err("Choose at least two PDFs to combine.".into());
    }
    let mut source_documents = Vec::with_capacity(sources.len());
    let mut total_pages = 0;
    for source in sources {
        let document = load_pdf(Path::new(source))?;
        total_pages += document.get_pages().len();
        source_documents.push(document);
    }

    let mut target = lopdf::Document::with_version("1.5");
    let pages_id = target.new_object_id();
    let mut page_refs = Vec::with_capacity(total_pages);

    for document in &source_documents {
        for (_, page_id) in document.get_pages() {
            let mut page = materialized_page(document, page_id)?;
            page.set("Parent", pages_id);
            let mut copied = std::collections::HashMap::new();
            let page_object = copy_object(
                document,
                &lopdf::Object::Dictionary(page),
                &mut target,
                &mut copied,
            )?;
            page_refs.push(target.add_object(page_object));
        }
    }

    let kids: Vec<lopdf::Object> = page_refs
        .iter()
        .map(|id| lopdf::Object::Reference(*id))
        .collect();
    let mut pages_dictionary = lopdf::Dictionary::new();
    pages_dictionary.set("Type", "Pages");
    pages_dictionary.set("Kids", kids);
    pages_dictionary.set("Count", page_refs.len() as u32);
    target
        .objects
        .insert(pages_id, lopdf::Object::Dictionary(pages_dictionary));
    let mut catalog = lopdf::Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = target.add_object(catalog);
    target.trailer.set("Root", catalog_id);
    target.compress();
    let temp = crate::files::temp_sibling(destination)?;
    if let Err(_) = target.save(&temp) {
        let _ = fs::remove_file(&temp);
        return Err("The combined PDF could not be written.".into());
    }
    let bytes = crate::files::finish_atomic(&temp, destination)?;
    Ok((page_refs.len(), bytes))
}

pub fn rotate_pdf_pages(
    source: &Path,
    destination: &Path,
    pages: &[u32],
    degrees: i64,
) -> Result<u64, String> {
    if degrees % 90 != 0 {
        return Err("Rotation must be a multiple of 90 degrees.".into());
    }
    let mut document = load_pdf(source)?;
    let available = document.get_pages();
    let targets: Vec<lopdf::ObjectId> = if pages.is_empty() {
        available.values().copied().collect()
    } else {
        pages
            .iter()
            .map(|number| {
                available
                    .get(number)
                    .copied()
                    .ok_or_else(|| format!("Page {number} does not exist in this PDF."))
            })
            .collect::<Result<_, _>>()?
    };

    for page_id in targets {
        let page = document
            .get_object_mut(page_id)
            .and_then(|object| object.as_dict_mut())
            .map_err(|_| "A PDF page could not be rotated.".to_string())?;
        let current = page
            .get(b"Rotate")
            .and_then(|value| value.as_i64())
            .unwrap_or(0);
        page.set("Rotate", (current + degrees).rem_euclid(360));
    }

    document.compress();
    let temp = crate::files::temp_sibling(destination)?;
    if let Err(_) = document.save(&temp) {
        let _ = fs::remove_file(&temp);
        return Err("The rotated PDF could not be written.".into());
    }
    crate::files::finish_atomic(&temp, destination)
}

pub fn split_pdf(source: &Path, destination: &Path) -> Result<(usize, u64), String> {
    let document = load_pdf(source)?;
    let count = document.get_pages().len();
    if count == 0 {
        return Err("This PDF has no pages.".into());
    }
    if count > 500 {
        return Err("Split is limited to 500 pages at a time.".into());
    }
    fs::create_dir_all(destination)
        .map_err(|_| "The output folder could not be created.".to_string())?;
    let stem = source
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("document");
    let mut bytes = 0;
    for number in 1..=count {
        let base = format!("{stem}-page-{number:02}");
        let mut path = destination.join(format!("{base}.pdf"));
        let mut suffix = 2;
        while path.exists() {
            path = destination.join(format!("{base}-{suffix}.pdf"));
            suffix += 1;
        }
        bytes += write_pages(&document, &path, &[number as u32])?;
    }
    Ok((count, bytes))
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
}
