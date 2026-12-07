//! Byte-oriented text decoding shared by the native app and the web build.

#[cfg(target_arch = "wasm32")]
mod wasm;
pub mod batch;
pub mod encoding;
pub mod index;
pub mod markdown;
pub mod structured;

pub use structured::{DataFormat, Problem, convert as convert_structured, data_format_for, reformat, validate};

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
    /// Keep the first of each run of equal lines, anywhere in the text.
    RemoveDuplicateLines {
        #[serde(default)]
        ignore_case: bool,
    },
    /// Remove lines that are empty or hold only spaces and tabs.
    RemoveEmptyLines,
    ReverseLines,
    /// Shuffle with a seed from the caller, so the result can be repeated.
    ShuffleLines { seed: u64 },
    /// Put a number before each line.
    NumberLines {
        #[serde(default)]
        style: NumberStyle,
        #[serde(default = "one")]
        start: usize,
    },
    /// UPPER, lower, Title Case or a slug (`my-file-name`), line by line.
    ChangeCase { case: TextCase },
    /// Tabs become spaces up to the next tab stop.
    TabsToSpaces { width: usize },
    /// Spaces at the start of a line become tabs, `width` spaces each.
    SpacesToTabs { width: usize },
    /// Zero-width characters, non-breaking spaces, soft hyphens and the byte order mark.
    RemoveInvisible {
        #[serde(default = "yes")]
        zero_width: bool,
        #[serde(default = "yes")]
        non_breaking: bool,
        #[serde(default = "yes")]
        soft_hyphens: bool,
    },
    Base64Encode,
    Base64Decode,
    UrlEncode,
    UrlDecode,
    /// Indent JSON or XML with `indent` (two or four spaces, or a tab). The whole file.
    PrettyPrint { format: DataFormat, indent: String },
    /// JSON or XML on as few characters as it takes; NDJSON one compact record a line.
    Minify { format: DataFormat },
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum NumberStyle {
    /// "1. "
    #[default]
    Dot,
    /// "1) "
    Paren,
    /// "1: "
    Colon,
    /// "1" and a tab
    Tab,
    /// "001 ", padded to the widest number
    Padded,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TextCase {
    Upper,
    Lower,
    Title,
    Slug,
}

fn one() -> usize {
    1
}

fn yes() -> bool {
    true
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

/// "Hello World" for "hello WORLD": a capital at the start of each word, the rest lower case.
fn title_case(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut start = true;
    for ch in line.chars() {
        if ch.is_alphanumeric() {
            if start {
                out.extend(ch.to_uppercase());
            } else {
                out.extend(ch.to_lowercase());
            }
            start = false;
        } else {
            out.push(ch);
            start = !(ch == '\'' || ch == '’');
        }
    }
    out
}

/// "Café Ünïcode!" → "cafe-unicode".
fn slug(line: &str) -> String {
    let ascii = deunicode::deunicode(line).to_lowercase();
    let mut out = String::new();
    for ch in ascii.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_string()
}

fn expand_tabs(line: &str, width: usize) -> String {
    let mut out = String::with_capacity(line.len());
    let mut column = 0;
    for ch in line.chars() {
        if ch == '\t' {
            let spaces = width - column % width;
            out.extend(std::iter::repeat_n(' ', spaces));
            column += spaces;
        } else {
            out.push(ch);
            column += 1;
        }
    }
    out
}

fn indent_with_tabs(line: &str, width: usize) -> String {
    let rest = line.trim_start_matches([' ', '\t']);
    let indent = &line[..line.len() - rest.len()];
    let mut column = 0;
    for ch in indent.chars() {
        column = if ch == '\t' { (column / width + 1) * width } else { column + 1 };
    }
    format!("{}{}{rest}", "\t".repeat(column / width), " ".repeat(column % width))
}

/// A small, fixed random number generator (SplitMix64), so a seed always gives the same order.
fn shuffle<T>(items: &mut [T], seed: u64) {
    let mut state = seed;
    let mut next = || {
        state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    };
    for index in (1..items.len()).rev() {
        let other = (next() % (index as u64 + 1)) as usize;
        items.swap(index, other);
    }
}

fn lines_summary(changed: usize, done: String, nothing: &str) -> Summary {
    Summary { changed, message: if changed == 0 { nothing.to_string() } else { done } }
}

/// Characters you cannot see that cause trouble: what Remove Invisible Characters looks for.
const ZERO_WIDTH: [char; 5] = ['\u{200B}', '\u{200C}', '\u{200D}', '\u{2060}', '\u{FEFF}'];
const NON_BREAKING: [char; 2] = ['\u{00A0}', '\u{202F}'];
const SOFT_HYPHEN: char = '\u{00AD}';

fn remove_invisible(text: &str, zero_width: bool, non_breaking: bool, soft_hyphens: bool) -> (String, Summary) {
    let (mut zeros, mut spaces, mut hyphens) = (0, 0, 0);
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if zero_width && ZERO_WIDTH.contains(&ch) {
            zeros += 1;
        } else if non_breaking && NON_BREAKING.contains(&ch) {
            spaces += 1;
            out.push(' ');
        } else if soft_hyphens && ch == SOFT_HYPHEN {
            hyphens += 1;
        } else {
            out.push(ch);
        }
    }
    let mut parts = Vec::new();
    if zeros > 0 {
        parts.push(format!("removed {}", plural(zeros, "zero-width character", "zero-width characters")));
    }
    if hyphens > 0 {
        parts.push(format!("removed {}", plural(hyphens, "soft hyphen", "soft hyphens")));
    }
    if spaces > 0 {
        parts.push(format!("replaced {} with {}", plural(spaces, "non-breaking space", "non-breaking spaces"), if spaces == 1 { "a space" } else { "spaces" }));
    }
    let changed = zeros + spaces + hyphens;
    let message = if parts.is_empty() {
        "No invisible characters".to_string()
    } else {
        let mut message = parts.join(", ");
        message[..1].make_ascii_uppercase();
        message
    };
    (out, Summary { changed, message })
}

/// Apply `op` to `text`. Line endings are LF (the editor normalizes them); a final
/// newline is kept where it was. Line ops work on whole lines; the case, character and
/// encoding ops work on the text as given (a selection, or the whole file).
pub fn transform_text(text: &str, op: &TextOp) -> Result<(String, Summary), String> {
    use base64::Engine;
    let whole = |out: String, summary: Summary| Ok((out, summary));
    match op {
        TextOp::Base64Encode => {
            let out = base64::engine::general_purpose::STANDARD.encode(text.as_bytes());
            return whole(out, Summary { changed: 1, message: format!("Encoded {} as Base64", plural(text.chars().count(), "character", "characters")) });
        }
        TextOp::Base64Decode => {
            let compact: String = text.chars().filter(|ch| !ch.is_whitespace()).collect();
            let engine = base64::engine::GeneralPurpose::new(
                &base64::alphabet::STANDARD,
                base64::engine::GeneralPurposeConfig::new().with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent),
            );
            let url = base64::engine::GeneralPurpose::new(
                &base64::alphabet::URL_SAFE,
                base64::engine::GeneralPurposeConfig::new().with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent),
            );
            let bytes = engine.decode(&compact).or_else(|_| url.decode(&compact)).map_err(|_| "This isn't Base64.".to_string())?;
            let out = String::from_utf8(bytes).map_err(|_| "This Base64 holds binary data, not text.".to_string())?;
            return whole(out, Summary { changed: 1, message: "Decoded Base64".into() });
        }
        TextOp::UrlEncode => {
            let out = percent_encoding::utf8_percent_encode(text, percent_encoding::NON_ALPHANUMERIC)
                .to_string()
                .replace("%2D", "-")
                .replace("%2E", ".")
                .replace("%5F", "_")
                .replace("%7E", "~");
            let changed = usize::from(out != text);
            return whole(out, lines_summary(changed, "URL-encoded the text".into(), "Nothing to encode"));
        }
        TextOp::UrlDecode => {
            let plus = text.replace('+', " ");
            let out = percent_encoding::percent_decode_str(&plus).decode_utf8().map_err(|_| "This doesn't decode to text.".to_string())?.into_owned();
            let changed = usize::from(out != text);
            return whole(out, lines_summary(changed, "URL-decoded the text".into(), "Nothing to decode"));
        }
        TextOp::PrettyPrint { format, indent } => {
            let unit = match indent.as_str() {
                "\t" | "tab" => "\t",
                "4" | "    " => "    ",
                _ => "  ",
            };
            let trailing = if text.ends_with('\n') { "\n" } else { "" };
            let out = structured::reformat(text, *format, Some(unit))? + trailing;
            let changed = usize::from(out != text);
            return whole(out, lines_summary(changed, format!("Pretty-printed the {}", format.name()), &format!("The {} is already laid out like that", format.name())));
        }
        TextOp::Minify { format } => {
            let trailing = if text.ends_with('\n') { "\n" } else { "" };
            let out = structured::reformat(text, *format, None)? + trailing;
            let saved = text.len().saturating_sub(out.len());
            let changed = usize::from(out != text);
            return whole(out, lines_summary(changed, format!("Minified the {}, {} shorter", format.name(), plural(saved, "character", "characters")), &format!("The {} is already minified", format.name())));
        }
        TextOp::RemoveInvisible { zero_width, non_breaking, soft_hyphens } => {
            let (out, summary) = remove_invisible(text, *zero_width, *non_breaking, *soft_hyphens);
            return whole(out, summary);
        }
        _ => {}
    }

    let trailing_newline = text.ends_with('\n');
    let body = if trailing_newline { &text[..text.len() - 1] } else { text };
    let lines: Vec<&str> = body.split('\n').collect();
    let count = lines.len();
    let mapped = |f: &dyn Fn(&str) -> String| -> (Vec<String>, usize) {
        let out: Vec<String> = lines.iter().map(|line| f(line)).collect();
        let changed = out.iter().zip(&lines).filter(|(a, b)| a.as_str() != **b).count();
        (out, changed)
    };
    let (out, summary): (Vec<String>, Summary) = match op {
        TextOp::SortLines { descending, ignore_case } => {
            let mut sorted = lines.clone();
            sorted.sort_by(|a, b| {
                let order = natural_cmp(a, b, *ignore_case);
                if *descending { order.reverse() } else { order }
            });
            let changed = sorted.iter().zip(&lines).filter(|(a, b)| a != b).count();
            let summary = lines_summary(changed, format!("Sorted {}", plural(count, "line", "lines")), "The lines are already in order");
            (sorted.into_iter().map(str::to_string).collect(), summary)
        }
        TextOp::RemoveTrailingSpaces => {
            let (out, changed) = mapped(&|line| line.trim_end_matches([' ', '\t']).to_string());
            let summary = lines_summary(changed, format!("Removed trailing spaces from {}", plural(changed, "line", "lines")), "No trailing spaces");
            (out, summary)
        }
        TextOp::RemoveDuplicateLines { ignore_case } => {
            let mut seen = std::collections::HashSet::new();
            let out: Vec<String> = lines
                .iter()
                .filter(|line| seen.insert(if *ignore_case { line.to_lowercase() } else { line.to_string() }))
                .map(|line| line.to_string())
                .collect();
            let changed = count - out.len();
            let summary = lines_summary(changed, format!("Removed {}", plural(changed, "duplicate line", "duplicate lines")), "No duplicate lines");
            (out, summary)
        }
        TextOp::RemoveEmptyLines => {
            let out: Vec<String> = lines.iter().filter(|line| !line.trim().is_empty()).map(|line| line.to_string()).collect();
            let changed = count - out.len();
            let summary = lines_summary(changed, format!("Removed {}", plural(changed, "empty line", "empty lines")), "No empty lines");
            (out, summary)
        }
        TextOp::ReverseLines => {
            let out: Vec<String> = lines.iter().rev().map(|line| line.to_string()).collect();
            let changed = out.iter().zip(&lines).filter(|(a, b)| a.as_str() != **b).count();
            let summary = lines_summary(changed, format!("Reversed {}", plural(count, "line", "lines")), "Reversing changes nothing here");
            (out, summary)
        }
        TextOp::ShuffleLines { seed } => {
            let mut out: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
            shuffle(&mut out, *seed);
            let changed = out.iter().zip(&lines).filter(|(a, b)| a.as_str() != **b).count();
            let summary = lines_summary(changed, format!("Shuffled {}", plural(count, "line", "lines")), "Shuffling changes nothing here");
            (out, summary)
        }
        TextOp::NumberLines { style, start } => {
            let last = start + count.saturating_sub(1);
            let pad = last.to_string().len();
            let out = lines
                .iter()
                .enumerate()
                .map(|(index, line)| {
                    let n = start + index;
                    match style {
                        NumberStyle::Dot => format!("{n}. {line}"),
                        NumberStyle::Paren => format!("{n}) {line}"),
                        NumberStyle::Colon => format!("{n}: {line}"),
                        NumberStyle::Tab => format!("{n}\t{line}"),
                        NumberStyle::Padded => format!("{n:0pad$} {line}"),
                    }
                })
                .collect();
            (out, Summary { changed: count, message: format!("Numbered {}", plural(count, "line", "lines")) })
        }
        TextOp::ChangeCase { case } => {
            let (out, changed) = mapped(&|line| match case {
                TextCase::Upper => line.to_uppercase(),
                TextCase::Lower => line.to_lowercase(),
                TextCase::Title => title_case(line),
                TextCase::Slug => slug(line),
            });
            let summary = lines_summary(changed, format!("Changed {}", plural(changed, "line", "lines")), "The case is already like that");
            (out, summary)
        }
        TextOp::TabsToSpaces { width } => {
            let width = (*width).clamp(1, 16);
            let (out, changed) = mapped(&|line| expand_tabs(line, width));
            let summary = lines_summary(changed, format!("Replaced tabs on {}", plural(changed, "line", "lines")), "No tabs");
            (out, summary)
        }
        TextOp::SpacesToTabs { width } => {
            let width = (*width).clamp(1, 16);
            let (out, changed) = mapped(&|line| indent_with_tabs(line, width));
            let summary = lines_summary(changed, format!("Indented {} with tabs", plural(changed, "line", "lines")), "No indents of spaces to change");
            (out, summary)
        }
        _ => unreachable!("handled above"),
    };
    let joined = out.join("\n");
    Ok((if trailing_newline { joined + "\n" } else { joined }, summary))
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

    fn run(text: &str, json: &str) -> (String, Summary) {
        let op: TextOp = serde_json::from_str(json).expect("op");
        transform_text(text, &op).expect("transform")
    }

    #[test]
    fn line_ops() {
        assert_eq!(run("a\nB\nb\na\n", r#"{"kind":"remove-duplicate-lines","ignore_case":true}"#).0, "a\nB\n");
        assert_eq!(run("a\n \n\nb", r#"{"kind":"remove-empty-lines"}"#), ("a\nb".into(), Summary { changed: 2, message: "Removed 2 empty lines".into() }));
        assert_eq!(run("1\n2\n3\n", r#"{"kind":"reverse-lines"}"#).0, "3\n2\n1\n");
        let first = run("1\n2\n3\n4\n5", r#"{"kind":"shuffle-lines","seed":7}"#).0;
        assert_eq!(first, run("1\n2\n3\n4\n5", r#"{"kind":"shuffle-lines","seed":7}"#).0);
        let mut sorted: Vec<&str> = first.split('\n').collect();
        sorted.sort();
        assert_eq!(sorted, ["1", "2", "3", "4", "5"]);
        assert_eq!(run("a\nb", r#"{"kind":"number-lines"}"#).0, "1. a\n2. b");
        let ten = ["x"; 10].join("\n");
        assert!(run(&ten, r#"{"kind":"number-lines","style":"padded","start":1}"#).0.starts_with("01 x\n"));
    }

    #[test]
    fn case_and_characters() {
        assert_eq!(run("hello WORLD it's\n", r#"{"kind":"change-case","case":"title"}"#).0, "Hello World It's\n");
        assert_eq!(run("Café Ünïcode!\nMy File (2)", r#"{"kind":"change-case","case":"slug"}"#).0, "cafe-unicode\nmy-file-2");
        assert_eq!(run("a\tb\n\tc", r#"{"kind":"tabs-to-spaces","width":4}"#).0, "a   b\n    c");
        assert_eq!(run("      x\n  y", r#"{"kind":"spaces-to-tabs","width":4}"#).0, "\t  x\n  y");
        let (out, summary) = run("\u{FEFF}a\u{00A0}b\u{200B}c\u{00AD}", r#"{"kind":"remove-invisible"}"#);
        assert_eq!(out, "a bc");
        assert_eq!(summary.message, "Removed 2 zero-width characters, removed 1 soft hyphen, replaced 1 non-breaking space with a space");
    }

    #[test]
    fn base64_and_url() {
        assert_eq!(run("héllo", r#"{"kind":"base64-encode"}"#).0, "aMOpbGxv");
        assert_eq!(run("aMOp\nbGxv", r#"{"kind":"base64-decode"}"#).0, "héllo");
        assert!(transform_text("%%%", &TextOp::Base64Decode).is_err());
        let (pretty, summary) = run("{\"a\":[1]}\n", r#"{"kind":"pretty-print","format":"json","indent":"4"}"#);
        assert_eq!(pretty, "{\n    \"a\": [\n        1\n    ]\n}\n");
        assert_eq!(summary.message, "Pretty-printed the JSON");
        assert_eq!(run(&pretty, r#"{"kind":"minify","format":"json"}"#).1.message, "Minified the JSON, 21 characters shorter");
        assert_eq!(run("a b&c/é", r#"{"kind":"url-encode"}"#).0, "a%20b%26c%2F%C3%A9");
        assert_eq!(run("a+b%26c%2F%C3%A9", r#"{"kind":"url-decode"}"#).0, "a b&c/é");
    }
}
