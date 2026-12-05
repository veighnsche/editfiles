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

fn cp1252(byte: u8) -> char {
    match byte {
        0x80 => '€',
        0x82 => '‚',
        0x83 => 'ƒ',
        0x84 => '„',
        0x85 => '…',
        0x86 => '†',
        0x87 => '‡',
        0x88 => 'ˆ',
        0x89 => '‰',
        0x8a => 'Š',
        0x8b => '‹',
        0x8c => 'Œ',
        0x8e => 'Ž',
        0x91 => '‘',
        0x92 => '’',
        0x93 => '“',
        0x94 => '”',
        0x95 => '•',
        0x96 => '–',
        0x97 => '—',
        0x98 => '˜',
        0x99 => '™',
        0x9a => 'š',
        0x9b => '›',
        0x9c => 'œ',
        0x9e => 'ž',
        0x9f => 'Ÿ',
        _ => byte as char,
    }
}

fn skip_rtf_group(chars: &[char], mut index: usize) -> usize {
    let mut depth = 0usize;
    while index < chars.len() {
        match chars[index] {
            '{' => depth += 1,
            '}' => {
                if depth == 0 {
                    return index + 1;
                }
                depth -= 1;
            }
            _ => {}
        }
        index += 1;
    }
    index
}

fn read_rtf_number(chars: &[char], mut index: usize) -> (Option<i64>, usize) {
    let mut value = String::new();
    if index < chars.len() && chars[index] == '-' {
        value.push('-');
        index += 1;
    }
    while index < chars.len() && chars[index].is_ascii_digit() {
        value.push(chars[index]);
        index += 1;
    }
    (value.parse().ok(), index)
}

fn rtf_text(bytes: &[u8]) -> String {
    let source = String::from_utf8_lossy(bytes);
    let chars: Vec<char> = source.chars().collect();
    let mut output = String::new();
    let mut index = 0usize;
    let mut unicode_skip = 1usize;

    while index < chars.len() {
        let current = chars[index];
        if current == '{' || current == '}' {
            index += 1;
            continue;
        }
        if current != '\\' {
            if current != '\r' && current != '\n' {
                output.push(current);
            }
            index += 1;
            continue;
        }

        index += 1;
        if index >= chars.len() {
            break;
        }
        let next = chars[index];
        if next == '\\' || next == '{' || next == '}' {
            output.push(next);
            index += 1;
            continue;
        }
        if next == '\'' {
            if index + 2 < chars.len() {
                let hex: String = chars[index + 1..index + 3].iter().collect();
                if let Ok(byte) = u8::from_str_radix(&hex, 16) {
                    output.push(cp1252(byte));
                }
                index += 3;
            } else {
                break;
            }
            continue;
        }
        if next == '*' {
            index = skip_rtf_group(&chars, index + 1);
            continue;
        }
        if next == 'u' {
            index += 1;
            let (value, next_index) = read_rtf_number(&chars, index);
            index = next_index;
            if let Some(number) = value {
                let code = if number < 0 {
                    (number + 65536) as u32
                } else {
                    number as u32
                };
                if let Some(character) = char::from_u32(code) {
                    output.push(character);
                }
            }
            let mut skipped = 0usize;
            while index < chars.len() && skipped < unicode_skip {
                if chars[index] == '\\' {
                    break;
                }
                index += 1;
                skipped += 1;
            }
            continue;
        }
        if next.is_ascii_alphabetic() {
            let start = index;
            while index < chars.len() && chars[index].is_ascii_alphabetic() {
                index += 1;
            }
            let word: String = chars[start..index].iter().collect();
            let (parameter, next_index) = read_rtf_number(&chars, index);
            index = next_index;
            if index < chars.len() && chars[index] == ' ' {
                index += 1;
            }
            match word.as_str() {
                "par" | "line" | "sect" | "page" => output.push('\n'),
                "tab" => output.push('\t'),
                "uc" => {
                    if let Some(value) = parameter {
                        unicode_skip = value.max(0) as usize;
                    }
                }
                "fonttbl" | "colortbl" | "stylesheet" | "info" | "pict" | "object"
                | "header" | "footer" | "footnote" | "annotation" | "field" | "fldinst" => {
                    index = skip_rtf_group(&chars, index);
                }
                _ => {}
            }
            continue;
        }
        index += 1;
    }

    output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn slide_sort_key(name: &str) -> u32 {
    let digits: String = name.chars().filter(|character| character.is_ascii_digit()).collect();
    digits.parse().unwrap_or(0)
}

pub fn read_document_text(path: &Path) -> Result<String, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);

    if extension == "rtf" {
        let metadata = std::fs::metadata(&canonical)
            .map_err(|_| "This document could not be read.".to_string())?;
        if metadata.len() > (MAX_TEXT_BYTES * 2) as u64 {
            return Err("This RTF document is larger than the preview limit.".into());
        }
        let bytes = std::fs::read(&canonical)
            .map_err(|_| "This document could not be read.".to_string())?;
        let text = rtf_text(&bytes);
        if text.is_empty() {
            return Err("No readable text was found in this document.".into());
        }
        return Ok(text);
    }

    if extension == "doc" || extension == "ppt" {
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
