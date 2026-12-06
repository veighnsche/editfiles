//! Byte-oriented spreadsheet reading shared by the native app and the web build.
//!
//! Callers hand in file bytes and receive a small, editable preview. Nothing in
//! this crate knows about files, paths, Tauri or the browser.

use calamine::{Reader, open_workbook_auto_from_rs};
use serde::Serialize;
use std::io::Cursor;

#[cfg(target_arch = "wasm32")]
mod wasm;

pub const MAX_ROWS: usize = 200;
pub const MAX_COLUMNS: usize = 30;
pub const MAX_DELIMITED_READ_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_WORKBOOK_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SheetData {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct TableData {
    pub format: String,
    pub sheets: Vec<SheetData>,
}

fn decode_text_bytes(bytes: &[u8]) -> Result<String, String> {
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

fn read_delimited(bytes: &[u8], delimiter: u8) -> Result<(Vec<Vec<String>>, bool), String> {
    let hit_byte_cap = bytes.len() > MAX_DELIMITED_READ_BYTES;
    let mut slice = &bytes[..bytes.len().min(MAX_DELIMITED_READ_BYTES)];
    if hit_byte_cap {
        if let Some(last_nl) = slice.iter().rposition(|&byte| byte == b'\n') {
            slice = &slice[..=last_nl];
        }
    }
    let text = decode_text_bytes(slice)?;
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes());

    let mut rows = Vec::new();
    let mut more_rows = hit_byte_cap;
    for record in reader.records() {
        let record = record.map_err(|_| "The table could not be parsed.".to_string())?;
        if rows.len() >= MAX_ROWS {
            more_rows = true;
            break;
        }
        rows.push(record.iter().map(|cell| cell.to_string()).collect());
    }
    Ok((rows, more_rows))
}

pub fn read_table(bytes: &[u8], extension: &str) -> Result<TableData, String> {
    if bytes.is_empty() {
        return Err("This file is empty.".into());
    }
    let extension = extension
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase();

    if extension == "csv" || extension == "tsv" {
        let delimiter = if extension == "tsv" { b'\t' } else { b',' };
        let (rows, more_rows) = read_delimited(bytes, delimiter)?;
        let truncated = more_rows || rows.iter().any(|row| row.len() > MAX_COLUMNS);
        let rows = rows
            .into_iter()
            .map(|row| row.into_iter().take(MAX_COLUMNS).collect())
            .collect();
        return Ok(TableData {
            format: extension.to_uppercase(),
            sheets: vec![SheetData {
                name: "Data".into(),
                rows,
                truncated,
            }],
        });
    }

    if !["xlsx", "xls", "ods"].contains(&extension.as_str()) {
        return Err("This spreadsheet format is not supported yet.".into());
    }
    if bytes.len() > MAX_WORKBOOK_BYTES {
        return Err("This workbook is larger than the 64 MB preview limit.".into());
    }

    let mut workbook = open_workbook_auto_from_rs(Cursor::new(bytes))
        .map_err(|_| "The workbook could not be opened.".to_string())?;
    let names = workbook.sheet_names().to_vec();
    let mut sheets = Vec::new();

    for name in names {
        let range = workbook
            .worksheet_range(&name)
            .map_err(|_| format!("Sheet “{name}” could not be read."))?;
        let truncated = range.height() > MAX_ROWS || range.width() > MAX_COLUMNS;
        let mut rows = Vec::new();
        for row in range.rows().take(MAX_ROWS) {
            let values: Vec<String> = row
                .iter()
                .take(MAX_COLUMNS)
                .map(|cell| cell.to_string())
                .collect();
            rows.push(values);
        }
        sheets.push(SheetData {
            name,
            rows,
            truncated,
        });
    }

    if sheets.is_empty() {
        return Err("This workbook has no sheets.".into());
    }

    Ok(TableData {
        format: extension.to_uppercase(),
        sheets,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_csv_rows() {
        let bytes = include_bytes!("../../../fixtures/sample.csv");
        let table = read_table(bytes, "csv").expect("csv");
        let sheet = &table.sheets[0];
        assert_eq!(table.format, "CSV");
        assert!(sheet.rows.len() > 90);
        assert_eq!(sheet.rows[0][0], "Name");
        assert_eq!(sheet.rows[0].len(), 4);
    }

    #[test]
    fn reads_xlsx_sheets() {
        let bytes = include_bytes!("../../../fixtures/sample.xlsx");
        let table = read_table(bytes, "xlsx").expect("xlsx");
        assert_eq!(table.format, "XLSX");
        assert_eq!(table.sheets.len(), 2);
        assert_eq!(table.sheets[0].name, "People");
        assert_eq!(table.sheets[0].rows[0][0], "Name");
        assert_eq!(table.sheets[1].name, "Totals");
    }

    #[test]
    fn reads_xls_sheets() {
        let bytes = include_bytes!("../../../fixtures/sample.xls");
        let table = read_table(bytes, "xls").expect("xls");
        assert_eq!(table.format, "XLS");
        assert_eq!(table.sheets.len(), 1);
        assert_eq!(table.sheets[0].name, "People");
        assert_eq!(table.sheets[0].rows[0], vec!["Name", "Role", "Projects"]);
        assert_eq!(table.sheets[0].rows[1][0], "Avery Morgan");
    }

    #[test]
    fn rejects_unknown_formats_and_empty_files() {
        assert!(read_table(b"", "csv").is_err());
        assert!(read_table(b"hello", "json").is_err());
    }
}
