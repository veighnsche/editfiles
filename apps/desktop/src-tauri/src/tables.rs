use crate::files::{canonical_file, finish_atomic, temp_sibling};
use editfiles_core_table::{
    MAX_DELIMITED_READ_BYTES, MAX_EXPORT_DELIMITED_BYTES, MAX_WORKBOOK_BYTES,
    read_table as read_table_bytes, rows_for_export as rows_for_export_bytes,
};
use std::fs::{self, File};
use std::io::{BufWriter, Read};
use std::path::Path;

pub use editfiles_core_table::TableData;

pub fn read_table(path: &Path) -> Result<TableData, String> {
    let canonical = canonical_file(path)?;
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let metadata =
        fs::metadata(&canonical).map_err(|_| "The table could not be opened.".to_string())?;

    let bytes = if extension == "csv" || extension == "tsv" {
        let limit = (MAX_DELIMITED_READ_BYTES + 1) as u64;
        let file =
            File::open(&canonical).map_err(|_| "The table could not be opened.".to_string())?;
        let mut bytes = Vec::new();
        file.take(limit)
            .read_to_end(&mut bytes)
            .map_err(|_| "The table could not be read.".to_string())?;
        bytes
    } else {
        if metadata.len() > MAX_WORKBOOK_BYTES as u64 {
            return Err("This workbook is larger than the 64 MB preview limit.".into());
        }
        fs::read(&canonical).map_err(|_| "The workbook could not be read.".to_string())?
    };

    read_table_bytes(&bytes, &extension)
}

/// Rows to export for `sheet` of the table at `source`, keeping everything the preview
/// did not load.
pub fn rows_for_export(
    source: &Path,
    sheet: usize,
    edited: &[Vec<String>],
) -> Result<Vec<Vec<String>>, String> {
    let canonical = canonical_file(source)?;
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let limit = if extension == "csv" || extension == "tsv" {
        MAX_EXPORT_DELIMITED_BYTES
    } else {
        MAX_WORKBOOK_BYTES
    };
    let metadata =
        fs::metadata(&canonical).map_err(|_| "The table could not be opened.".to_string())?;
    if metadata.len() > limit as u64 {
        return Err("This table is too large to export in full.".into());
    }
    let bytes = fs::read(&canonical).map_err(|_| "The table could not be read.".to_string())?;
    rows_for_export_bytes(&bytes, &extension, sheet, edited)
}

/// Write `rows` to `path` as delimited text (comma for CSV, tab for TSV).
pub fn write_delimited(path: &Path, rows: &[Vec<String>], delimiter: u8) -> Result<(), String> {
    let file = File::create(path).map_err(|_| "The table could not be written.".to_string())?;
    let mut writer = csv::WriterBuilder::new()
        .has_headers(false)
        .delimiter(delimiter)
        .from_writer(BufWriter::new(file));
    for row in rows {
        writer
            .write_record(row)
            .map_err(|_| "A table row could not be written.".to_string())?;
    }
    writer
        .flush()
        .map_err(|_| "The table could not be finalized.".to_string())
}

pub fn write_table_csv(destination: &Path, rows: &[Vec<String>]) -> Result<u64, String> {
    let temp = temp_sibling(destination)?;
    let write_result = write_delimited(&temp, rows, b',');

    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

    finish_atomic(&temp, destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    use editfiles_core_table::MAX_ROWS;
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
    fn reads_a_blank_new_spreadsheet() {
        // What File > New > Spreadsheet writes: three empty rows of three columns.
        let path = temp_path();
        fs::write(&path, ",,\n,,\n,,\n").expect("write");
        let table = read_table(&path).expect("blank csv");
        let _ = fs::remove_file(&path);
        assert_eq!(table.sheets[0].rows.len(), 3);
        assert_eq!(table.sheets[0].rows[0].len(), 3);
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
