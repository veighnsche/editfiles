//! Byte-oriented office document text extraction shared by the native app and web.
//!
//! Only the text parts of a package are opened (`word/document.xml`, `ppt/slides/*.xml`,
//! `content.xml`, the HTML pages of an EPUB). Fonts, images and other media are never read,
//! so a document that is mostly an embedded picture is as quick as its few paragraphs.
//! The ZIP central directory is read through a stream, and each text part is decompressed
//! straight into the XML parser, so the package itself is never loaded into memory.

use quick_xml::Reader;
use quick_xml::events::Event;
use std::io::{BufRead, BufReader, Cursor, Read, Seek};

/// The largest amount of text the reader produces (docs/LARGE_FILES_PLAN.md 4D).
pub const MAX_TEXT_BYTES: usize = 256 * 1024 * 1024;
/// The largest package the reader opens.
pub const MAX_DOCUMENT_BYTES: u64 = 256 * 1024 * 1024;
/// RTF has no ZIP container to stream, so it keeps its small cap.
const MAX_RTF_BYTES: u64 = 4 * 1024 * 1024;
/// A text part's XML costs a little more than the text it holds.
const MAX_XML_BYTES: u64 = MAX_DOCUMENT_BYTES * 2;

/// Limits for one read. The defaults are the app's caps; tests use smaller ones.
#[derive(Debug, Clone, Copy)]
pub struct ReadOptions {
    pub max_document_bytes: u64,
    pub max_text_bytes: usize,
}

impl Default for ReadOptions {
    fn default() -> Self {
        Self {
            max_document_bytes: MAX_DOCUMENT_BYTES,
            max_text_bytes: MAX_TEXT_BYTES,
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm;

fn local_name(name: &str) -> String {
    name.rsplit(':').next().unwrap_or(name).to_string()
}

fn decode_entity(entity: &str) -> Option<char> {
    if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
        let code = u32::from_str_radix(hex, 16).ok()?;
        return char::from_u32(code);
    }
    if let Some(dec) = entity.strip_prefix('#') {
        let code = dec.parse::<u32>().ok()?;
        return char::from_u32(code);
    }
    Some(match entity {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => '\u{00A0}',
        "ndash" => '–',
        "mdash" => '—',
        "hellip" => '…',
        "lsquo" => '‘',
        "rsquo" => '’',
        "ldquo" => '“',
        "rdquo" => '”',
        "copy" => '©',
        "reg" => '®',
        "trade" => '™',
        _ => return None,
    })
}

fn push_unescaped(sink: &mut TextSink, escaped: &str) -> Result<(), String> {
    let mut rest = escaped;
    while let Some(amp) = rest.find('&') {
        sink.push_text(&rest[..amp])?;
        let after = &rest[amp + 1..];
        let Some(end) = after.find(';').filter(|end| *end <= 32) else {
            // A bare "&" is not an entity: keep it.
            sink.push_text("&")?;
            rest = after;
            continue;
        };
        let entity = &after[..end];
        match decode_entity(entity) {
            Some(character) => {
                let mut buffer = [0u8; 4];
                sink.push_text(character.encode_utf8(&mut buffer))?;
            }
            None => {
                sink.push_text("&")?;
                sink.push_text(entity)?;
                sink.push_text(";")?;
            }
        }
        rest = &after[end + 1..];
    }
    sink.push_text(rest)
}

/// The visible text, normalized as the document window shows it: one trimmed line per
/// paragraph, with blank stretches collapsed to a single blank line.
struct TextSink {
    output: String,
    line: String,
    limit: usize,
}

impl TextSink {
    fn new(limit: usize) -> Self {
        Self {
            output: String::new(),
            line: String::new(),
            limit,
        }
    }

    fn len(&self) -> usize {
        self.output.len() + self.line.len()
    }

    fn overflow(&self) -> Result<(), String> {
        if self.len() > self.limit {
            return Err("This document has more text than the 256 MB limit.".into());
        }
        Ok(())
    }

    fn end_line(&mut self) {
        let trimmed = self.line.trim();
        if trimmed.is_empty() {
            if !self.output.is_empty() && !self.output.ends_with("\n\n") {
                self.output.push('\n');
            }
        } else {
            if !self.output.is_empty() && !self.output.ends_with('\n') {
                self.output.push('\n');
            }
            self.output.push_str(trimmed);
            self.output.push('\n');
        }
        self.line.clear();
    }

    fn push_text(&mut self, text: &str) -> Result<(), String> {
        if !text.contains('\n') && !text.contains('\r') {
            self.line.push_str(text);
        } else {
            for character in text.chars() {
                if character == '\n' || character == '\r' {
                    self.end_line();
                } else {
                    self.line.push(character);
                }
            }
        }
        if self.line.len() > self.limit {
            return Err("This document has more text than the 256 MB limit.".into());
        }
        self.overflow()
    }

    /// A paragraph or slide ends.
    fn push_break(&mut self) -> Result<(), String> {
        self.end_line();
        self.overflow()
    }

    fn finish(mut self) -> String {
        self.end_line();
        let end = self.output.trim_end().len();
        self.output.truncate(end);
        let start = self.output.len() - self.output.trim_start().len();
        if start > 0 {
            self.output.drain(..start);
        }
        self.output
    }
}

fn xml_text_reader<R: BufRead>(
    reader: R,
    break_tags: &[&str],
    skip_tags: &[&str],
    sink: &mut TextSink,
    cancel: &mut dyn FnMut() -> bool,
) -> Result<(), String> {
    let mut reader = Reader::from_reader(reader);
    let mut buffer = Vec::new();
    let mut skip_depth = 0usize;

    loop {
        if cancel() {
            return Err("Cancelled.".into());
        }
        match reader.read_event_into(&mut buffer) {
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
                        sink.push_break()?;
                    } else if name == "tab" {
                        sink.push_text("\t")?;
                    }
                }
            }
            Ok(Event::Text(text)) => {
                if skip_depth == 0 {
                    push_unescaped(sink, text.as_ref())?;
                }
            }
            Ok(Event::CData(cdata)) => {
                if skip_depth == 0 {
                    sink.push_text(cdata.as_ref())?;
                }
            }
            Ok(Event::GeneralRef(entity)) => {
                if skip_depth == 0 {
                    let entity = entity.as_ref();
                    if let Some(character) = decode_entity(entity) {
                        let mut encoded = [0u8; 4];
                        sink.push_text(character.encode_utf8(&mut encoded))?;
                    }
                }
            }
            Ok(Event::End(end)) => {
                let name = local_name(end.name().as_ref()).to_ascii_lowercase();
                if skip_tags.contains(&name.as_str()) {
                    skip_depth = skip_depth.saturating_sub(1);
                } else if skip_depth == 0 && break_tags.contains(&name.as_str()) {
                    sink.push_break()?;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buffer.clear();
    }

    Ok(())
}

/// Counts decompressed bytes so a read can show progress without buffering the part.
struct ProgressReader<'a, R> {
    inner: R,
    base: u64,
    seen: u64,
    total: u64,
    overall: u64,
    last_report: u64,
    report: &'a mut dyn FnMut(u64, u64),
}

impl<R: Read> Read for ProgressReader<'_, R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let read = self.inner.read(buffer)?;
        self.seen += read as u64;
        let step = 4 * 1024 * 1024;
        if read > 0 && (self.seen - self.last_report >= step || self.seen >= self.total) {
            self.last_report = self.seen;
            (self.report)((self.base + self.seen).min(self.overall), self.overall);
        }
        Ok(read)
    }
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

/// The text parts to read, in the order the window shows them.
fn text_parts<R: Read + Seek>(archive: &mut zip::ZipArchive<R>, extension: &str) -> Vec<String> {
    match extension {
        "docx" => vec!["word/document.xml".to_string()],
        "odt" | "odp" => vec!["content.xml".to_string()],
        "pptx" => {
            let mut slides: Vec<String> = archive
                .file_names()
                .filter_map(|name| name.ok())
                .map(|name| name.into_owned())
                .filter(|name| name.starts_with("ppt/slides/slide") && name.ends_with(".xml"))
                .collect();
            slides.sort_by_key(|name| slide_sort_key(name));
            slides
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
            pages
        }
        _ => Vec::new(),
    }
}

fn break_tags(extension: &str) -> &'static [&'static str] {
    match extension {
        "docx" | "pptx" => &["p"],
        "odt" | "odp" => &["p", "h", "li"],
        "epub" => &["p", "div", "h1", "h2", "h3", "h4", "li"],
        _ => &["p"],
    }
}

fn skip_tags(extension: &str) -> &'static [&'static str] {
    if extension == "epub" {
        &["head", "style", "script"]
    } else {
        &[]
    }
}

fn read_package_text<R: Read + Seek>(
    mut archive: zip::ZipArchive<R>,
    extension: &str,
    options: &ReadOptions,
    progress: &mut dyn FnMut(u64, u64),
    cancel: &mut dyn FnMut() -> bool,
) -> Result<String, String> {
    let parts = text_parts(&mut archive, extension);

    // Only the sizes of the text parts: every other entry, media included, is left alone.
    let mut sizes = Vec::with_capacity(parts.len());
    let mut overall = 0u64;
    for name in &parts {
        let Ok(entry) = archive.by_name(name) else {
            continue;
        };
        let size = entry.size();
        if size > MAX_XML_BYTES {
            return Err("This document has more text than the 256 MB limit.".into());
        }
        overall += size;
        sizes.push((name.clone(), size));
    }
    if sizes.is_empty() {
        return Err("No readable text was found in this document.".into());
    }

    let mut sink = TextSink::new(options.max_text_bytes);
    let mut base = 0u64;
    for (name, size) in sizes {
        let Ok(entry) = archive.by_name(&name) else {
            continue;
        };
        let counted = ProgressReader {
            inner: entry,
            base,
            seen: 0,
            total: size,
            overall,
            last_report: 0,
            report: progress,
        };
        xml_text_reader(
            BufReader::new(counted),
            break_tags(extension),
            skip_tags(extension),
            &mut sink,
            cancel,
        )?;
        sink.push_break()?;
        base += size;
        progress(base, overall);
    }

    let text = sink.finish();
    if text.is_empty() {
        return Err("No readable text was found in this document.".into());
    }
    Ok(text)
}

fn read_from<R: Read + Seek>(
    reader: R,
    byte_len: Option<u64>,
    extension: &str,
    options: &ReadOptions,
    progress: &mut dyn FnMut(u64, u64),
    cancel: &mut dyn FnMut() -> bool,
) -> Result<String, String> {
    let extension = extension.trim().trim_start_matches('.').to_ascii_lowercase();

    if extension == "rtf" {
        if byte_len.is_some_and(|len| len > MAX_RTF_BYTES) {
            return Err("This RTF document is larger than the preview limit.".into());
        }
        if cancel() {
            return Err("Cancelled.".into());
        }
        let mut bytes = Vec::new();
        reader
            .take(MAX_RTF_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "This document could not be read.".to_string())?;
        if bytes.len() as u64 > MAX_RTF_BYTES {
            return Err("This RTF document is larger than the preview limit.".into());
        }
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
    if byte_len.is_some_and(|len| len > options.max_document_bytes) {
        return Err("This document is larger than the 256 MB limit.".into());
    }

    let archive = zip::ZipArchive::new(reader)
        .map_err(|_| "This document is not a readable package.".to_string())?;
    read_package_text(archive, &extension, options, progress, cancel)
}

/// Read a package already in memory (the web build and the tests).
pub fn read_document_text(bytes: &[u8], extension: &str) -> Result<String, String> {
    let mut progress = |_done: u64, _total: u64| {};
    read_from(
        Cursor::new(bytes),
        Some(bytes.len() as u64),
        extension,
        &ReadOptions::default(),
        &mut progress,
        &mut || false,
    )
}

/// Read a package from a stream. The native app passes the open file, so a 256 MB document
/// costs the text and nothing else: the package and its media are never loaded.
pub fn read_document_text_stream<R: Read + Seek>(
    reader: R,
    byte_len: Option<u64>,
    extension: &str,
    options: &ReadOptions,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<String, String> {
    read_from(reader, byte_len, extension, options, progress, &mut || false)
}

/// The same reader with a Cancel check that runs between decompressed chunks.
pub fn read_document_text_stream_cancellable<R: Read + Seek>(
    reader: R,
    byte_len: Option<u64>,
    extension: &str,
    options: &ReadOptions,
    progress: &mut dyn FnMut(u64, u64),
    cancel: &mut dyn FnMut() -> bool,
) -> Result<String, String> {
    read_from(reader, byte_len, extension, options, progress, cancel)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn reads_docx_text() {
        let bytes = include_bytes!("../../../fixtures/sample.docx");
        let text = read_document_text(bytes, "docx").expect("docx text");
        assert!(text.contains("EditFiles"), "unexpected text: {text}");
    }

    #[test]
    fn reads_rtf_text() {
        let bytes = include_bytes!("../../../fixtures/sample.rtf");
        let text = read_document_text(bytes, "rtf").expect("rtf text");
        assert!(!text.is_empty());
    }

    #[test]
    fn xml_text_preserves_entities_and_run_spaces() {
        let mut sink = TextSink::new(MAX_TEXT_BYTES);
        let xml = r#"<w:document><w:body><w:p><w:r><w:t xml:space="preserve">R&amp;D </w:t></w:r><w:r><w:t>&lt;2026&gt; &#x2019;ok&#8217;</w:t></w:r></w:p></w:body></w:document>"#;
        xml_text_reader(xml.as_bytes(), &["p"], &[], &mut sink).expect("xml text");
        assert_eq!(sink.finish(), "R&D <2026> ’ok’");
    }

    #[test]
    fn rtf_handles_uc_ulnone_and_unicode_fallbacks() {
        let sample = br#"{\rtf1\ansi\uc1 \ul Hello\ulnone  \u8364\'80 world}"#;
        let text = rtf_text(sample);
        assert_eq!(text, "Hello € world");
    }

    #[test]
    fn rejects_legacy_and_unknown_formats() {
        assert!(read_document_text(b"", "doc").is_err());
        assert!(read_document_text(b"", "json").is_err());
    }

    fn package(parts: &[(&str, &[u8])]) -> Vec<u8> {

        let mut buffer = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            // Stored, so a test that measures byte ranges knows where an entry's data is.
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (name, bytes) in parts {
                writer.start_file(*name, options).expect("start file");
                writer.write_all(bytes).expect("write file");
            }
            writer.finish().expect("finish zip");
        }
        buffer.into_inner()
    }

    #[test]
    fn reads_only_the_text_part_of_a_media_heavy_package() {
        let text = r#"<w:document><w:body><w:p><w:r><w:t>Short note</w:t></w:r></w:p></w:body></w:document>"#;
        let media = vec![0x5a; 4 * 1024 * 1024];
        // A few small parts follow the picture, so reading the ZIP's trailing records
        // never has to touch the picture's bytes.
        let padding = vec![b' '; 8 * 1024];
        let bytes = package(&[
            ("word/media/image1.bin", media.as_slice()),
            ("word/document.xml", text.as_bytes()),
            ("word/settings.xml", padding.as_slice()),
        ]);

        // The media entry's data must stay untouched. A reader that loads the whole package
        // (or decodes every entry) would read it.
        struct Watch {
            data: Vec<u8>,
            forbidden: std::ops::Range<usize>,
            touched: std::sync::Arc<std::sync::atomic::AtomicBool>,
            position: usize,
        }
        impl Read for Watch {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                let end = (self.position + buffer.len()).min(self.data.len());
                if self.position < self.forbidden.end && end > self.forbidden.start {
                    self.touched
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                }
                let read = (&self.data[self.position..end]).read(buffer)?;
                self.position += read;
                Ok(read)
            }
        }
        impl Seek for Watch {
            fn seek(&mut self, from: std::io::SeekFrom) -> std::io::Result<u64> {
                let end = self.data.len() as i64;
                let next = match from {
                    std::io::SeekFrom::Start(offset) => offset as i64,
                    std::io::SeekFrom::Current(offset) => self.position as i64 + offset,
                    std::io::SeekFrom::End(offset) => end + offset,
                };
                self.position = next.max(0) as usize;
                Ok(self.position as u64)
            }
        }

        let marker = b"word/media/image1.bin";
        // Read the media entry's real data range from its local header, so the check does
        // not depend on how the writer ordered headers and descriptors.
        let header = (0..bytes.len().saturating_sub(30))
            .find(|start| {
                bytes[*start..].starts_with(b"PK\x03\x04")
                    && bytes[*start + 30..].starts_with(marker)
            })
            .expect("media local header");
        let compressed = u32::from_le_bytes([
            bytes[header + 18],
            bytes[header + 19],
            bytes[header + 20],
            bytes[header + 21],
        ]) as usize;
        let name_len = u16::from_le_bytes([bytes[header + 26], bytes[header + 27]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[header + 28], bytes[header + 29]]) as usize;
        let data_at = header + 30 + name_len + extra_len;
        assert_eq!(compressed, media.len(), "the media entry is stored");
        let forbidden = data_at..data_at + compressed;
        let mut progress = |_done: u64, _total: u64| {};
        let touched = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let watch = Watch {
            data: bytes.clone(),
            forbidden,
            touched: touched.clone(),
            position: 0,
        };
        let read = read_document_text_stream(
            watch,
            Some(bytes.len() as u64),
            "docx",
            &ReadOptions::default(),
            &mut progress,
        )
        .expect("docx text");
        assert_eq!(read, "Short note");
        assert!(
            !touched.load(std::sync::atomic::Ordering::SeqCst),
            "the media part's bytes were read"
        );
    }

    #[test]
    fn respects_a_small_text_cap_and_reports_progress() {
        let text = format!(
            "<w:document><w:body><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:body></w:document>",
            "word ".repeat(2000)
        );
        let bytes = package(&[("word/document.xml", text.as_bytes())]);
        let mut progress: Vec<(u64, u64)> = Vec::new();
        let mut report = |done: u64, total: u64| progress.push((done, total));
        let options = ReadOptions {
            max_document_bytes: MAX_DOCUMENT_BYTES,
            max_text_bytes: 1024,
        };
        let error = read_document_text_stream(
            Cursor::new(bytes.clone()),
            Some(bytes.len() as u64),
            "docx",
            &options,
            &mut report,
        )
        .expect_err("over the text cap");
        assert!(error.contains("256 MB"), "unexpected error: {error}");
        assert!(!progress.is_empty(), "progress was never reported");

        let mut sink = TextSink::new(MAX_TEXT_BYTES);
        assert!(sink.push_text(&"x".repeat(64)).is_ok());
    }
}
