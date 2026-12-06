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

fn decode_entity(entity: &str) -> Option<String> {
    if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
        let code = u32::from_str_radix(hex, 16).ok()?;
        return char::from_u32(code).map(|ch| ch.to_string());
    }
    if let Some(dec) = entity.strip_prefix('#') {
        let code = dec.parse::<u32>().ok()?;
        return char::from_u32(code).map(|ch| ch.to_string());
    }
    let resolved = match entity {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" => "\u{00A0}",
        "ndash" => "–",
        "mdash" => "—",
        "hellip" => "…",
        "lsquo" => "‘",
        "rsquo" => "’",
        "ldquo" => "“",
        "rdquo" => "”",
        "copy" => "©",
        "reg" => "®",
        "trade" => "™",
        _ => return None,
    };
    Some(resolved.to_string())
}

fn xml_text(xml: &str, break_tags: &[&str], skip_tags: &[&str]) -> String {
    let mut reader = Reader::from_str(xml);
    let mut output = String::new();
    let mut skip_depth = 0usize;

    loop {
        match reader.read_event() {
            Ok(Event::Start(start)) => {
                let name = local_name(start.name().as_ref()).to_ascii_lowercase();
                if skip_tags.contains(&name.as_str()) {
                    skip_depth += 1;
                }
            }
            Ok(Event::Empty(empty)) => {
                if skip_depth == 0 {
                    let name = local_name(empty.name().as_ref()).to_ascii_lowercase();
                    if name == "br" {
                        output.push('\n');
                    } else if name == "tab" {
                        output.push('\t');
                    }
                }
            }
            Ok(Event::Text(text)) => {
                if skip_depth == 0 {
                    if let Ok(decoded) = quick_xml::escape::unescape(text.as_ref()) {
                        output.push_str(&decoded);
                    } else {
                        output.push_str(text.as_ref());
                    }
                }
            }
            Ok(Event::CData(cdata)) => {
                if skip_depth == 0 {
                    output.push_str(cdata.as_ref());
                }
            }
            Ok(Event::GeneralRef(entity)) => {
                if skip_depth == 0 {
                    if let Some(decoded) = decode_entity(entity.as_ref()) {
                        output.push_str(&decoded);
                    }
                }
            }
            Ok(Event::End(end)) => {
                let name = local_name(end.name().as_ref()).to_ascii_lowercase();
                if skip_tags.contains(&name.as_str()) {
                    skip_depth = skip_depth.saturating_sub(1);
                } else if skip_depth == 0 && break_tags.contains(&name.as_str()) {
                    output.push('\n');
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    let mut normalized = String::with_capacity(output.len());
    let mut blank_run = 0usize;
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !normalized.is_empty() && blank_run == 0 {
                normalized.push('\n');
                blank_run += 1;
            }
            continue;
        }
        blank_run = 0;
        if !normalized.is_empty() && !normalized.ends_with('\n') {
            normalized.push('\n');
        }
        normalized.push_str(trimmed);
        normalized.push('\n');
    }
    normalized.trim().to_string()
}

fn zip_entry_text(archive: &mut zip::ZipArchive<File>, name: &str) -> Result<Option<String>, String> {
    let Ok(entry) = archive.by_name(name) else {
        return Ok(None);
    };
    let limit = (MAX_TEXT_BYTES * 4) as u64;
    let mut bytes = Vec::new();
    entry
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "This document could not be read.".to_string())?;
    if bytes.len() as u64 > limit {
        return Err("This document has more content than the preview limit.".into());
    }
    Ok(Some(String::from_utf8_lossy(&bytes).to_string()))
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
            '\\' => {
                index += 2;
                continue;
            }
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
        if next == 'u'
            && index + 1 < chars.len()
            && (chars[index + 1].is_ascii_digit() || chars[index + 1] == '-')
        {
            index += 1;
            let (value, next_index) = read_rtf_number(&chars, index);
            index = next_index;
            if index < chars.len() && chars[index] == ' ' {
                index += 1;
            }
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
                    if index + 3 < chars.len() && chars[index + 1] == '\'' {
                        index += 4;
                        skipped += 1;
                        continue;
                    }
                    break;
                }
                if chars[index] == '{' || chars[index] == '}' {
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
            if let Some(xml) = zip_entry_text(&mut archive, "word/document.xml")? {
                text = xml_text(&xml, &["p"], &[]);
            }
        }
        "odt" | "odp" => {
            if let Some(xml) = zip_entry_text(&mut archive, "content.xml")? {
                text = xml_text(&xml, &["p", "h", "li"], &[]);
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
                if let Some(xml) = zip_entry_text(&mut archive, &name)? {
                    let slide_text = xml_text(&xml, &["p"], &[]);
                    if !slide_text.is_empty() {
                        text.push_str(&slide_text);
                        text.push_str("\n\n");
                        if text.len() > MAX_TEXT_BYTES {
                            return Err("This document has more text than the preview limit.".into());
                        }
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
                    let lower = name.to_ascii_lowercase();
                    let is_html = lower.ends_with(".xhtml") || lower.ends_with(".html");
                    let base = lower.rsplit('/').next().unwrap_or(lower.as_str());
                    let is_nav = matches!(
                        base,
                        "nav.xhtml" | "nav.html" | "toc.xhtml" | "toc.html" | "ncx.xhtml"
                    );
                    is_html && !is_nav
                })
                .collect();
            pages.sort();
            for name in pages {
                if let Some(xml) = zip_entry_text(&mut archive, &name)? {
                    let page_text = xml_text(
                        &xml,
                        &["p", "div", "h1", "h2", "h3", "h4", "li"],
                        &["head", "style", "script"],
                    );
                    if !page_text.is_empty() {
                        text.push_str(&page_text);
                        text.push_str("\n\n");
                        if text.len() > MAX_TEXT_BYTES {
                            return Err("This document has more text than the preview limit.".into());
                        }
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

    #[test]
    fn xml_text_preserves_entities_and_run_spaces() {
        let xml = r#"<w:document><w:body><w:p><w:r><w:t xml:space="preserve">R&amp;D </w:t></w:r><w:r><w:t>&lt;2026&gt; &#x2019;ok&#8217;</w:t></w:r></w:p></w:body></w:document>"#;
        let text = xml_text(xml, &["p"], &[]);
        assert_eq!(text, "R&D <2026> ’ok’");
    }

    #[test]
    fn rtf_handles_uc_ulnone_and_unicode_fallbacks() {
        let sample = br#"{\rtf1\ansi\uc1 \ul Hello\ulnone  \u8364\'80 world}"#;
        let text = rtf_text(sample);
        assert_eq!(text, "Hello € world");
    }
}
