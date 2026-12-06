use crate::files::{canonical_file, decode_text_bytes, finish_atomic, temp_sibling};
use calamine::{Reader, open_workbook_auto};
use serde::Serialize;
use std::fs::{self, File};
use std::io::{BufWriter, Read};
use std::path::Path;

const MAX_ROWS: usize = 200;
const MAX_COLUMNS: usize = 30;
const MAX_DELIMITED_READ_BYTES: u64 = 4 * 1024 * 1024;
const MAX_WORKBOOK_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct SheetData {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct TableData {
    pub format: String,
    pub sheets: Vec<SheetData>,
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn read_delimited(path: &Path, delimiter: u8) -> Result<(Vec<Vec<String>>, bool), String> {
    let file = File::open(path).map_err(|_| "The table could not be opened.".to_string())?;
    let mut raw = Vec::new();
    file.take(MAX_DELIMITED_READ_BYTES + 1)
        .read_to_end(&mut raw)
        .map_err(|_| "The table could not be read.".to_string())?;
    let hit_byte_cap = raw.len() as u64 > MAX_DELIMITED_READ_BYTES;
    if hit_byte_cap {
        raw.truncate(MAX_DELIMITED_READ_BYTES as usize);
        if let Some(last_nl) = raw.iter().rposition(|&b| b == b'\n') {
            raw.truncate(last_nl + 1);
        }
    }
    let text = decode_text_bytes(&raw)?;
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

pub fn read_table(path: &Path) -> Result<TableData, String> {
    let canonical = canonical_file(path)?;
    let extension = extension(&canonical);

    if extension == "csv" || extension == "tsv" {
        let delimiter = if extension == "tsv" { b'\t' } else { b',' };
        let (rows, more_rows) = read_delimited(&canonical, delimiter)?;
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

    let metadata = fs::metadata(&canonical)
        .map_err(|_| "The workbook could not be read.".to_string())?;
    if metadata.len() > MAX_WORKBOOK_BYTES {
        return Err("This workbook is larger than the 64 MB preview limit.".into());
    }

    let mut workbook = open_workbook_auto(&canonical)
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

pub fn write_table_csv(destination: &Path, rows: &[Vec<String>]) -> Result<u64, String> {
    let temp = temp_sibling(destination)?;
    let write_result = (|| -> Result<(), String> {
        let file =
            File::create(&temp).map_err(|_| "The CSV could not be written.".to_string())?;
        let mut writer = csv::WriterBuilder::new()
            .has_headers(false)
            .from_writer(BufWriter::new(file));

        for row in rows {
            writer
                .write_record(row)
                .map_err(|_| "The CSV row could not be written.".to_string())?;
        }
        writer
            .flush()
            .map_err(|_| "The CSV could not be finalized.".to_string())?;
        Ok(())
    })();

    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

    finish_atomic(&temp, destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample.csv")
    }

    fn temp_path() -> std::path::PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "editfiles-table-{}-{stamp}.csv",
            std::process::id()
        ))
    }

    #[test]
    fn reads_csv_rows() {
        let table = read_table(&fixture()).expect("csv");
        let sheet = &table.sheets[0];
        assert_eq!(table.format, "CSV");
        assert!(sheet.rows.len() > 90);
        assert_eq!(sheet.rows[0][0], "Name");
        assert_eq!(sheet.rows[0].len(), 4);
    }

    #[test]
    fn reads_xlsx_sheets() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.xlsx");
        let table = read_table(&fixture).expect("xlsx");
        assert_eq!(table.format, "XLSX");
        assert_eq!(table.sheets.len(), 2);
        assert_eq!(table.sheets[0].name, "People");
        assert_eq!(table.sheets[0].rows[0][0], "Name");
        assert_eq!(table.sheets[1].name, "Totals");
    }

    #[test]
    fn reads_xls_sheets() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.xls");
        let table = read_table(&fixture).expect("xls");
        assert_eq!(table.format, "XLS");
        assert_eq!(table.sheets.len(), 1);
        assert_eq!(table.sheets[0].name, "People");
        assert_eq!(table.sheets[0].rows[0], vec!["Name", "Role", "Projects"]);
        assert_eq!(table.sheets[0].rows[1][0], "Avery Morgan");
        assert_eq!(table.sheets[0].rows[1][2], "12");
        assert_eq!(table.sheets[0].rows[2][0], "Sam Reed");
        assert_eq!(table.sheets[0].rows[2][2], "9");
    }

    #[test]
    fn writes_csv_rows() {
        let destination = temp_path();
        let rows = vec![
            vec!["A".to_string(), "B".to_string()],
            vec!["1".to_string(), "2".to_string()],
        ];
        let bytes = write_table_csv(&destination, &rows).expect("write");
        assert!(bytes > 0);
        let text = fs::read_to_string(&destination).expect("read");
        assert!(text.contains("A,B"));
        let _ = fs::remove_file(destination);
    }

    #[test]
    fn exact_max_rows_csv_is_not_marked_truncated() {
        let exact_path = temp_path();
        let mut exact_content = String::new();
        for index in 0..MAX_ROWS {
            exact_content.push_str(&format!("row{index},val{index}\n"));
        }
        fs::write(&exact_path, &exact_content).expect("write 200 rows");
        let exact = read_table(&exact_path).expect("read 200 rows");
        assert_eq!(exact.sheets[0].rows.len(), MAX_ROWS);
        assert!(!exact.sheets[0].truncated);
        let _ = fs::remove_file(&exact_path);

        let over_path = temp_path();
        exact_content.push_str("row200,val200\n");
        fs::write(&over_path, &exact_content).expect("write 201 rows");
        let over = read_table(&over_path).expect("read 201 rows");
        assert_eq!(over.sheets[0].rows.len(), MAX_ROWS);
        assert!(over.sheets[0].truncated);
        let _ = fs::remove_file(&over_path);
    }
}
