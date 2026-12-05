use crate::files::canonical_file;
use quick_xml::Reader;
use quick_xml::events::Event;
use std::fs::File;
use std::io::Read;
use std::path::Path;

const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn local_name(name: &str) -> String {
    name.rsplit(':').next().unwrap_or(name).to_string()
}

fn xml_text(xml: &str, break_tags: &[&str]) -> String {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut output = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Text(text)) => {
                if let Ok(decoded) = quick_xml::escape::unescape(text.as_ref()) {
                    output.push_str(&decoded);
                }
            }
            Ok(Event::End(end)) => {
                let name = local_name(end.name().as_ref());
                if break_tags.contains(&name.as_str()) {
                    output.push('\n');
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    while output.contains("\n\n\n") {
        output = output.replace("\n\n\n", "\n\n");
    }
    output.trim().to_string()
}

fn zip_entry_text(archive: &mut zip::ZipArchive<File>, name: &str) -> Option<String> {
    let mut entry = archive.by_name(name).ok()?;
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).to_string())
}

fn slide_sort_key(name: &str) -> u32 {
    let digits: String = name.chars().filter(|character| character.is_ascii_digit()).collect();
    digits.parse().unwrap_or(0)
}

pub fn read_document_text(path: &Path) -> Result<String, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);

    if extension == "doc" || extension == "ppt" || extension == "rtf" {
        return Err(
            "This legacy binary format needs a conversion engine. The file is unchanged."
                .into(),
        );
    }

    if !["docx", "pptx", "odt", "odp", "epub"].contains(&extension.as_str()) {
        return Err("This document format does not have a text preview yet.".into());
    }

    let file = File::open(&canonical)
        .map_err(|_| "This document could not be opened.".to_string())?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|_| "This document is not a readable package.".to_string())?;

    let mut text = String::new();

    match extension.as_str() {
        "docx" => {
            if let Some(xml) = zip_entry_text(&mut archive, "word/document.xml") {
                text = xml_text(&xml, &["p"]);
            }
        }
        "odt" | "odp" => {
            if let Some(xml) = zip_entry_text(&mut archive, "content.xml") {
                text = xml_text(&xml, &["p", "h", "li"]);
            }
        }
        "pptx" => {
            let mut slides: Vec<String> = archive
                .file_names()
                .filter_map(|name| name.ok())
                .map(|name| name.into_owned())
                .filter(|name| name.starts_with("ppt/slides/slide") && name.ends_with(".xml"))
                .collect();
            slides.sort_by_key(|name| slide_sort_key(name));
            for name in slides {
                if let Some(xml) = zip_entry_text(&mut archive, &name) {
                    let slide_text = xml_text(&xml, &["p"]);
                    if !slide_text.is_empty() {
                        text.push_str(&slide_text);
                        text.push_str("\n\n");
                    }
                }
            }
        }
        "epub" => {
            let mut pages: Vec<String> = archive
                .file_names()
                .filter_map(|name| name.ok())
                .map(|name| name.into_owned())
                .filter(|name| {
                    (name.ends_with(".xhtml") || name.ends_with(".html"))
                        && !name.contains("nav")
                        && !name.contains("toc")
                })
                .collect();
            pages.sort();
            for name in pages {
                if let Some(xml) = zip_entry_text(&mut archive, &name) {
                    let page_text = xml_text(&xml, &["p", "div", "h1", "h2", "h3", "li"]);
                    if !page_text.is_empty() {
                        text.push_str(&page_text);
                        text.push_str("\n\n");
                    }
                }
            }
        }
        _ => {}
    }

    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("No readable text was found in this document.".into());
    }
    if text.len() > MAX_TEXT_BYTES {
        return Err("This document has more text than the preview limit.".into());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_docx_text() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.docx");
        let text = read_document_text(&fixture).expect("docx text");
        assert!(text.contains("EditFiles Office fixture"));
        assert!(text.contains("second paragraph"));
    }
}
