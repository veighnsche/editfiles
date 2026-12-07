//! Byte-oriented text decoding shared by the native app and the web build.

#[cfg(target_arch = "wasm32")]
mod wasm;

pub fn decode_text_bytes(bytes: &[u8]) -> Result<String, String> {
    if let Some((encoding, bom_len)) = encoding_rs::Encoding::for_bom(bytes) {
        let (decoded, _, _) = encoding.decode(&bytes[bom_len..]);
        return Ok(decoded.into_owned());
    }
    if bytes.iter().take(8192).any(|byte| *byte == 0) {
        return Err("This looks like a binary file, not text.".into());
    }
    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return Ok(utf8.to_string());
    }
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(bytes, true);
    let encoding = detector.guess(None, true);
    let (decoded, _, _) = encoding.decode(bytes);
    Ok(decoded.into_owned())
}

// ---------- transforms (docs/REDESIGN.md 9) ----------

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

/// One text transform, as the native commands and the WASM wrapper receive it. Line
/// transforms work on whole lines; the caller passes the selected lines or the whole text.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum TextOp {
    /// Sort lines A to Z (or Z to A), with numbers in number order.
    SortLines {
        #[serde(default)]
        descending: bool,
        #[serde(default)]
        ignore_case: bool,
    },
    /// Remove spaces and tabs at the end of every line.
    RemoveTrailingSpaces,
}

/// What a transform did, for the panel's button and the toast.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct Summary {
    pub changed: usize,
    pub message: String,
}

fn group_digits(value: usize) -> String {
    let digits = value.to_string();
    let mut out = String::new();
    for (index, ch) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{} {}", group_digits(count), if count == 1 { one } else { many })
}

/// Compare with runs of digits as numbers, so "line 9" sorts before "line 10".
pub fn natural_cmp(a: &str, b: &str, ignore_case: bool) -> Ordering {
    let (mut left, mut right) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (left.peek().copied(), right.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let mut first = String::new();
                while let Some(ch) = left.peek().copied().filter(char::is_ascii_digit) {
                    first.push(ch);
                    left.next();
                }
                let mut second = String::new();
                while let Some(ch) = right.peek().copied().filter(char::is_ascii_digit) {
                    second.push(ch);
                    right.next();
                }
                let (first_trim, second_trim) = (first.trim_start_matches('0'), second.trim_start_matches('0'));
                let order = first_trim
                    .len()
                    .cmp(&second_trim.len())
                    .then_with(|| first_trim.cmp(second_trim))
                    .then_with(|| first.len().cmp(&second.len()));
                if order != Ordering::Equal {
                    return order;
                }
            }
            (Some(x), Some(y)) => {
                let order = if ignore_case {
                    x.to_lowercase().cmp(y.to_lowercase())
                } else {
                    x.cmp(&y)
                };
                if order != Ordering::Equal {
                    return order;
                }
                left.next();
                right.next();
            }
        }
    }
}

/// Apply `op` to `text`. Line endings are LF (the editor normalizes them); a final
/// newline is kept where it was.
pub fn transform_text(text: &str, op: &TextOp) -> Result<(String, Summary), String> {
    let trailing_newline = text.ends_with('\n');
    let body = if trailing_newline { &text[..text.len() - 1] } else { text };
    let lines: Vec<&str> = body.split('\n').collect();
    let (out, summary) = match op {
        TextOp::SortLines { descending, ignore_case } => {
            let mut sorted = lines.clone();
            sorted.sort_by(|a, b| {
                let order = natural_cmp(a, b, *ignore_case);
                if *descending { order.reverse() } else { order }
            });
            let changed = sorted.iter().zip(&lines).filter(|(a, b)| a != b).count();
            let message = if changed == 0 {
                "The lines are already in order".to_string()
            } else {
                format!("Sorted {}", plural(lines.len(), "line", "lines"))
            };
            (sorted.join("\n"), Summary { changed, message })
        }
        TextOp::RemoveTrailingSpaces => {
            let mut changed = 0;
            let trimmed: Vec<&str> = lines
                .iter()
                .map(|line| {
                    let next = line.trim_end_matches([' ', '\t']);
                    if next.len() != line.len() {
                        changed += 1;
                    }
                    next
                })
                .collect();
            let message = if changed == 0 {
                "No trailing spaces".to_string()
            } else {
                format!("Removed trailing spaces from {}", plural(changed, "line", "lines"))
            };
            (trimmed.join("\n"), Summary { changed, message })
        }
    };
    Ok((if trailing_newline { out + "\n" } else { out }, summary))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf8() {
        assert_eq!(decode_text_bytes("Hello".as_bytes()).expect("utf8"), "Hello");
    }

    #[test]
    fn decodes_utf16_with_bom() {
        let bytes = [0xFF, 0xFE, b'H', 0x00, b'i', 0x00];
        assert_eq!(decode_text_bytes(&bytes).expect("utf16"), "Hi");
    }

    #[test]
    fn decodes_windows_1252() {
        let bytes = b"caf\xe9";
        assert_eq!(decode_text_bytes(bytes).expect("cp1252"), "café");
    }

    #[test]
    fn sorts_lines_in_number_order() {
        let (sorted, summary) = transform_text("line 10\nline 9\nLine 2\n", &TextOp::SortLines { descending: false, ignore_case: true }).expect("sort");
        assert_eq!(sorted, "Line 2\nline 9\nline 10\n");
        assert_eq!(summary.message, "Sorted 3 lines");
        let (sorted, _) = transform_text("a\nc\nb", &TextOp::SortLines { descending: true, ignore_case: false }).expect("sort");
        assert_eq!(sorted, "c\nb\na");
    }

    #[test]
    fn removes_trailing_spaces() {
        let (text, summary) = transform_text("a  \nb\t\nc", &TextOp::RemoveTrailingSpaces).expect("trim");
        assert_eq!(text, "a\nb\nc");
        assert_eq!(summary.changed, 2);
        let op: TextOp = serde_json::from_str(r#"{"kind":"sort-lines","descending":true,"ignore_case":true}"#).expect("op");
        assert_eq!(op, TextOp::SortLines { descending: true, ignore_case: true });
    }

    #[test]
    fn rejects_binary() {
        assert!(decode_text_bytes(&[0, 1, 2, 3]).is_err());
    }
}
