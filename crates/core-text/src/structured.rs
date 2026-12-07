//! Structured text (docs/REDESIGN.md 9.4): validate, pretty-print and minify JSON, NDJSON
//! and XML, and convert between JSON, NDJSON, YAML and CSV.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DataFormat {
    Json,
    Ndjson,
    Yaml,
    Xml,
    Csv,
    Markdown,
    Html,
}

impl DataFormat {
    pub fn name(self) -> &'static str {
        match self {
            DataFormat::Json => "JSON",
            DataFormat::Ndjson => "NDJSON",
            DataFormat::Yaml => "YAML",
            DataFormat::Xml => "XML",
            DataFormat::Csv => "CSV",
            DataFormat::Markdown => "Markdown",
            DataFormat::Html => "HTML",
        }
    }
}

/// The format a file extension stands for, when it is one of the structured ones.
pub fn data_format_for(extension: &str) -> Option<DataFormat> {
    Some(match extension.to_ascii_lowercase().as_str() {
        "json" | "geojson" => DataFormat::Json,
        "ndjson" | "jsonl" => DataFormat::Ndjson,
        "yaml" | "yml" => DataFormat::Yaml,
        "xml" => DataFormat::Xml,
        "csv" => DataFormat::Csv,
        "md" | "markdown" => DataFormat::Markdown,
        "html" | "htm" => DataFormat::Html,
        _ => return None,
    })
}

/// The first problem in a file: what is wrong, and where (1-based).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Problem {
    pub message: String,
    pub line: usize,
    pub column: usize,
}

fn position(text: &str, offset: usize) -> (usize, usize) {
    let before = &text[..offset.min(text.len())];
    let line = before.matches('\n').count() + 1;
    let column = before.rsplit('\n').next().map(|rest| rest.chars().count()).unwrap_or(0) + 1;
    (line, column)
}

/// serde_json's message without its " at line 3 column 5" tail, with a capital letter.
fn tidy(message: &str) -> String {
    let message = message.split(" at line ").next().unwrap_or(message).trim();
    let mut out = message.to_string();
    if let Some(first) = out.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    out
}

fn json_problem(error: &serde_json::Error, line_offset: usize) -> Problem {
    Problem { message: tidy(&error.to_string()), line: error.line() + line_offset, column: error.column().max(1) }
}

/// The first problem in `text`, or None when it is valid `format`.
pub fn validate(text: &str, format: DataFormat) -> Option<Problem> {
    match format {
        DataFormat::Json => serde_json::from_str::<serde::de::IgnoredAny>(text).err().map(|error| json_problem(&error, 0)),
        DataFormat::Ndjson => text.split('\n').enumerate().find_map(|(index, line)| {
            if line.trim().is_empty() {
                return None;
            }
            serde_json::from_str::<serde::de::IgnoredAny>(line).err().map(|error| json_problem(&error, index))
        }),
        DataFormat::Yaml => {
            let mut documents = serde_yaml_ng::Deserializer::from_str(text);
            loop {
                let document = documents.next()?;
                if let Err(error) = serde_yaml_ng::Value::deserialize(document) {
                    let (line, column) = error.location().map(|at| (at.line(), at.column())).unwrap_or((1, 1));
                    return Some(Problem { message: tidy(&error.to_string()), line, column });
                }
            }
        }
        DataFormat::Xml => xml_events(text, |_| Ok(())).err(),
        _ => None,
    }
}

// ---------- JSON pretty-print and minify ----------

/// The tokens of valid JSON, strings and numbers exactly as written, so reformatting keeps
/// "1.50" and key order as they are.
fn json_tokens(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut tokens = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b' ' | b'\t' | b'\n' | b'\r' => at += 1,
            b'{' | b'}' | b'[' | b']' | b',' | b':' => {
                tokens.push(&text[at..at + 1]);
                at += 1;
            }
            b'"' => {
                let start = at;
                at += 1;
                while at < bytes.len() && bytes[at] != b'"' {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
                at = (at + 1).min(bytes.len());
                tokens.push(&text[start..at]);
            }
            _ => {
                let start = at;
                while at < bytes.len() && !matches!(bytes[at], b' ' | b'\t' | b'\n' | b'\r' | b'{' | b'}' | b'[' | b']' | b',' | b':' | b'"') {
                    at += 1;
                }
                tokens.push(&text[start..at]);
            }
        }
    }
    tokens
}

fn reformat_json(text: &str, indent: Option<&str>) -> String {
    let tokens = json_tokens(text);
    let mut out = String::with_capacity(text.len());
    let mut depth = 0usize;
    let newline = |out: &mut String, depth: usize| {
        if let Some(unit) = indent {
            out.push('\n');
            for _ in 0..depth {
                out.push_str(unit);
            }
        }
    };
    let mut index = 0;
    while index < tokens.len() {
        let token = tokens[index];
        match token {
            "{" | "[" => {
                let close = if token == "{" { "}" } else { "]" };
                if tokens.get(index + 1) == Some(&close) {
                    out.push_str(token);
                    out.push_str(close);
                    index += 2;
                    continue;
                }
                out.push_str(token);
                depth += 1;
                newline(&mut out, depth);
            }
            "}" | "]" => {
                depth = depth.saturating_sub(1);
                newline(&mut out, depth);
                out.push_str(token);
            }
            "," => {
                out.push(',');
                newline(&mut out, depth);
            }
            ":" => out.push_str(if indent.is_some() { ": " } else { ":" }),
            _ => out.push_str(token),
        }
        index += 1;
    }
    out
}

// ---------- XML ----------

fn xml_problem(text: &str, offset: u64, error: impl std::fmt::Display) -> Problem {
    let (line, column) = position(text, offset as usize);
    Problem { message: tidy(&error.to_string()), line, column }
}

/// Read every XML event, handing each to `each`. Stops at the first problem.
fn xml_events(text: &str, mut each: impl FnMut(quick_xml::events::Event<'_>) -> Result<(), String>) -> Result<(), Problem> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(text);
    reader.config_mut().check_end_names = true;
    let mut open = 0usize;
    let mut roots = 0usize;
    loop {
        let event = reader.read_event().map_err(|error| xml_problem(text, reader.error_position(), error))?;
        match &event {
            Event::Eof => {
                if open > 0 {
                    return Err(xml_problem(text, reader.buffer_position(), "The file ends before every element is closed"));
                }
                if roots == 0 {
                    return Err(Problem { message: "There is no element in this file".into(), line: 1, column: 1 });
                }
                return Ok(());
            }
            Event::Start(_) => {
                if open == 0 {
                    roots += 1;
                }
                open += 1;
            }
            Event::End(_) => open = open.saturating_sub(1),
            Event::Empty(_) if open == 0 => roots += 1,
            _ => {}
        }
        if roots > 1 && open <= 1 && matches!(event, Event::Start(_) | Event::Empty(_)) {
            return Err(xml_problem(text, reader.buffer_position(), "There is more than one root element"));
        }
        each(event).map_err(|message| xml_problem(text, reader.buffer_position(), message))?;
    }
}

fn reformat_xml(text: &str, indent: Option<&str>) -> Result<String, String> {
    use quick_xml::events::Event;
    let mut writer = match indent {
        Some(unit) => {
            let (ch, size) = if unit == "\t" { (b'\t', 1) } else { (b' ', unit.len()) };
            quick_xml::Writer::new_with_indent(Vec::new(), ch, size)
        }
        None => quick_xml::Writer::new(Vec::new()),
    };
    xml_events(text, |event| {
        if let Event::Text(ref value) = event
            && let value = std::ops::Deref::deref(value)
            && value.chars().all(char::is_whitespace)
        {
            return Ok(());
        }
        if matches!(event, Event::Eof) {
            return Ok(());
        }
        writer.write_event(event).map_err(|error| error.to_string())
    })
    .map_err(|problem| format!("Line {}, column {}: {}", problem.line, problem.column, problem.message))?;
    String::from_utf8(writer.into_inner()).map_err(|_| "The XML could not be written.".to_string())
}

/// Pretty-print (`indent` set: two or four spaces, or a tab) or minify (`indent` None).
pub fn reformat(text: &str, format: DataFormat, indent: Option<&str>) -> Result<String, String> {
    if let Some(problem) = validate(text, format) {
        return Err(format!("Line {}, column {}: {}. Nothing was changed.", problem.line, problem.column, problem.message));
    }
    match format {
        DataFormat::Json => Ok(reformat_json(text, indent)),
        DataFormat::Ndjson => Ok(text
            .split('\n')
            .filter(|line| !line.trim().is_empty())
            .map(|line| reformat_json(line, None))
            .collect::<Vec<_>>()
            .join("\n")),
        DataFormat::Xml => reformat_xml(text, indent),
        other => Err(format!("{} can't be reformatted here.", other.name())),
    }
}

// ---------- conversions ----------

fn parse_json(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|error| format!("Line {}, column {}: {}.", error.line(), error.column(), tidy(&error.to_string())))
}

fn parse_ndjson(text: &str) -> Result<Vec<Value>, String> {
    text.split('\n')
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty())
        .map(|(index, line)| {
            serde_json::from_str(line).map_err(|error| format!("Line {}: {}.", index + 1, tidy(&error.to_string())))
        })
        .collect()
}

fn scalar(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Bool(_) | Value::Number(_) => value.to_string(),
        other => other.to_string(),
    }
}

/// One record as columns: nested keys joined with dots ("address.city"), lists of plain
/// values joined with "; ", anything else written as JSON.
fn flatten(prefix: &str, value: &Value, out: &mut Vec<(String, String)>) {
    match value {
        Value::Object(map) if !map.is_empty() => {
            for (key, item) in map {
                let name = if prefix.is_empty() { key.clone() } else { format!("{prefix}.{key}") };
                flatten(&name, item, out);
            }
        }
        Value::Array(items) if items.iter().all(|item| !item.is_object() && !item.is_array()) => {
            out.push((prefix.to_string(), items.iter().map(scalar).collect::<Vec<_>>().join("; ")));
        }
        other => out.push((if prefix.is_empty() { "value".into() } else { prefix.to_string() }, scalar(other))),
    }
}

/// The records a JSON value holds: the items of a list, the list inside an object with one
/// (`{"data": [...]}`), or the value itself.
fn records(value: Value) -> Vec<Value> {
    match value {
        Value::Array(items) => items,
        Value::Object(map) => {
            let lists: Vec<&String> = map.iter().filter(|(_, item)| item.as_array().is_some_and(|list| list.iter().all(Value::is_object))).map(|(key, _)| key).collect();
            if lists.len() == 1 && map.len() == 1 {
                let key = lists[0].clone();
                match map.into_iter().find(|(name, _)| *name == key) {
                    Some((_, Value::Array(items))) => items,
                    _ => Vec::new(),
                }
            } else {
                vec![Value::Object(map)]
            }
        }
        other => vec![other],
    }
}

fn to_csv(items: Vec<Value>) -> Result<String, String> {
    let mut columns: Vec<String> = Vec::new();
    let mut rows: Vec<Map<String, Value>> = Vec::new();
    for item in &items {
        let mut cells = Vec::new();
        flatten("", item, &mut cells);
        let mut row = Map::new();
        for (name, cell) in cells {
            if !columns.contains(&name) {
                columns.push(name.clone());
            }
            row.insert(name, Value::String(cell));
        }
        rows.push(row);
    }
    let mut writer = csv::WriterBuilder::new().from_writer(Vec::new());
    writer.write_record(&columns).map_err(|_| "The CSV could not be written.".to_string())?;
    for row in rows {
        let record: Vec<String> = columns.iter().map(|name| row.get(name).map(scalar).unwrap_or_default()).collect();
        writer.write_record(&record).map_err(|_| "The CSV could not be written.".to_string())?;
    }
    let bytes = writer.into_inner().map_err(|_| "The CSV could not be written.".to_string())?;
    String::from_utf8(bytes).map_err(|_| "The CSV could not be written.".to_string())
}

fn pretty(value: &Value) -> Result<String, String> {
    serde_json::to_string_pretty(value).map(|text| text + "\n").map_err(|_| "The JSON could not be written.".to_string())
}

/// Convert `text` from one format to another. Markdown → HTML is a standalone page named
/// `title`; Markdown → PDF goes through `markdown_typst` and Typst instead.
pub fn convert(text: &str, from: DataFormat, to: DataFormat, title: &str) -> Result<String, String> {
    use DataFormat::*;
    match (from, to) {
        (Json, Csv) => to_csv(records(parse_json(text)?)),
        (Ndjson, Csv) => to_csv(parse_ndjson(text)?),
        (Ndjson, Json) => pretty(&Value::Array(parse_ndjson(text)?)),
        (Json, Yaml) => serde_yaml_ng::to_string(&parse_json(text)?).map_err(|error| tidy(&error.to_string())),
        (Yaml, Json) => {
            let value: Value = serde_yaml_ng::from_str(text).map_err(|error| {
                let at = error.location().map(|at| format!("Line {}, column {}: ", at.line(), at.column())).unwrap_or_default();
                format!("{at}{}.", tidy(&error.to_string()))
            })?;
            pretty(&value)
        }
        (Markdown, Html) => Ok(crate::markdown::html_page(text, title)),
        _ => Err(format!("{} can't be converted to {} here.", from.name(), to.name())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_with_positions() {
        assert_eq!(validate("{\"a\": 1}", DataFormat::Json), None);
        let problem = validate("{\n  \"a\": 1,\n}", DataFormat::Json).unwrap();
        assert_eq!((problem.line, problem.column), (3, 1));
        let problem = validate("{\"a\":1}\n{oops}\n", DataFormat::Ndjson).unwrap();
        assert_eq!(problem.line, 2);
        let problem = validate("a: 1\nb: [1, 2\n", DataFormat::Yaml).unwrap();
        assert!(problem.line >= 2, "{problem:?}");
        let problem = validate("<a>\n  <b></c>\n</a>", DataFormat::Xml).unwrap();
        assert_eq!(problem.line, 2, "{problem:?}");
        assert!(validate("<a/><b/>", DataFormat::Xml).is_some());
        assert_eq!(validate("<?xml version=\"1.0\"?>\n<a x=\"1\"><b/>text</a>", DataFormat::Xml), None);
    }

    #[test]
    fn reformats_json_exactly() {
        let text = r#"{"b": 1.50, "a": [], "c": {"d": "x, \"y\""}, "e": [1,2]}"#;
        assert_eq!(
            reformat(text, DataFormat::Json, Some("  ")).unwrap(),
            "{\n  \"b\": 1.50,\n  \"a\": [],\n  \"c\": {\n    \"d\": \"x, \\\"y\\\"\"\n  },\n  \"e\": [\n    1,\n    2\n  ]\n}"
        );
        assert_eq!(reformat(text, DataFormat::Json, None).unwrap(), r#"{"b":1.50,"a":[],"c":{"d":"x, \"y\""},"e":[1,2]}"#);
        assert!(reformat("{", DataFormat::Json, None).unwrap_err().starts_with("Line 1"));
        assert_eq!(reformat("{ \"a\" : 1 }\n\n[ 2 ]\n", DataFormat::Ndjson, None).unwrap(), "{\"a\":1}\n[2]");
    }

    #[test]
    fn reformats_xml() {
        let pretty = reformat("<a><b x=\"1\">t</b><c/></a>", DataFormat::Xml, Some("  ")).unwrap();
        assert_eq!(pretty, "<a>\n  <b x=\"1\">t</b>\n  <c/>\n</a>");
        assert_eq!(reformat(&pretty, DataFormat::Xml, None).unwrap(), "<a><b x=\"1\">t</b><c/></a>");
    }

    #[test]
    fn converts() {
        let json = r#"{"people": [{"name": "Ann", "address": {"city": "Oslo"}, "tags": ["a", "b"]}, {"name": "Bo", "age": 4}]}"#;
        assert_eq!(convert(json, DataFormat::Json, DataFormat::Csv, "").unwrap(), "name,address.city,tags,age\nAnn,Oslo,a; b,\nBo,,,4\n");
        assert_eq!(convert("{\"a\":1}\n{\"a\":2}\n", DataFormat::Ndjson, DataFormat::Json, "").unwrap(), "[\n  {\n    \"a\": 1\n  },\n  {\n    \"a\": 2\n  }\n]\n");
        assert_eq!(convert("{\"b\":1,\"a\":[true]}", DataFormat::Json, DataFormat::Yaml, "").unwrap(), "b: 1\na:\n- true\n");
        assert_eq!(convert("b: 1\na: x\n", DataFormat::Yaml, DataFormat::Json, "").unwrap(), "{\n  \"b\": 1,\n  \"a\": \"x\"\n}\n");
    }
}
