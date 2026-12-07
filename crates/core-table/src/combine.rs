//! Combine (docs/REDESIGN.md 9.3): append files, merge with a file on a key column, and
//! split a sheet into several files. Each writes new files; the open document is not changed.

use crate::transform::{cell, group_digits, plural, width};
use crate::write::{TableFormat, WriteOptions, column_names, write_rows};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

type Rows = Vec<Vec<String>>;

/// Another file taking part, already read in full: its name and the rows of its first sheet.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct OtherTable {
    pub name: String,
    pub rows: Rows,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum JoinKind {
    /// Only rows whose key is in both files.
    Inner,
    /// Every row of the open file, with the other file's values where the key matches.
    Left,
    /// Every row of both files.
    Full,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SplitBy {
    /// One file per value in `column`.
    Column,
    /// A new file every `every` rows.
    Rows,
}

/// One Combine job. The open sheet is always the first table.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum CombineOp {
    /// Add the rows of the other files below this sheet's, matching columns by header name.
    Append {
        #[serde(default)]
        source_column: bool,
    },
    /// Join the other file's columns on matching keys.
    Merge { key: usize, other_key: usize, how: JoinKind },
    /// Split this sheet into several files.
    Split {
        by: SplitBy,
        #[serde(default)]
        column: usize,
        #[serde(default)]
        every: usize,
    },
}

/// What a Combine job wrote, or would write.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct CombineResult {
    /// The new files: a name part (empty for a single output, else the split value or
    /// "part 3") and every row.
    pub outputs: Vec<(String, Rows)>,
    pub message: String,
    /// Things to check before running, such as columns one file has and another lacks.
    pub notes: Vec<String>,
}

fn stem(name: &str) -> &str {
    name.rsplit_once('.').map(|(stem, _)| stem).filter(|stem| !stem.is_empty()).unwrap_or(name)
}

fn key_of(value: &str) -> String {
    value.trim().to_string()
}

fn list(names: &[String]) -> String {
    let quoted: Vec<String> = names.iter().map(|name| format!("“{name}”")).collect();
    match quoted.len() {
        0 => String::new(),
        1 => quoted[0].clone(),
        _ => format!("{} and {}", quoted[..quoted.len() - 1].join(", "), quoted[quoted.len() - 1]),
    }
}

fn append(current: Rows, name: &str, others: &[OtherTable], source_column: bool) -> Result<CombineResult, String> {
    if others.is_empty() {
        return Err("Choose at least one file to append.".into());
    }
    let mut columns = column_names(&current, true);
    let mut notes = Vec::new();
    let mut tables: Vec<(&str, Vec<String>, &[Vec<String>])> = vec![(name, columns.clone(), current.get(1..).unwrap_or(&[]))];
    for other in others {
        let names = column_names(&other.rows, true);
        let missing: Vec<String> = columns.iter().filter(|column| !names.contains(column)).cloned().collect();
        let extra: Vec<String> = names.iter().filter(|column| !columns.contains(column)).cloned().collect();
        if !missing.is_empty() {
            notes.push(format!("{} has no {} column{}; those cells stay empty.", other.name, list(&missing), if missing.len() == 1 { "" } else { "s" }));
        }
        if !extra.is_empty() {
            notes.push(format!("{} adds {} as {}.", other.name, list(&extra), if extra.len() == 1 { "a new column" } else { "new columns" }));
            columns.extend(extra);
        }
        tables.push((other.name.as_str(), names, other.rows.get(1..).unwrap_or(&[])));
    }
    let mut header = columns.clone();
    if source_column {
        header.push("File".into());
    }
    let mut out = vec![header];
    let mut added = 0;
    for (index, (file, names, body)) in tables.iter().enumerate() {
        let place: Vec<Option<usize>> = columns.iter().map(|column| names.iter().position(|name| name == column)).collect();
        for row in *body {
            let mut next: Vec<String> = place.iter().map(|at| at.map(|at| cell(row, at).to_string()).unwrap_or_default()).collect();
            if source_column {
                next.push(file.to_string());
            }
            out.push(next);
            if index > 0 {
                added += 1;
            }
        }
    }
    let message = format!("Adds {} from {}", plural(added, "row", "rows"), plural(others.len(), "file", "files"));
    Ok(CombineResult { outputs: vec![(String::new(), out)], message, notes })
}

fn merge(current: Rows, others: &[OtherTable], key: usize, other_key: usize, how: JoinKind) -> Result<CombineResult, String> {
    let other = others.first().ok_or_else(|| "Choose the file to merge with.".to_string())?;
    if key >= width(&current) || other_key >= width(&other.rows) {
        return Err("That key column is not in the file.".into());
    }
    let left_names = column_names(&current, true);
    let right_names = column_names(&other.rows, true);
    let prefix = stem(&other.name);
    // The other file's columns, without its key, named so none clashes with this file's.
    let right_columns: Vec<usize> = (0..right_names.len()).filter(|index| *index != other_key).collect();
    let mut header = left_names.clone();
    for index in &right_columns {
        let name = &right_names[*index];
        header.push(if left_names.iter().any(|left| left.eq_ignore_ascii_case(name)) { format!("{prefix} {name}") } else { name.clone() });
    }
    let left_body = current.get(1..).unwrap_or(&[]);
    let right_body = other.rows.get(1..).unwrap_or(&[]);
    let mut by_key: HashMap<String, Vec<usize>> = HashMap::new();
    for (index, row) in right_body.iter().enumerate() {
        let value = key_of(cell(row, other_key));
        if !value.is_empty() {
            by_key.entry(value).or_default().push(index);
        }
    }
    let mut used = HashSet::new();
    let mut out = vec![header];
    let mut matched = 0;
    let mut unmatched = 0;
    let width_left = left_names.len();
    for row in left_body {
        let mut base: Vec<String> = (0..width_left).map(|index| cell(row, index).to_string()).collect();
        match by_key.get(&key_of(cell(row, key))) {
            Some(hits) => {
                matched += 1;
                for hit in hits {
                    used.insert(*hit);
                    let mut next = base.clone();
                    next.extend(right_columns.iter().map(|index| cell(&right_body[*hit], *index).to_string()));
                    out.push(next);
                }
            }
            None => {
                unmatched += 1;
                if how != JoinKind::Inner {
                    base.extend(right_columns.iter().map(|_| String::new()));
                    out.push(base);
                }
            }
        }
    }
    let mut only_other = 0;
    for (index, row) in right_body.iter().enumerate() {
        if used.contains(&index) {
            continue;
        }
        only_other += 1;
        if how == JoinKind::Full {
            let mut next = vec![String::new(); width_left];
            next[key] = cell(row, other_key).to_string();
            next.extend(right_columns.iter().map(|column| cell(row, *column).to_string()));
            out.push(next);
        }
    }
    let mut notes = Vec::new();
    if unmatched > 0 {
        notes.push(format!(
            "{} of this file {} no match in {}{}.",
            plural(unmatched, "row", "rows"),
            if unmatched == 1 { "has" } else { "have" },
            other.name,
            match (how == JoinKind::Inner, unmatched == 1) {
                (true, true) => " and is left out",
                (true, false) => " and are left out",
                _ => "",
            }
        ));
    }
    if only_other > 0 {
        notes.push(format!(
            "{} of {} {} no match here{}.",
            plural(only_other, "row", "rows"),
            other.name,
            if only_other == 1 { "has" } else { "have" },
            match (how == JoinKind::Full, only_other == 1) {
                (true, true) => " and is added at the end",
                (true, false) => " and are added at the end",
                (false, true) => " and is left out",
                (false, false) => " and are left out",
            }
        ));
    }
    let renamed = header_clashes(&left_names, &right_names, &right_columns);
    if !renamed.is_empty() {
        notes.push(if renamed.len() == 1 {
            format!("{} is in both files, so the one from {} is called “{prefix} {}”.", list(&renamed), other.name, renamed[0])
        } else {
            format!("{} are in both files, so the ones from {} start with “{prefix}”.", list(&renamed), other.name)
        });
    }
    let message = format!("Matches {} on {}", plural(matched, "row", "rows"), left_names[key]);
    Ok(CombineResult { outputs: vec![(String::new(), out)], message, notes })
}

fn header_clashes(left: &[String], right: &[String], columns: &[usize]) -> Vec<String> {
    columns.iter().map(|index| &right[*index]).filter(|name| left.iter().any(|left| left.eq_ignore_ascii_case(name))).cloned().collect()
}

/// A split value as a file name part: no path characters, not empty, not too long.
fn part_name(value: &str) -> String {
    let cleaned: String = value.trim().chars().map(|ch| if "\\/:*?\"<>|".contains(ch) || ch.is_control() { '-' } else { ch }).collect();
    let cleaned: String = cleaned.trim_matches(['.', ' ']).chars().take(60).collect();
    if cleaned.is_empty() { "(empty)".into() } else { cleaned }
}

const MAX_PARTS: usize = 500;

fn split(current: Rows, header: bool, by: SplitBy, column: usize, every: usize) -> Result<CombineResult, String> {
    let (head, body): (Option<&Vec<String>>, &[Vec<String>]) =
        if header && !current.is_empty() { (current.first(), &current[1..]) } else { (None, &current[..]) };
    let with_head = |rows: Vec<Vec<String>>| -> Rows { head.into_iter().cloned().chain(rows).collect() };
    let mut outputs: Vec<(String, Rows)> = Vec::new();
    match by {
        SplitBy::Column => {
            if column >= width(&current) {
                return Err("That column is not in this sheet.".into());
            }
            let mut order: Vec<String> = Vec::new();
            let mut groups: HashMap<String, Vec<Vec<String>>> = HashMap::new();
            let mut taken: HashMap<String, String> = HashMap::new();
            for row in body {
                let value = cell(row, column).trim().to_string();
                if !groups.contains_key(&value) {
                    order.push(value.clone());
                    // Two values can clean to the same name ("a/b" and "a-b"): number the second.
                    let mut name = part_name(&value);
                    let base = name.clone();
                    let mut n = 2;
                    while taken.values().any(|existing| existing.eq_ignore_ascii_case(&name)) {
                        name = format!("{base} {n}");
                        n += 1;
                    }
                    taken.insert(value.clone(), name);
                }
                groups.entry(value).or_default().push(row.clone());
            }
            if order.len() > MAX_PARTS {
                return Err(format!(
                    "That column has {} different values, which would make more than {MAX_PARTS} files. Choose another column.",
                    group_digits(order.len())
                ));
            }
            for value in order {
                let rows = groups.remove(&value).unwrap_or_default();
                outputs.push((taken.remove(&value).unwrap_or_default(), with_head(rows)));
            }
        }
        SplitBy::Rows => {
            if every == 0 {
                return Err("Type how many rows each file gets.".into());
            }
            let parts = body.len().div_ceil(every);
            if parts > MAX_PARTS {
                return Err(format!("That would make {} files. Choose a larger number of rows.", group_digits(parts)));
            }
            for (index, chunk) in body.chunks(every).enumerate() {
                outputs.push((format!("part {}", index + 1), with_head(chunk.to_vec())));
            }
        }
    }
    if outputs.len() < 2 {
        return Err("That gives only one file, so there is nothing to split.".into());
    }
    let message = format!("Makes {}", plural(outputs.len(), "file", "files"));
    Ok(CombineResult { outputs, message, notes: Vec::new() })
}

/// Run a Combine job on the open sheet (`current`, whole) and the other files. `header`
/// says the first rows hold column names; Append and Merge need them.
pub fn combine(current: Rows, name: &str, header: bool, others: &[OtherTable], op: &CombineOp) -> Result<CombineResult, String> {
    match op {
        CombineOp::Append { source_column } => {
            if !header {
                return Err("Append matches columns by name, so the first row has to hold column names.".into());
            }
            append(current, name, others, *source_column)
        }
        CombineOp::Merge { key, other_key, how } => {
            if !header {
                return Err("Merge matches columns by name, so the first row has to hold column names.".into());
            }
            merge(current, others, *key, *other_key, *how)
        }
        CombineOp::Split { by, column, every } => split(current, header, *by, *column, *every),
    }
}

/// The first sheet of a file, every row. Used for the files a Combine job reads.
pub fn read_first_sheet(bytes: &[u8], extension: &str) -> Result<Rows, String> {
    let table = crate::read_table_full(bytes, extension)?;
    table.sheets.into_iter().next().map(|sheet| sheet.rows).ok_or_else(|| "That file has no sheets.".to_string())
}

/// One output as the panel shows it: its file name, its first rows, and how many rows it has
/// besides the header.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CombineOutputPreview {
    pub name: String,
    pub rows: Rows,
    pub count: usize,
}

/// A Combine dry run: what each new file is called and starts with, and the job's message and notes.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CombinePreview {
    pub outputs: Vec<CombineOutputPreview>,
    pub message: String,
    pub notes: Vec<String>,
    /// The extension every output is written with.
    pub extension: String,
}

/// New files keep a CSV or TSV source's format; workbooks give XLSX files.
pub fn output_format(source_name: &str) -> TableFormat {
    match source_name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).as_deref() {
        Some("csv") => TableFormat::Csv,
        Some("tsv") => TableFormat::Tsv,
        _ => TableFormat::Xlsx,
    }
}

/// The file name of each output: "Sales appended.csv", "Sales merged.csv", "Sales North.csv",
/// "Sales part 2.csv".
pub fn output_names(result: &CombineResult, op: &CombineOp, source_name: &str) -> Vec<String> {
    let base = stem(source_name);
    let extension = output_format(source_name).extension();
    let single = match op {
        CombineOp::Append { .. } => "appended",
        CombineOp::Merge { .. } => "merged",
        CombineOp::Split { .. } => "part",
    };
    result
        .outputs
        .iter()
        .map(|(part, _)| format!("{base} {}.{extension}", if part.is_empty() { single } else { part }))
        .collect()
}

/// The first `rows` rows of each output, for the panel.
pub fn preview(result: &CombineResult, op: &CombineOp, source_name: &str, header: bool, rows: usize) -> CombinePreview {
    let names = output_names(result, op, source_name);
    let outputs = result
        .outputs
        .iter()
        .zip(names)
        .map(|((_, data), name)| CombineOutputPreview {
            name,
            rows: data.iter().take(rows + usize::from(header)).cloned().collect(),
            count: data.len().saturating_sub(usize::from(header && !data.is_empty())),
        })
        .collect();
    CombinePreview {
        outputs,
        message: result.message.clone(),
        notes: result.notes.clone(),
        extension: output_format(source_name).extension().into(),
    }
}

/// Every output written in its file format: name and bytes.
pub fn write_outputs(result: &CombineResult, op: &CombineOp, source_name: &str, header: bool) -> Result<Vec<(String, Vec<u8>)>, String> {
    let format = output_format(source_name);
    let options = WriteOptions { header, ..WriteOptions::default() };
    let names = output_names(result, op, source_name);
    result
        .outputs
        .iter()
        .zip(names)
        .map(|((_, rows), name)| Ok((name, write_rows(rows, format, &options)?)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table(rows: &[&[&str]]) -> Rows {
        rows.iter().map(|row| row.iter().map(|cell| cell.to_string()).collect()).collect()
    }

    fn other(name: &str, rows: &[&[&str]]) -> OtherTable {
        OtherTable { name: name.into(), rows: table(rows) }
    }

    #[test]
    fn appends_by_column_name_and_reports_mismatches() {
        let current = table(&[&["Name", "City"], &["Ann", "Oslo"]]);
        let others = [other("b.csv", &[&["City", "Name", "Age"], &["Bergen", "Bo", "4"]]), other("c.csv", &[&["Name"], &["Cy"]])];
        let result = combine(current, "a.csv", true, &others, &CombineOp::Append { source_column: true }).unwrap();
        assert_eq!(
            result.outputs[0].1,
            table(&[&["Name", "City", "Age", "File"], &["Ann", "Oslo", "", "a.csv"], &["Bo", "Bergen", "4", "b.csv"], &["Cy", "", "", "c.csv"]])
        );
        assert_eq!(result.message, "Adds 2 rows from 2 files");
        assert_eq!(result.notes, ["b.csv adds “Age” as a new column.", "c.csv has no “City” and “Age” columns; those cells stay empty."]);
    }

    #[test]
    fn merges_inner_left_and_full() {
        let current = table(&[&["Id", "Name"], &["1", "Ann"], &["2", "Bo"], &["3", "Cy"]]);
        let others = [other("orders.csv", &[&["Name", "Id", "Total"], &["x", "1", "10"], &["y", "1", "12"], &["z", "9", "5"]])];
        let run = |how| combine(current.clone(), "people.csv", true, &others, &CombineOp::Merge { key: 0, other_key: 1, how }).unwrap();
        let inner = run(JoinKind::Inner);
        assert_eq!(inner.outputs[0].1, table(&[&["Id", "Name", "orders Name", "Total"], &["1", "Ann", "x", "10"], &["1", "Ann", "y", "12"]]));
        assert_eq!(inner.message, "Matches 1 row on Id");
        assert_eq!(run(JoinKind::Left).outputs[0].1.len(), 5);
        let full = run(JoinKind::Full);
        assert_eq!(full.outputs[0].1.last().unwrap(), &vec!["9", "", "z", "5"]);
        assert!(full.notes.iter().any(|note| note == "1 row of orders.csv has no match here and is added at the end."));
        assert!(full.notes.iter().any(|note| note == "“Name” is in both files, so the one from orders.csv is called “orders Name”."));
    }

    #[test]
    fn splits_by_value_and_by_rows() {
        let current = table(&[&["City", "N"], &["Oslo", "1"], &["a/b", "2"], &["Oslo", "3"], &["", "4"], &["a-b", "5"]]);
        let result = combine(current.clone(), "x.csv", true, &[], &CombineOp::Split { by: SplitBy::Column, column: 0, every: 0 }).unwrap();
        let names: Vec<&str> = result.outputs.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["Oslo", "a-b", "(empty)", "a-b 2"]);
        assert_eq!(result.outputs[0].1, table(&[&["City", "N"], &["Oslo", "1"], &["Oslo", "3"]]));
        let result = combine(current, "x.csv", true, &[], &CombineOp::Split { by: SplitBy::Rows, column: 0, every: 2 }).unwrap();
        assert_eq!(result.outputs.len(), 3);
        assert_eq!(result.outputs[2].1, table(&[&["City", "N"], &["a-b", "5"]]));
        assert_eq!(result.message, "Makes 3 files");
    }

    #[test]
    fn refuses_what_cannot_work() {
        let current = table(&[&["a"], &["1"]]);
        assert!(combine(current.clone(), "x", false, &[other("b", &[&["a"]])], &CombineOp::Append { source_column: false }).is_err());
        assert!(combine(current, "x", true, &[], &CombineOp::Split { by: SplitBy::Rows, column: 0, every: 5 }).is_err());
    }

    #[test]
    fn names_and_previews_outputs() {
        let op = CombineOp::Split { by: SplitBy::Rows, column: 0, every: 2 };
        let rows = table(&[&["a"], &["1"], &["2"], &["3"]]);
        let result = combine(rows, "Data.xls", true, &[], &op).unwrap();
        assert_eq!(output_names(&result, &op, "Data.xls"), ["Data part 1.xlsx", "Data part 2.xlsx"]);
        let shown = preview(&result, &op, "Data.xls", true, 1);
        assert_eq!((shown.outputs[0].count, shown.outputs[0].rows.len(), shown.extension.as_str()), (2, 2, "xlsx"));
        let files = write_outputs(&result, &op, "data.csv", true).unwrap();
        assert_eq!(files[1], ("data part 2.csv".to_string(), b"a\n3\n".to_vec()));
    }
}
