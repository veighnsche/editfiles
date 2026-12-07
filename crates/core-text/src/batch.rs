//! Batch for text files (docs/REDESIGN.md 9.5): one change applied to a whole file, written
//! back in the file's own encoding and line endings unless the change is to those.

use crate::encoding::{TextEncoding, detect_encoding, encode_with};
use crate::{DataFormat, TextOp, data_format_for, decode_text_bytes, reformat, transform_text};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TextBatchOp {
    /// Write UTF-8 whatever the file used.
    Utf8,
    Lf,
    Crlf,
    /// Spaces and tabs at the end of each line.
    Trim,
    /// Lines that are empty or only spaces.
    RemoveEmpty,
    /// JSON indented with two spaces.
    PrettyJson,
}

/// One output: its bytes and extension, and what changed. `changed` is 0 when the file
/// already was the way the batch makes it; nothing is written then.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BatchOutput {
    #[serde(skip)]
    pub bytes: Vec<u8>,
    pub extension: String,
    pub changed: usize,
    pub message: String,
}

fn unchanged(extension: &str, message: &str) -> BatchOutput {
    BatchOutput { bytes: Vec::new(), extension: extension.to_string(), changed: 0, message: message.to_string() }
}

fn encoding_name(bytes: &[u8]) -> String {
    match detect_encoding(bytes) {
        TextEncoding::Utf8 { .. } => "UTF-8".into(),
        TextEncoding::Utf16 { little_endian: true } => "UTF-16 LE".into(),
        TextEncoding::Utf16 { little_endian: false } => "UTF-16 BE".into(),
        TextEncoding::Legacy(encoding) => {
            // "windows-1252" reads as "Windows-1252".
            let name = encoding.name();
            name[..1].to_uppercase() + &name[1..]
        }
    }
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

pub fn batch_text(bytes: &[u8], extension: &str, op: TextBatchOp) -> Result<BatchOutput, String> {
    let extension = extension.to_ascii_lowercase();
    let text = decode_text_bytes(bytes)?;
    // Edits work on LF text; encode_with puts the file's own line endings back.
    let lf = text.replace("\r\n", "\n");
    let edited = |op: &TextOp| -> Result<BatchOutput, String> {
        let (next, summary) = transform_text(&lf, op)?;
        if summary.changed == 0 || next == lf {
            return Ok(unchanged(&extension, &summary.message));
        }
        Ok(BatchOutput { bytes: encode_with(bytes, &next, false, None).0, extension: extension.clone(), changed: summary.changed, message: summary.message })
    };
    match op {
        TextBatchOp::Utf8 => {
            if matches!(detect_encoding(bytes), TextEncoding::Utf8 { .. }) {
                return Ok(unchanged(&extension, "Already UTF-8"));
            }
            let from = encoding_name(bytes);
            Ok(BatchOutput { bytes: encode_with(bytes, &text, true, None).0, extension, changed: 1, message: format!("{from} to UTF-8") })
        }
        TextBatchOp::Lf | TextBatchOp::Crlf => {
            let crlf = op == TextBatchOp::Crlf;
            let total = lf.matches('\n').count();
            let already = text.matches("\r\n").count();
            let changed = if crlf { total - already } else { already };
            let name = if crlf { "CRLF" } else { "LF" };
            if changed == 0 {
                return Ok(unchanged(&extension, &format!("Already uses {name} line endings")));
            }
            Ok(BatchOutput {
                bytes: encode_with(bytes, &lf, false, Some(name)).0,
                extension,
                changed,
                message: format!("{} to {name}", plural(changed, "line ending", "line endings")),
            })
        }
        TextBatchOp::Trim => edited(&TextOp::RemoveTrailingSpaces),
        TextBatchOp::RemoveEmpty => edited(&TextOp::RemoveEmptyLines),
        TextBatchOp::PrettyJson => {
            if data_format_for(&extension) != Some(DataFormat::Json) {
                return Err("Pretty-print takes JSON files.".into());
            }
            let next = reformat(&lf, DataFormat::Json, Some("  "))?;
            if next.trim_end() == lf.trim_end() {
                return Ok(unchanged(&extension, "Already pretty-printed"));
            }
            Ok(BatchOutput { bytes: encode_with(bytes, &next, false, None).0, extension, changed: 1, message: "Pretty-printed".into() })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_encodings_and_line_endings_and_skips_what_is_done() {
        let latin = encoding_rs::WINDOWS_1252.encode("café\r\nthé\r\n").0.into_owned();
        let out = batch_text(&latin, "txt", TextBatchOp::Utf8).unwrap();
        assert_eq!(out.bytes, "café\r\nthé\r\n".as_bytes());
        assert_eq!(out.message, "Windows-1252 to UTF-8");
        assert_eq!(batch_text(&out.bytes, "txt", TextBatchOp::Utf8).unwrap().changed, 0);

        let lf = batch_text(&out.bytes, "txt", TextBatchOp::Lf).unwrap();
        assert_eq!(lf.bytes, "café\nthé\n".as_bytes());
        assert_eq!(lf.message, "2 line endings to LF");
        assert_eq!(batch_text(&lf.bytes, "txt", TextBatchOp::Lf).unwrap().changed, 0);
        assert_eq!(batch_text(&latin, "txt", TextBatchOp::Crlf).unwrap().changed, 0);
    }

    #[test]
    fn trims_and_pretty_prints_keeping_the_file_format() {
        let out = batch_text(b"a  \r\n\r\nb\t\r\n", "txt", TextBatchOp::Trim).unwrap();
        assert_eq!(out.bytes, b"a\r\n\r\nb\r\n");
        let out = batch_text(b"a\n\n  \nb\n", "md", TextBatchOp::RemoveEmpty).unwrap();
        assert_eq!(out.bytes, b"a\nb\n");
        let out = batch_text(br#"{"a":1.50,"b":[1]}"#, "json", TextBatchOp::PrettyJson).unwrap();
        assert_eq!(String::from_utf8(out.bytes).unwrap(), "{\n  \"a\": 1.50,\n  \"b\": [\n    1\n  ]\n}");
        assert!(batch_text(b"x", "txt", TextBatchOp::PrettyJson).is_err());
        assert!(batch_text(b"{", "json", TextBatchOp::PrettyJson).unwrap_err().starts_with("Line 1"));
    }
}
