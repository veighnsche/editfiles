//! Batch for spreadsheets (docs/REDESIGN.md 9.5): one change applied to the first sheet of
//! each file. CSV and TSV stay in their format; workbooks are written as XLSX.

use crate::{TableFormat, TableOp, WriteOptions, read_first_sheet, transform_rows, write_rows};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TableBatchOp {
    /// Spaces at the start and end of every cell.
    Trim,
    /// Rows whose cells are all empty.
    RemoveEmpty,
    /// CSV becomes TSV and TSV becomes CSV.
    CsvTsv,
    ToJson,
    ToXlsx,
}

/// One output: its bytes and extension, and what changed. `changed` is 0 when there was
/// nothing to do; nothing is written then.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BatchOutput {
    #[serde(skip)]
    pub bytes: Vec<u8>,
    pub extension: String,
    pub changed: usize,
    pub message: String,
}

fn rows_message(rows: &[Vec<String>]) -> String {
    let count = rows.len().saturating_sub(1);
    format!("{count} {}", if count == 1 { "row" } else { "rows" })
}

pub fn batch_table(bytes: &[u8], extension: &str, op: TableBatchOp) -> Result<BatchOutput, String> {
    let extension = extension.to_ascii_lowercase();
    let own = match extension.as_str() {
        "csv" => TableFormat::Csv,
        "tsv" => TableFormat::Tsv,
        "xlsx" | "xls" | "ods" => TableFormat::Xlsx,
        _ => return Err("This batch takes CSV, TSV and spreadsheet files.".into()),
    };
    let rows = read_first_sheet(bytes, &extension)?;
    let options = WriteOptions::default();
    let write = |rows: &[Vec<String>], format: TableFormat, changed: usize, message: String| -> Result<BatchOutput, String> {
        Ok(BatchOutput { bytes: write_rows(rows, format, &options)?, extension: format.extension().to_string(), changed, message })
    };
    match op {
        TableBatchOp::Trim | TableBatchOp::RemoveEmpty => {
            let spec = if op == TableBatchOp::Trim { TableOp::TrimSpaces { collapse: false } } else { TableOp::RemoveEmptyRows };
            let (next, summary) = transform_rows(rows, &spec)?;
            if summary.changed == 0 {
                return Ok(BatchOutput { bytes: Vec::new(), extension, changed: 0, message: summary.message });
            }
            write(&next, own, summary.changed, summary.message)
        }
        TableBatchOp::CsvTsv => match own {
            TableFormat::Csv => write(&rows, TableFormat::Tsv, 1, format!("{} to TSV", rows_message(&rows))),
            TableFormat::Tsv => write(&rows, TableFormat::Csv, 1, format!("{} to CSV", rows_message(&rows))),
            _ => Err("CSV ↔ TSV takes CSV and TSV files.".into()),
        },
        TableBatchOp::ToJson => write(&rows, TableFormat::Json, 1, format!("{} to JSON", rows_message(&rows))),
        TableBatchOp::ToXlsx => {
            if extension == "xlsx" {
                return Ok(BatchOutput { bytes: Vec::new(), extension, changed: 0, message: "Already XLSX".into() });
            }
            write(&rows, TableFormat::Xlsx, 1, format!("{} to XLSX", rows_message(&rows)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_and_converts_the_first_sheet() {
        let csv = b"name,age\n Ann , 30\n,\nBo,4\n";
        let trimmed = batch_table(csv, "csv", TableBatchOp::Trim).unwrap();
        assert_eq!(trimmed.extension, "csv");
        assert!(String::from_utf8(trimmed.bytes).unwrap().starts_with("name,age\nAnn,30\n"));
        let kept = batch_table(csv, "csv", TableBatchOp::RemoveEmpty).unwrap();
        assert_eq!(kept.changed, 1);
        assert_eq!(batch_table(b"a,b\n1,2\n", "csv", TableBatchOp::RemoveEmpty).unwrap().changed, 0);

        let tsv = batch_table(b"a,b\n1,2\n", "csv", TableBatchOp::CsvTsv).unwrap();
        assert_eq!((tsv.extension.as_str(), tsv.bytes.as_slice()), ("tsv", b"a\tb\n1\t2\n".as_slice()));
        assert_eq!(batch_table(&tsv.bytes, "tsv", TableBatchOp::CsvTsv).unwrap().extension, "csv");
        let json = batch_table(b"a,b\n1,x\n", "csv", TableBatchOp::ToJson).unwrap();
        assert_eq!(json.message, "1 row to JSON");
        assert!(String::from_utf8(json.bytes).unwrap().contains("\"a\": 1"));
        let xlsx = batch_table(b"a\n1\n", "csv", TableBatchOp::ToXlsx).unwrap();
        assert_eq!(&xlsx.bytes[..2], b"PK");
        assert_eq!(batch_table(&xlsx.bytes, "xlsx", TableBatchOp::ToXlsx).unwrap().changed, 0);
        assert!(batch_table(b"x", "txt", TableBatchOp::Trim).is_err());
    }
}
