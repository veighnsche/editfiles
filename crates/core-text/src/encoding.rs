//! How a text file is stored: its encoding, byte-order mark and line endings, so a
//! changed text is written back the way the file was (Save, Batch).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextEncoding {
    Utf8 { bom: bool },
    Utf16 { little_endian: bool },
    Legacy(&'static encoding_rs::Encoding),
}

pub fn detect_encoding(bytes: &[u8]) -> TextEncoding {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return TextEncoding::Utf8 { bom: true };
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return TextEncoding::Utf16 { little_endian: true };
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return TextEncoding::Utf16 { little_endian: false };
    }
    if std::str::from_utf8(bytes).is_ok() {
        return TextEncoding::Utf8 { bom: false };
    }
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(bytes, true);
    let guess = detector.guess(None, true);
    if guess == encoding_rs::UTF_8 {
        TextEncoding::Utf8 { bom: false }
    } else {
        TextEncoding::Legacy(guess)
    }
}

pub fn uses_crlf(bytes: &[u8]) -> bool {
    let crlf = bytes.windows(2).filter(|pair| pair == b"\r\n").count();
    let lf = bytes.iter().filter(|byte| **byte == b'\n').count();
    crlf > 0 && crlf * 2 >= lf
}

/// Encode `text` the way `original` was encoded (same encoding, byte-order mark and line
/// endings). `utf8` writes UTF-8 instead (keeping a UTF-8 BOM), and `line_ending` ("LF" or
/// "CRLF") replaces the file's own. Returns the bytes and whether the encoding had to
/// change to UTF-8 because a character could not be represented.
pub fn encode_with(original: &[u8], text: &str, utf8: bool, line_ending: Option<&str>) -> (Vec<u8>, bool) {
    let normalized = text.replace("\r\n", "\n");
    let crlf = match line_ending {
        Some(ending) => ending.eq_ignore_ascii_case("CRLF"),
        None => uses_crlf(original),
    };
    let text = if crlf { normalized.replace('\n', "\r\n") } else { normalized };
    let encoding = match detect_encoding(original) {
        TextEncoding::Utf8 { bom } => TextEncoding::Utf8 { bom },
        _ if utf8 => TextEncoding::Utf8 { bom: false },
        other => other,
    };
    match encoding {
        TextEncoding::Utf8 { bom } => {
            let mut out = if bom { vec![0xEF, 0xBB, 0xBF] } else { Vec::new() };
            out.extend_from_slice(text.as_bytes());
            (out, false)
        }
        TextEncoding::Utf16 { little_endian } => {
            let mut out = if little_endian { vec![0xFF, 0xFE] } else { vec![0xFE, 0xFF] };
            for unit in text.encode_utf16() {
                out.extend_from_slice(&if little_endian { unit.to_le_bytes() } else { unit.to_be_bytes() });
            }
            (out, false)
        }
        TextEncoding::Legacy(encoding) => {
            let (bytes, _, unmappable) = encoding.encode(&text);
            if unmappable {
                (text.into_bytes(), true)
            } else {
                (bytes.into_owned(), false)
            }
        }
    }
}

