//! Writing a sheet in another format (docs/REDESIGN.md 9.3 "Convert to…" and Save as XLSX).
//!
//! Every writer takes the whole sheet. Conversions are exports: the open document is left
//! as it was, and the host writes the bytes to a new file.

use crate::transform::{ColumnKind, cell, column_kind, width};
use serde::{Deserialize, Serialize};

/// The formats a sheet converts to. PDF is typeset by Typst from `typst_table_data`.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TableFormat {
    Csv,
    Tsv,
    /// Semicolons between values, for Excel in locales that use a comma for decimals.
    CsvSemicolon,
    Json,
    Markdown,
    Html,
    Sql,
    Xlsx,
}

impl TableFormat {
    pub fn extension(self) -> &'static str {
        match self {
            TableFormat::Csv | TableFormat::CsvSemicolon => "csv",
            TableFormat::Tsv => "tsv",
            TableFormat::Json => "json",
            TableFormat::Markdown => "md",
            TableFormat::Html => "html",
            TableFormat::Sql => "sql",
            TableFormat::Xlsx => "xlsx",
        }
    }
}

fn yes() -> bool {
    true
}

/// Choices the Convert panel offers. Each writer reads the ones it uses.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default)]
pub struct WriteOptions {
    /// The first row holds column names.
    #[serde(default = "yes")]
    pub header: bool,
    /// JSON, SQL and XLSX write values that are plain numbers as numbers.
    #[serde(default = "yes")]
    pub typed: bool,
    /// SQL: the table the INSERT statements fill.
    pub table_name: String,
    /// SQL: start with a CREATE TABLE statement.
    pub create_table: bool,
    /// HTML and PDF: the page title, usually the file name.
    pub title: String,
}

impl Default for WriteOptions {
    fn default() -> Self {
        WriteOptions { header: true, typed: true, table_name: String::new(), create_table: false, title: String::new() }
    }
}

/// "Column A", "Column B", … "Column AA".
fn letter_name(index: usize) -> String {
    let mut name = String::new();
    let mut n = index + 1;
    while n > 0 {
        let rem = (n - 1) % 26;
        name.insert(0, (b'A' + rem as u8) as char);
        n = (n - 1) / 26;
    }
    format!("Column {name}")
}

/// Column names: the header row when there is one, with blanks filled in and repeats
/// numbered ("Name", "Name 2"), so JSON keys and SQL columns are unique.
pub fn column_names(rows: &[Vec<String>], header: bool) -> Vec<String> {
    let count = width(rows);
    let mut names: Vec<String> = Vec::with_capacity(count);
    for index in 0..count {
        let raw = if header { rows.first().map(|row| cell(row, index).trim().to_string()).unwrap_or_default() } else { String::new() };
        let base = if raw.is_empty() { letter_name(index) } else { raw };
        let mut name = base.clone();
        let mut n = 2;
        while names.iter().any(|existing| existing.eq_ignore_ascii_case(&name)) {
            name = format!("{base} {n}");
            n += 1;
        }
        names.push(name);
    }
    names
}

fn body(rows: &[Vec<String>], header: bool) -> &[Vec<String>] {
    if header && !rows.is_empty() { &rows[1..] } else { rows }
}

/// A number written the way JSON and SQL take it: "12", "-3.5". Values such as "007",
/// "1,200" or "$5" stay text, so nothing is silently changed.
fn plain_number(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed != value || trimmed.is_empty() {
        return None;
    }
    let digits = trimmed.strip_prefix('-').unwrap_or(trimmed);
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
    let ok = !whole.is_empty()
        && whole.chars().all(|ch| ch.is_ascii_digit())
        && (whole == "0" || !whole.starts_with('0'))
        && fraction.chars().all(|ch| ch.is_ascii_digit())
        && (digits.contains('.') == !fraction.is_empty());
    (ok && whole.len() <= 15).then_some(trimmed)
}

fn delimited(rows: &[Vec<String>], delimiter: u8) -> Result<Vec<u8>, String> {
    let mut writer = csv::WriterBuilder::new().has_headers(false).flexible(true).delimiter(delimiter).from_writer(Vec::new());
    for row in rows {
        writer.write_record(row).map_err(|_| "The table could not be written.".to_string())?;
    }
    writer.into_inner().map_err(|_| "The table could not be written.".to_string())
}

fn json(rows: &[Vec<String>], options: &WriteOptions) -> Result<Vec<u8>, String> {
    let value = |text: &str| -> serde_json::Value {
        if options.typed
            && let Some(number) = plain_number(text)
            && let Ok(parsed) = serde_json::from_str::<serde_json::Number>(number)
        {
            return serde_json::Value::Number(parsed);
        }
        serde_json::Value::String(text.to_string())
    };
    let out = if options.header {
        let names = column_names(rows, true);
        let items: Vec<serde_json::Value> = body(rows, true)
            .iter()
            .map(|row| {
                let mut object = serde_json::Map::new();
                for (index, name) in names.iter().enumerate() {
                    object.insert(name.clone(), value(cell(row, index)));
                }
                serde_json::Value::Object(object)
            })
            .collect();
        serde_json::Value::Array(items)
    } else {
        serde_json::Value::Array(rows.iter().map(|row| serde_json::Value::Array(row.iter().map(|text| value(text)).collect())).collect())
    };
    let mut text = serde_json::to_string_pretty(&out).map_err(|_| "The JSON could not be written.".to_string())?;
    text.push('\n');
    Ok(text.into_bytes())
}

fn markdown(rows: &[Vec<String>], options: &WriteOptions) -> Vec<u8> {
    let escape = |text: &str| text.replace('\\', "\\\\").replace('|', "\\|").replace("\r\n", "<br>").replace(['\n', '\r'], "<br>");
    let names = column_names(rows, options.header);
    let count = names.len().max(1);
    let line = |cells: Vec<String>| format!("| {} |\n", cells.join(" | "));
    let mut out = line(names.iter().map(|name| escape(name)).collect());
    out.push_str(&line(vec!["---".to_string(); count]));
    for row in body(rows, options.header) {
        out.push_str(&line((0..count).map(|index| escape(cell(row, index))).collect()));
    }
    out.into_bytes()
}

fn html_escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn html(rows: &[Vec<String>], options: &WriteOptions) -> Vec<u8> {
    let title = if options.title.trim().is_empty() { "Table" } else { options.title.trim() };
    let count = width(rows);
    let mut out = format!(
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>{}</title>\n<style>\n\
         body {{ font-family: system-ui, sans-serif; margin: 24px; }}\n\
         table {{ border-collapse: collapse; }}\n\
         th, td {{ border: 1px solid #ccc; padding: 4px 8px; text-align: left; vertical-align: top; white-space: pre-wrap; }}\n\
         th {{ background: #f3f3f3; }}\n</style>\n</head>\n<body>\n<table>\n",
        html_escape(title)
    );
    if options.header && !rows.is_empty() {
        out.push_str("<thead>\n<tr>");
        for index in 0..count {
            out.push_str(&format!("<th>{}</th>", html_escape(cell(&rows[0], index))));
        }
        out.push_str("</tr>\n</thead>\n");
    }
    out.push_str("<tbody>\n");
    for row in body(rows, options.header) {
        out.push_str("<tr>");
        for index in 0..count {
            out.push_str(&format!("<td>{}</td>", html_escape(cell(row, index))));
        }
        out.push_str("</tr>\n");
    }
    out.push_str("</tbody>\n</table>\n</body>\n</html>\n");
    out.into_bytes()
}

fn sql_identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn sql_string(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn sql(rows: &[Vec<String>], options: &WriteOptions) -> Vec<u8> {
    // Without a name, the table is named after the file: "Sales 2024.csv" → sales_2024.
    let from_title = || {
        let stem = options.title.rsplit_once('.').map(|(stem, _)| stem).unwrap_or(&options.title);
        let name: String = stem.trim().chars().map(|ch| if ch.is_alphanumeric() { ch.to_ascii_lowercase() } else { '_' }).collect();
        let name = name.trim_matches('_').to_string();
        if name.is_empty() { "data".to_string() } else { name }
    };
    let table = if options.table_name.trim().is_empty() { from_title() } else { options.table_name.trim().to_string() };
    let table = table.as_str();
    let names = column_names(rows, options.header);
    let data = body(rows, options.header);
    // A column is numeric when every non-empty value is a plain number.
    let numeric: Vec<bool> = (0..names.len())
        .map(|index| {
            options.typed
                && data.iter().any(|row| !cell(row, index).is_empty())
                && data.iter().all(|row| {
                    let value = cell(row, index);
                    value.is_empty() || plain_number(value).is_some()
                })
        })
        .collect();
    let columns = names.iter().map(|name| sql_identifier(name)).collect::<Vec<_>>().join(", ");
    let mut out = String::new();
    if options.create_table {
        let defs: Vec<String> = names
            .iter()
            .zip(&numeric)
            .map(|(name, numeric)| format!("  {} {}", sql_identifier(name), if *numeric { "NUMERIC" } else { "TEXT" }))
            .collect();
        out.push_str(&format!("CREATE TABLE {} (\n{}\n);\n\n", sql_identifier(table), defs.join(",\n")));
    }
    for row in data {
        let values: Vec<String> = (0..names.len())
            .map(|index| {
                let value = cell(row, index);
                if value.is_empty() {
                    "NULL".to_string()
                } else if numeric[index] {
                    value.to_string()
                } else {
                    sql_string(value)
                }
            })
            .collect();
        out.push_str(&format!("INSERT INTO {} ({columns}) VALUES ({});\n", sql_identifier(table), values.join(", ")));
    }
    out.into_bytes()
}

/// Sheet names as Excel takes them: at most 31 characters, none of `[]:*?/\`, unique.
fn sheet_name(raw: &str, used: &mut Vec<String>) -> String {
    let cleaned: String = raw.chars().map(|ch| if "[]:*?/\\".contains(ch) { '-' } else { ch }).collect();
    let cleaned = cleaned.trim().trim_matches('\'').to_string();
    let base: String = if cleaned.is_empty() { format!("Sheet{}", used.len() + 1) } else { cleaned.chars().take(31).collect() };
    let mut name = base.clone();
    let mut n = 2;
    while used.iter().any(|existing| existing.eq_ignore_ascii_case(&name)) {
        let suffix = format!(" {n}");
        name = format!("{}{suffix}", base.chars().take(31 - suffix.len()).collect::<String>());
        n += 1;
    }
    used.push(name.clone());
    name
}

/// An XLSX workbook with one worksheet per sheet. It keeps values, sheet names, the header
/// row (bold) and column widths; formulas, formatting, charts and macros are not written.
pub fn write_workbook(sheets: &[(String, Vec<Vec<String>>)], options: &WriteOptions) -> Result<Vec<u8>, String> {
    use rust_xlsxwriter::{Format, Workbook};
    let failed = |_| "The XLSX file could not be written.".to_string();
    let mut workbook = Workbook::new();
    let bold = Format::new().set_bold();
    let mut used = Vec::new();
    for (name, rows) in sheets {
        if rows.len() > 1_048_576 || width(rows) > 16_384 {
            return Err(format!("The sheet \"{name}\" is larger than XLSX allows (1,048,576 rows and 16,384 columns)."));
        }
        let worksheet = workbook.add_worksheet();
        worksheet.set_name(sheet_name(name, &mut used)).map_err(failed)?;
        let mut widths = vec![8usize; width(rows)];
        for (r, row) in rows.iter().enumerate() {
            let head = options.header && r == 0;
            for (c, value) in row.iter().enumerate() {
                if value.is_empty() {
                    continue;
                }
                widths[c] = widths[c].max(value.chars().count().min(60));
                let (r, c) = (r as u32, c as u16);
                match plain_number(value).filter(|_| options.typed && !head).and_then(|number| number.parse::<f64>().ok()) {
                    Some(number) => worksheet.write_number(r, c, number).map(|_| ()).map_err(failed)?,
                    None if head => worksheet.write_string_with_format(r, c, value, &bold).map(|_| ()).map_err(failed)?,
                    None => worksheet.write_string(r, c, value).map(|_| ()).map_err(failed)?,
                }
            }
        }
        for (c, chars) in widths.iter().enumerate() {
            worksheet.set_column_width(c as u16, (*chars as f64) + 2.0).map_err(failed)?;
        }
        if options.header && !rows.is_empty() {
            worksheet.set_freeze_panes(1, 0).map_err(failed)?;
        }
    }
    if sheets.is_empty() {
        workbook.add_worksheet();
    }
    workbook.save_to_buffer().map_err(failed)
}

/// Write one sheet in `format`.
pub fn write_rows(rows: &[Vec<String>], format: TableFormat, options: &WriteOptions) -> Result<Vec<u8>, String> {
    match format {
        TableFormat::Csv => delimited(rows, b','),
        TableFormat::Tsv => delimited(rows, b'\t'),
        TableFormat::CsvSemicolon => delimited(rows, b';'),
        TableFormat::Json => json(rows, options),
        TableFormat::Markdown => Ok(markdown(rows, options)),
        TableFormat::Html => Ok(html(rows, options)),
        TableFormat::Sql => Ok(sql(rows, options)),
        TableFormat::Xlsx => {
            let name = if options.title.trim().is_empty() { "Sheet1".to_string() } else { options.title.clone() };
            write_workbook(&[(name, rows.to_vec())], options)
        }
    }
}

/// What the Typst table template (templates/table.typ) reads: the title, the column names,
/// the rows, which columns are numbers (set right-aligned) and whether the page is landscape.
pub fn typst_table_data(rows: &[Vec<String>], options: &WriteOptions) -> Result<String, String> {
    if rows.len() > MAX_PDF_ROWS {
        return Err(format!(
            "A PDF can hold up to {} rows; this sheet has {}. Filter or split it first, or convert to XLSX.",
            crate::transform::group_digits(MAX_PDF_ROWS),
            crate::transform::group_digits(rows.len())
        ));
    }
    let names = column_names(rows, options.header);
    let data = body(rows, options.header);
    let numeric: Vec<bool> = (0..names.len()).map(|index| matches!(column_kind(data, index), ColumnKind::Number)).collect();
    let padded: Vec<Vec<&str>> = data.iter().map(|row| (0..names.len()).map(|index| cell(row, index)).collect()).collect();
    let total: usize = (0..names.len())
        .map(|index| data.iter().take(200).map(|row| cell(row, index).chars().count()).max().unwrap_or(0).max(names[index].chars().count()).min(40))
        .sum();
    Ok(serde_json::json!({
        "title": options.title,
        "header": options.header,
        "columns": names,
        "numeric": numeric,
        "rows": padded,
        "landscape": names.len() > 6 || total > 90,
    })
    .to_string())
}

/// Typesetting more rows than this takes too long to be worth waiting for.
pub const MAX_PDF_ROWS: usize = 20_000;

#[cfg(test)]
mod tests {
    use super::*;

    fn table(rows: &[&[&str]]) -> Vec<Vec<String>> {
        rows.iter().map(|row| row.iter().map(|cell| cell.to_string()).collect()).collect()
    }

    fn text(rows: &[&[&str]], format: TableFormat, options: &WriteOptions) -> String {
        String::from_utf8(write_rows(&table(rows), format, options).expect("write")).expect("utf8")
    }

    const PEOPLE: &[&[&str]] = &[&["Name", "Age", "Name", ""], &["Ann; \"A\"", "30", "x", "007"], &["Bo|b", "", "y", "1,200"]];

    #[test]
    fn writes_delimited_formats() {
        let options = WriteOptions::default();
        assert_eq!(text(PEOPLE, TableFormat::CsvSemicolon, &options).lines().nth(1), Some("\"Ann; \"\"A\"\"\";30;x;007"));
        assert_eq!(text(PEOPLE, TableFormat::Tsv, &options).lines().next(), Some("Name\tAge\tName\t"));
    }

    #[test]
    fn writes_json_with_unique_keys_and_numbers() {
        let out: serde_json::Value = serde_json::from_str(&text(PEOPLE, TableFormat::Json, &WriteOptions::default())).unwrap();
        assert_eq!(out[0]["Name"], "Ann; \"A\"");
        assert_eq!(out[0]["Age"], 30);
        assert_eq!(out[0]["Name 2"], "x");
        assert_eq!(out[0]["Column D"], "007");
        let keys: Vec<&String> = out[0].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["Name", "Age", "Name 2", "Column D"]);
        assert_eq!(out[1]["Age"], "");
        let options = WriteOptions { header: false, typed: false, ..WriteOptions::default() };
        let out: serde_json::Value = serde_json::from_str(&text(PEOPLE, TableFormat::Json, &options)).unwrap();
        assert_eq!(out[1][1], "30");
    }

    #[test]
    fn writes_markdown_html_and_sql() {
        let options = WriteOptions { title: "People <1>".into(), table_name: "people".into(), create_table: true, ..WriteOptions::default() };
        let md = text(PEOPLE, TableFormat::Markdown, &options);
        assert!(md.starts_with("| Name | Age | Name 2 | Column D |\n| --- | --- | --- | --- |\n"));
        assert!(md.contains("Bo\\|b"));
        let html = text(PEOPLE, TableFormat::Html, &options);
        assert!(html.contains("<title>People &lt;1&gt;</title>"));
        assert!(html.contains("<td>Ann; &quot;A&quot;</td>"));
        let sql = text(PEOPLE, TableFormat::Sql, &options);
        assert!(sql.contains("CREATE TABLE \"people\" (\n  \"Name\" TEXT,\n  \"Age\" NUMERIC,"));
        assert!(sql.contains("VALUES ('Ann; \"A\"', 30, 'x', '007');"));
        assert!(sql.contains("VALUES ('Bo|b', NULL, 'y', '1,200');"));
        let named = text(PEOPLE, TableFormat::Sql, &WriteOptions { title: "Sales 2024.csv".into(), ..WriteOptions::default() });
        assert!(named.starts_with("INSERT INTO \"sales_2024\""));
    }

    #[test]
    fn writes_an_xlsx_that_reads_back() {
        let sheets = vec![("Data".to_string(), table(PEOPLE)), ("Da/ta".to_string(), table(&[&["1"]]))];
        let bytes = write_workbook(&sheets, &WriteOptions::default()).expect("xlsx");
        let read = crate::read_table(&bytes, "xlsx").expect("read back");
        assert_eq!(read.sheets.len(), 2);
        assert_eq!(read.sheets[1].name, "Da-ta");
        assert_eq!(read.sheets[0].rows[1][1], "30");
        assert_eq!(read.sheets[0].rows[1][3], "007");
    }

    #[test]
    fn prepares_typst_data() {
        let data: serde_json::Value = serde_json::from_str(&typst_table_data(&table(PEOPLE), &WriteOptions::default()).unwrap()).unwrap();
        assert_eq!(data["columns"][2], "Name 2");
        assert_eq!(data["rows"][1][1], "");
        assert_eq!(data["landscape"], false);
    }
}
