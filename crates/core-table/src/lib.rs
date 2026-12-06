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

/// Largest delimited file a full export will read into memory.
pub const MAX_EXPORT_DELIMITED_BYTES: usize = 512 * 1024 * 1024;

fn full_delimited_rows(bytes: &[u8], delimiter: u8) -> Result<Vec<Vec<String>>, String> {
    if bytes.len() > MAX_EXPORT_DELIMITED_BYTES {
        return Err("This table is larger than the 512 MB export limit.".into());
    }
    let text = decode_text_bytes(bytes)?;
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(false)
        .flexible(true)
        .from_reader(text.as_bytes());
    reader
        .records()
        .map(|record| {
            record
                .map(|record| record.iter().map(|cell| cell.to_string()).collect())
                .map_err(|_| "The table could not be parsed.".to_string())
        })
        .collect()
}

fn full_sheet_rows(bytes: &[u8], extension: &str, sheet: usize) -> Result<Vec<Vec<String>>, String> {
    if extension == "csv" || extension == "tsv" {
        return full_delimited_rows(bytes, if extension == "tsv" { b'\t' } else { b',' });
    }
    if bytes.len() > MAX_WORKBOOK_BYTES {
        return Err("This workbook is larger than the 64 MB preview limit.".into());
    }
    let mut workbook = open_workbook_auto_from_rs(Cursor::new(bytes))
        .map_err(|_| "The workbook could not be opened.".to_string())?;
    let name = workbook
        .sheet_names()
        .get(sheet)
        .cloned()
        .ok_or_else(|| "That sheet is no longer in the workbook.".to_string())?;
    let range = workbook
        .worksheet_range(&name)
        .map_err(|_| format!("Sheet “{name}” could not be read."))?;
    Ok(range
        .rows()
        .map(|row| row.iter().map(|cell| cell.to_string()).collect())
        .collect())
}

/// Build the rows to export for one sheet.
///
/// The editor only loads the first `MAX_ROWS` rows and `MAX_COLUMNS` columns. When the sheet
/// was truncated, the edited preview replaces the loaded part and every row and column that
/// was never loaded is taken from the source unchanged, so nothing is silently dropped.
pub fn rows_for_export(
    bytes: &[u8],
    extension: &str,
    sheet: usize,
    edited: &[Vec<String>],
) -> Result<Vec<Vec<String>>, String> {
    let extension = extension
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase();
    let preview = read_table(bytes, &extension)?;
    let loaded_sheet = preview
        .sheets
        .get(sheet)
        .ok_or_else(|| "That sheet is no longer in the workbook.".to_string())?;
    if !loaded_sheet.truncated {
        return Ok(edited.to_vec());
    }
    let full = full_sheet_rows(bytes, &extension, sheet)?;
    let loaded = loaded_sheet.rows.len().min(full.len());
    let wide = full.iter().take(loaded).any(|row| row.len() > MAX_COLUMNS);

    let mut rows = Vec::with_capacity(edited.len() + full.len().saturating_sub(loaded));
    if wide {
        let same_shape = edited.len() == loaded
            && edited
                .iter()
                .zip(&loaded_sheet.rows)
                .all(|(edited_row, loaded_row)| edited_row.len() == loaded_row.len());
        if !same_shape {
            return Err(format!(
                "This sheet has more than {MAX_COLUMNS} columns and only the first {MAX_COLUMNS} are loaded. \
                 After inserting or deleting rows or columns the hidden columns can no longer be matched up, \
                 so nothing was exported. Reopen the file to discard those changes, then edit cells only."
            ));
        }
        for (index, edited_row) in edited.iter().enumerate() {
            let mut row = edited_row.clone();
            row.extend(full[index].iter().skip(MAX_COLUMNS).cloned());
            rows.push(row);
        }
    } else {
        rows.extend(edited.iter().cloned());
    }
    rows.extend(full.into_iter().skip(loaded));
    Ok(rows)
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

    fn big_csv(rows: usize, columns: usize) -> Vec<u8> {
        let mut text = String::new();
        for row in 0..rows {
            let cells: Vec<String> = (0..columns).map(|column| format!("r{row}c{column}")).collect();
            text.push_str(&cells.join(","));
            text.push('\n');
        }
        text.into_bytes()
    }

    #[test]
    fn export_keeps_rows_beyond_the_preview() {
        let bytes = big_csv(1000, 4);
        let preview = read_table(&bytes, "csv").expect("csv");
        let mut edited = preview.sheets[0].rows.clone();
        assert_eq!(edited.len(), MAX_ROWS);
        edited[5][1] = "changed".into();
        edited.insert(10, vec!["new".into()]);
        let rows = rows_for_export(&bytes, "csv", 0, &edited).expect("export");
        assert_eq!(rows.len(), 1001);
        assert_eq!(rows[5][1], "changed");
        assert_eq!(rows[10], vec!["new".to_string()]);
        assert_eq!(rows[1000][0], "r999c0");
    }

    #[test]
    fn export_keeps_hidden_columns_when_only_cells_change() {
        let bytes = big_csv(10, 40);
        let preview = read_table(&bytes, "csv").expect("csv");
        let mut edited = preview.sheets[0].rows.clone();
        assert_eq!(edited[0].len(), MAX_COLUMNS);
        edited[2][3] = "x".into();
        let rows = rows_for_export(&bytes, "csv", 0, &edited).expect("export");
        assert_eq!(rows.len(), 10);
        assert_eq!(rows[2].len(), 40);
        assert_eq!(rows[2][3], "x");
        assert_eq!(rows[2][39], "r2c39");

        edited.remove(0);
        assert!(rows_for_export(&bytes, "csv", 0, &edited).is_err());
    }

    #[test]
    fn export_of_a_small_table_is_the_edited_rows() {
        let bytes = big_csv(3, 2);
        let edited = vec![vec!["a".to_string()]];
        assert_eq!(rows_for_export(&bytes, "csv", 0, &edited).expect("export"), edited);
    }

    #[test]
    fn rejects_unknown_formats_and_empty_files() {
        assert!(read_table(b"", "csv").is_err());
        assert!(read_table(b"hello", "json").is_err());
    }
}
