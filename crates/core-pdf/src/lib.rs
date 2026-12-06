//! Byte-oriented PDF operations shared by the native app and the web build.
//!
//! Nothing in this crate knows about files, paths, Tauri or the browser. Callers
//! hand in PDF bytes and receive PDF bytes back.

use lopdf::{Dictionary, Document, Object, ObjectId};
use std::collections::{HashMap, HashSet};

pub const MAX_PDF_BYTES: usize = 512 * 1024 * 1024;
pub const MAX_SPLIT_PAGES: usize = 500;

const MAX_COPY_DEPTH: usize = 128;

fn load_document(bytes: &[u8]) -> Result<Document, String> {
    if bytes.is_empty() {
        return Err("This PDF is empty.".into());
    }
    if bytes.len() > MAX_PDF_BYTES {
        return Err("This PDF is larger than the 512 MB limit.".into());
    }
    let document = Document::load_mem(bytes).map_err(|error| {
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

pub fn page_count(bytes: &[u8]) -> Result<usize, String> {
    Ok(load_document(bytes)?.get_pages().len())
}

fn save_document(document: &mut Document) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    document
        .save_to(&mut bytes)
        .map_err(|_| "The PDF copy could not be written.".to_string())?;
    Ok(bytes)
}

fn inherited_page_attribute(document: &Document, page_id: ObjectId, key: &[u8]) -> Option<Object> {
    let mut current = page_id;
    let mut visited = HashSet::new();
    loop {
        if !visited.insert(current) {
            return None;
        }
        let node = document.get_dictionary(current).ok()?;
        if let Ok(value) = node.get(key) {
            match document.dereference(value) {
                Ok((_, Object::Null)) | Err(_) => {}
                Ok(_) => return Some(value.clone()),
            }
        }
        match node.get(b"Parent") {
            Err(_) | Ok(Object::Null) => return None,
            Ok(parent) => current = parent.as_reference().ok()?,
        }
    }
}

fn materialized_page(document: &Document, page_id: ObjectId) -> Result<Dictionary, String> {
    let mut page = document
        .get_dictionary(page_id)
        .map_err(|_| "A PDF page could not be read.".to_string())?
        .clone();
    for key in [b"MediaBox".as_slice(), b"CropBox", b"Resources", b"Rotate"] {
        if let Some(value) = inherited_page_attribute(document, page_id, key) {
            page.set(key.to_vec(), value);
        }
    }
    page.remove(b"Parent");
    page.remove(b"B");
    page.remove(b"StructParents");
    Ok(page)
}

fn is_structural_document_node(object: &Object) -> bool {
    let Object::Dictionary(dict) = object else {
        return false;
    };
    matches!(
        dict.get(b"Type").and_then(|value| value.as_name()).ok(),
        Some(b"Page" | b"Pages" | b"Catalog")
    )
}

fn copy_object(
    source: &Document,
    object: &Object,
    target: &mut Document,
    copied: &mut HashMap<ObjectId, ObjectId>,
    depth: usize,
) -> Result<Object, String> {
    if depth > MAX_COPY_DEPTH {
        return Err("This PDF has too many nested objects to copy safely.".into());
    }
    match object {
        Object::Reference(id) => {
            if let Some(mapped) = copied.get(id) {
                return Ok(Object::Reference(*mapped));
            }
            let value = source
                .get_object(*id)
                .map_err(|_| "A PDF object could not be copied.".to_string())?;
            if is_structural_document_node(value) {
                return Ok(Object::Null);
            }
            let new_id = target.new_object_id();
            copied.insert(*id, new_id);
            let cloned = copy_object(source, value, target, copied, depth + 1)?;
            target.objects.insert(new_id, cloned);
            Ok(Object::Reference(new_id))
        }
        Object::Array(items) => {
            let mut copy = Vec::with_capacity(items.len());
            for item in items {
                copy.push(copy_object(source, item, target, copied, depth + 1)?);
            }
            Ok(Object::Array(copy))
        }
        Object::Dictionary(dictionary) => {
            let mut copy = Dictionary::new();
            for (key, value) in dictionary.iter() {
                if key == b"Parent" || key == b"P" {
                    continue;
                }
                copy.set(
                    key.clone(),
                    copy_object(source, value, target, copied, depth + 1)?,
                );
            }
            Ok(Object::Dictionary(copy))
        }
        Object::Stream(stream) => {
            let mut dictionary = Dictionary::new();
            for (key, value) in stream.dict.iter() {
                dictionary.set(
                    key.clone(),
                    copy_object(source, value, target, copied, depth + 1)?,
                );
            }
            Ok(Object::Stream(lopdf::Stream::new(
                dictionary,
                stream.content.clone(),
            )))
        }
        other => Ok(other.clone()),
    }
}

fn write_pages(document: &Document, pages: &[u32]) -> Result<Vec<u8>, String> {
    if pages.is_empty() {
        return Err("Choose at least one page.".into());
    }
    let available = document.get_pages();
    let mut target = Document::with_version("1.5");
    let pages_id = target.new_object_id();
    let mut page_refs = Vec::with_capacity(pages.len());
    let mut copied = HashMap::new();

    for number in pages {
        let page_id = *available
            .get(number)
            .ok_or_else(|| format!("Page {number} does not exist in this PDF."))?;
        let page = materialized_page(document, page_id)?;
        let mut page_object = copy_object(
            document,
            &Object::Dictionary(page),
            &mut target,
            &mut copied,
            0,
        )?;
        if let Object::Dictionary(ref mut dict) = page_object {
            dict.set("Parent", pages_id);
        }
        page_refs.push(target.add_object(page_object));
    }

    let kids: Vec<Object> = page_refs.iter().map(|id| Object::Reference(*id)).collect();
    let mut pages_dictionary = Dictionary::new();
    pages_dictionary.set("Type", "Pages");
    pages_dictionary.set("Kids", kids);
    pages_dictionary.set("Count", page_refs.len() as u32);
    target
        .objects
        .insert(pages_id, Object::Dictionary(pages_dictionary));
    let mut catalog = Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = target.add_object(catalog);
    target.trailer.set("Root", catalog_id);
    target.compress();
    save_document(&mut target)
}

pub fn extract_pdf_pages(bytes: &[u8], pages: &[u32]) -> Result<Vec<u8>, String> {
    let document = load_document(bytes)?;
    write_pages(&document, pages)
}

pub fn merge_pdfs(sources: &[Vec<u8>]) -> Result<(Vec<u8>, usize), String> {
    if sources.len() < 2 {
        return Err("Choose at least two PDFs to combine.".into());
    }
    let mut documents = Vec::with_capacity(sources.len());
    let mut total_pages = 0;
    for source in sources {
        let document = load_document(source)?;
        total_pages += document.get_pages().len();
        documents.push(document);
    }

    let mut target = Document::with_version("1.5");
    let pages_id = target.new_object_id();
    let mut page_refs = Vec::with_capacity(total_pages);

    for document in &documents {
        let mut copied = HashMap::new();
        for (_, page_id) in document.get_pages() {
            let page = materialized_page(document, page_id)?;
            let mut page_object = copy_object(
                document,
                &Object::Dictionary(page),
                &mut target,
                &mut copied,
                0,
            )?;
            if let Object::Dictionary(ref mut dict) = page_object {
                dict.set("Parent", pages_id);
            }
            page_refs.push(target.add_object(page_object));
        }
    }

    let kids: Vec<Object> = page_refs.iter().map(|id| Object::Reference(*id)).collect();
    let mut pages_dictionary = Dictionary::new();
    pages_dictionary.set("Type", "Pages");
    pages_dictionary.set("Kids", kids);
    pages_dictionary.set("Count", page_refs.len() as u32);
    target
        .objects
        .insert(pages_id, Object::Dictionary(pages_dictionary));
    let mut catalog = Dictionary::new();
    catalog.set("Type", "Catalog");
    catalog.set("Pages", pages_id);
    let catalog_id = target.add_object(catalog);
    target.trailer.set("Root", catalog_id);
    target.compress();
    Ok((save_document(&mut target)?, page_refs.len()))
}

pub fn rotate_pdf_pages(bytes: &[u8], pages: &[u32], degrees: i64) -> Result<Vec<u8>, String> {
    if degrees % 90 != 0 {
        return Err("Rotation must be a multiple of 90 degrees.".into());
    }
    let mut document = load_document(bytes)?;
    let available = document.get_pages();
    let mut seen = HashSet::new();
    let targets: Vec<ObjectId> = if pages.is_empty() {
        available.values().copied().collect()
    } else {
        let mut selected = Vec::new();
        for number in pages {
            let page_id = available
                .get(number)
                .copied()
                .ok_or_else(|| format!("Page {number} does not exist in this PDF."))?;
            if seen.insert(page_id) {
                selected.push(page_id);
            }
        }
        selected
    };

    let delta = degrees.rem_euclid(360);
    for page_id in targets {
        let current = inherited_page_attribute(&document, page_id, b"Rotate")
            .and_then(|value| {
                document
                    .dereference(&value)
                    .ok()
                    .and_then(|(_, resolved)| resolved.as_i64().ok())
            })
            .unwrap_or(0)
            .rem_euclid(360);
        let page = document
            .get_object_mut(page_id)
            .and_then(|object| object.as_dict_mut())
            .map_err(|_| "A PDF page could not be rotated.".to_string())?;
        page.set("Rotate", (current + delta).rem_euclid(360));
    }

    document.compress();
    save_document(&mut document)
}

pub fn split_pdf(bytes: &[u8]) -> Result<Vec<Vec<u8>>, String> {
    let document = load_document(bytes)?;
    let count = document.get_pages().len();
    if count == 0 {
        return Err("This PDF has no pages.".into());
    }
    if count > MAX_SPLIT_PAGES {
        return Err("Split is limited to 500 pages at a time.".into());
    }
    let mut pages = Vec::with_capacity(count);
    for number in 1..=count {
        pages.push(write_pages(&document, &[number as u32])?);
    }
    Ok(pages)
}

pub fn compress_pdf(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut document = load_document(bytes)?;
    document.compress();
    save_document(&mut document)
}

#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &[u8] = include_bytes!("../../../fixtures/sample-3-page.pdf");

    #[test]
    fn reads_page_count() {
        assert_eq!(page_count(FIXTURE).expect("fixture"), 3);
    }

    #[test]
    fn extracts_in_requested_order() {
        let bytes = extract_pdf_pages(FIXTURE, &[2, 1]).expect("extract");
        assert_eq!(page_count(&bytes).expect("extracted"), 2);
    }

    #[test]
    fn merges_two_documents() {
        let (bytes, pages) = merge_pdfs(&[FIXTURE.to_vec(), FIXTURE.to_vec()]).expect("merge");
        assert_eq!(pages, 6);
        assert_eq!(page_count(&bytes).expect("merged"), 6);
    }

    #[test]
    fn rotates_all_pages() {
        let bytes = rotate_pdf_pages(FIXTURE, &[], 90).expect("rotate");
        let document = Document::load_mem(&bytes).expect("load rotated");
        let page_id = *document.get_pages().get(&1).expect("page");
        let rotation = document
            .get_dictionary(page_id)
            .expect("dictionary")
            .get(b"Rotate")
            .and_then(|value| value.as_i64())
            .expect("rotation");
        assert_eq!(rotation, 90);
    }

    #[test]
    fn splits_every_page() {
        let pages = split_pdf(FIXTURE).expect("split");
        assert_eq!(pages.len(), 3);
        for page in pages {
            assert_eq!(page_count(&page).expect("page"), 1);
        }
    }

    #[test]
    fn compresses_and_keeps_pages() {
        let bytes = compress_pdf(FIXTURE).expect("compress");
        assert_eq!(page_count(&bytes).expect("compressed"), 3);
    }

    #[test]
    fn rejects_too_few_sources() {
        assert!(merge_pdfs(&[FIXTURE.to_vec()]).is_err());
    }

    #[test]
    fn rejects_non_pdf_bytes() {
        assert!(page_count(b"not a pdf").is_err());
    }
}
