//! Byte-oriented PDF operations shared by the native app and the web build.
//!
//! Nothing in this crate knows about files, paths, Tauri or the browser. Callers
//! hand in PDF bytes and receive PDF bytes back.

use lopdf::{Dictionary, Document, Object, ObjectId};
use std::collections::{HashMap, HashSet};

pub const MAX_PDF_BYTES: usize = 2 * 1024 * 1024 * 1024;
pub const MAX_SPLIT_PAGES: usize = 500;

const MAX_COPY_DEPTH: usize = 128;

fn load_document(bytes: &[u8]) -> Result<Document, String> {
    if bytes.is_empty() {
        return Err("This PDF is empty.".into());
    }
    if bytes.len() > MAX_PDF_BYTES {
        return Err("This PDF is larger than the 2 GB limit.".into());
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

fn copy_page_into(
    document: &Document,
    page_id: ObjectId,
    target: &mut Document,
    pages_id: ObjectId,
    copied: &mut HashMap<ObjectId, ObjectId>,
    page_refs: &mut Vec<ObjectId>,
) -> Result<(), String> {
    let page = materialized_page(document, page_id)?;
    let mut page_object = copy_object(
        document,
        &Object::Dictionary(page),
        target,
        copied,
        0,
    )?;
    if let Object::Dictionary(ref mut dict) = page_object {
        dict.set("Parent", pages_id);
    }
    page_refs.push(target.add_object(page_object));
    Ok(())
}

fn finish_pages(
    target: &mut Document,
    pages_id: ObjectId,
    page_refs: Vec<ObjectId>,
) -> Result<Vec<u8>, String> {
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
    save_document(target)
}

fn write_pages_of(
    document: &Document,
    pages: &[u32],
    mut check: impl FnMut(usize, usize) -> Result<(), String>,
) -> Result<Vec<u8>, String> {
    if pages.is_empty() {
        return Err("Choose at least one page.".into());
    }
    let available = document.get_pages();
    let mut target = Document::with_version("1.5");
    let pages_id = target.new_object_id();
    let mut page_refs = Vec::with_capacity(pages.len());
    let mut copied = HashMap::new();

    for (index, number) in pages.iter().enumerate() {
        check(index, pages.len())?;
        let page_id = *available
            .get(number)
            .ok_or_else(|| format!("Page {number} does not exist in this PDF."))?;
        copy_page_into(
            document,
            page_id,
            &mut target,
            pages_id,
            &mut copied,
            &mut page_refs,
        )?;
    }

    finish_pages(&mut target, pages_id, page_refs)
}

/// Write only `pages` (1-based, in the given order) from `bytes` into a new PDF.
pub fn write_pages(bytes: &[u8], pages: &[u32]) -> Result<Vec<u8>, String> {
    write_pages_checked(bytes, pages, |_, _| Ok(()))
}

/// As `write_pages`, reporting each page and stopping when `check` returns an error.
pub fn write_pages_checked(
    bytes: &[u8],
    pages: &[u32],
    check: impl FnMut(usize, usize) -> Result<(), String>,
) -> Result<Vec<u8>, String> {
    let document = load_document(bytes)?;
    write_pages_of(&document, pages, check)
}

/// The 1-based page numbers of a `total`-page PDF with `removed` left out, in order.
pub fn pages_without(total: usize, removed: &[u32]) -> Result<Vec<u32>, String> {
    if total == 0 {
        return Err("This PDF has no pages.".into());
    }
    let mut remove = HashSet::with_capacity(removed.len());
    for number in removed {
        if *number == 0 || *number as usize > total {
            return Err(format!("Page {number} does not exist in this PDF."));
        }
        remove.insert(*number);
    }
    let kept: Vec<u32> = (1..=total as u32)
        .filter(|number| !remove.contains(number))
        .collect();
    if kept.is_empty() {
        return Err("A PDF needs at least one page.".into());
    }
    Ok(kept)
}

/// The page order after moving page `from` to land at 1-based position `to`.
pub fn pages_moved(total: usize, from: u32, to: u32) -> Result<Vec<u32>, String> {
    if total == 0 {
        return Err("This PDF has no pages.".into());
    }
    if from == 0 || from as usize > total {
        return Err(format!("Page {from} does not exist in this PDF."));
    }
    if to == 0 || to as usize > total {
        return Err(format!("Page {to} does not exist in this PDF."));
    }
    if from == to {
        return Ok((1..=total as u32).collect());
    }
    let mut order: Vec<u32> = (1..=total as u32)
        .filter(|number| *number != from)
        .collect();
    order.insert((to - 1) as usize, from);
    Ok(order)
}

/// Insert every page of `source` into `target` so the first inserted page is at 1-based `to`.
pub fn insert_pdf_pages(target: &[u8], source: &[u8], to: u32) -> Result<(Vec<u8>, usize), String> {
    let target_document = load_document(target)?;
    let source_document = load_document(source)?;
    let target_pages = target_document.get_pages();
    let source_pages = source_document.get_pages();
    let total = target_pages.len();
    if total == 0 {
        return Err("This PDF has no pages.".into());
    }
    if to == 0 || to as usize > total + 1 {
        return Err(format!("Page {to} does not exist in this PDF."));
    }
    if source_pages.is_empty() {
        return Err("The PDF to insert has no pages.".into());
    }

    let mut output = Document::with_version("1.5");
    let pages_id = output.new_object_id();
    let mut page_refs = Vec::with_capacity(total + source_pages.len());
    let mut copied_target = HashMap::new();
    let mut copied_source = HashMap::new();

    for number in 1..=total as u32 {
        if number == to {
            for source_number in 1..=source_pages.len() as u32 {
                let page_id = source_pages[&source_number];
                copy_page_into(
                    &source_document,
                    page_id,
                    &mut output,
                    pages_id,
                    &mut copied_source,
                    &mut page_refs,
                )?;
            }
        }
        copy_page_into(
            &target_document,
            target_pages[&number],
            &mut output,
            pages_id,
            &mut copied_target,
            &mut page_refs,
        )?;
    }
    if to as usize == total + 1 {
        for source_number in 1..=source_pages.len() as u32 {
            let page_id = source_pages[&source_number];
            copy_page_into(
                &source_document,
                page_id,
                &mut output,
                pages_id,
                &mut copied_source,
                &mut page_refs,
            )?;
        }
    }

    let count = page_refs.len();
    Ok((finish_pages(&mut output, pages_id, page_refs)?, count))
}

pub fn extract_pdf_pages(bytes: &[u8], pages: &[u32]) -> Result<Vec<u8>, String> {
    let document = load_document(bytes)?;
    write_pages_of(&document, pages, |_, _| Ok(()))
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
    rotate_pdf_pages_checked(bytes, pages, degrees, |_, _| Ok(()))
}

/// As `rotate_pdf_pages`, reporting each page and stopping when `check` returns an error.
pub fn rotate_pdf_pages_checked(
    bytes: &[u8],
    pages: &[u32],
    degrees: i64,
    mut check: impl FnMut(usize, usize) -> Result<(), String>,
) -> Result<Vec<u8>, String> {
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
    let total = targets.len();
    for (index, page_id) in targets.into_iter().enumerate() {
        check(index, total)?;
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
        pages.push(write_pages_of(&document, &[number as u32], |_, _| Ok(()))?);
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

    #[test]
    fn page_orders_for_delete_and_move() {
        assert_eq!(pages_without(3, &[2]).expect("delete"), vec![1, 3]);
        assert_eq!(pages_without(3, &[1, 3]).expect("delete"), vec![2]);
        assert!(pages_without(3, &[1, 2, 3]).is_err());
        assert!(pages_without(3, &[4]).is_err());

        assert_eq!(pages_moved(3, 1, 3).expect("move"), vec![2, 3, 1]);
        assert_eq!(pages_moved(3, 3, 1).expect("move"), vec![3, 1, 2]);
        assert_eq!(pages_moved(3, 2, 2).expect("move"), vec![1, 2, 3]);
        assert!(pages_moved(3, 0, 1).is_err());
        assert!(pages_moved(3, 1, 4).is_err());
    }

    #[test]
    fn write_pages_keeps_the_requested_order() {
        let bytes = write_pages(FIXTURE, &[3, 1]).expect("write");
        assert_eq!(page_count(&bytes).expect("count"), 2);
        let document = Document::load_mem(&bytes).expect("load");
        assert_eq!(document.get_pages().len(), 2);
    }

    #[test]
    fn inserts_source_pages_at_the_requested_position() {
        let target = document_with_widths(&[100, 200, 300]);
        let source = document_with_widths(&[400, 500]);
        let (bytes, pages) = insert_pdf_pages(&target, &source, 2).expect("insert");
        assert_eq!(pages, 5);
        assert_eq!(widths_of(&bytes), vec![100, 400, 500, 200, 300]);

        let (at_start, pages) = insert_pdf_pages(&target, &source, 1).expect("insert at start");
        assert_eq!(pages, 5);
        assert_eq!(widths_of(&at_start), vec![400, 500, 100, 200, 300]);

        let (at_end, pages) = insert_pdf_pages(&target, &source, 4).expect("insert at end");
        assert_eq!(pages, 5);
        assert_eq!(widths_of(&at_end), vec![100, 200, 300, 400, 500]);
        assert!(insert_pdf_pages(&target, &source, 6).is_err());
    }

    fn document_with_widths(widths: &[i64]) -> Vec<u8> {
        let mut document = Document::with_version("1.5");
        let pages_id = document.new_object_id();
        let mut kids = Vec::new();
        for width in widths {
            let mut page = Dictionary::new();
            page.set("Type", "Page");
            page.set("Parent", pages_id);
            page.set(
                "MediaBox",
                vec![0.into(), 0.into(), (*width).into(), 100.into()],
            );
            kids.push(Object::Reference(document.add_object(page)));
        }
        let mut pages = Dictionary::new();
        pages.set("Type", "Pages");
        pages.set("Kids", kids);
        pages.set("Count", widths.len() as u32);
        document
            .objects
            .insert(pages_id, Object::Dictionary(pages));
        let mut catalog = Dictionary::new();
        catalog.set("Type", "Catalog");
        catalog.set("Pages", pages_id);
        let catalog_id = document.add_object(catalog);
        document.trailer.set("Root", catalog_id);
        let mut bytes = Vec::new();
        document.save_to(&mut bytes).expect("save test document");
        bytes
    }

    fn widths_of(bytes: &[u8]) -> Vec<i64> {
        let document = Document::load_mem(bytes).expect("load test document");
        document
            .get_pages()
            .values()
            .map(|page_id| {
                document
                    .get_dictionary(*page_id)
                    .expect("page dictionary")
                    .get(b"MediaBox")
                    .expect("MediaBox")
                    .as_array()
                    .expect("MediaBox array")[2]
                    .as_i64()
                    .expect("width")
            })
            .collect()
    }
}
