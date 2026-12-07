//! Spreadsheet transforms (docs/REDESIGN.md 9.3): the Clean up and Reshape edits.
//!
//! Every op takes the whole sheet, never just the grid's preview, and reports what it did
//! as a `Summary`. Ops that treat the first row as column names take `header`.

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashSet;

fn yes() -> bool {
    true
}

/// One spreadsheet transform, as the native commands and the WASM wrapper receive it.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum TableOp {
    /// Remove spaces at the start and end of every cell; `collapse` also turns inner runs
    /// of spaces into one.
    TrimSpaces {
        #[serde(default)]
        collapse: bool,
    },
    /// Remove rows whose cells are all empty or spaces.
    RemoveEmptyRows,
    /// Remove rows that repeat an earlier row, keeping the first. `columns` picks the
    /// columns to compare; empty compares them all.
    RemoveDuplicateRows {
        #[serde(default = "yes")]
        header: bool,
        #[serde(default)]
        columns: Vec<usize>,
        #[serde(default)]
        ignore_case: bool,
    },
    /// Remove columns with no value below the header.
    RemoveEmptyColumns {
        #[serde(default = "yes")]
        header: bool,
    },
    /// Pad rows shorter than the first row with empty cells. Longer rows are counted, not cut.
    EvenOutRows,
    /// UPPER, lower or Title case for every value in one column.
    ChangeCase {
        #[serde(default = "yes")]
        header: bool,
        column: usize,
        case: TextCase,
    },
    /// Sort the rows by one or more columns. Numbers and dates sort as numbers and dates;
    /// empty cells stay at the bottom in both directions.
    SortRows {
        #[serde(default = "yes")]
        header: bool,
        keys: Vec<SortKey>,
    },
    /// Keep, or remove, the rows where `column` passes `test`.
    FilterRows {
        #[serde(default = "yes")]
        header: bool,
        column: usize,
        test: TextTest,
        #[serde(default)]
        value: String,
        /// True keeps the matching rows; false removes them.
        #[serde(default = "yes")]
        keep: bool,
        #[serde(default = "yes")]
        ignore_case: bool,
    },
    /// Split one column on `delimiter` into as many columns as the longest value needs.
    SplitColumn {
        #[serde(default = "yes")]
        header: bool,
        column: usize,
        delimiter: String,
    },
    /// Join `columns` into the first of them, with `separator` between non-empty values.
    JoinColumns {
        #[serde(default = "yes")]
        header: bool,
        columns: Vec<usize>,
        #[serde(default)]
        separator: String,
    },
    /// Rows become columns.
    Transpose,
    /// Move a column to another place, as dragging its header does.
    MoveColumn { from: usize, to: usize },
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TextCase {
    Upper,
    Lower,
    Title,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TextTest {
    Contains,
    Equals,
    StartsWith,
    IsEmpty,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
pub struct SortKey {
    pub column: usize,
    #[serde(default)]
    pub descending: bool,
}

/// What a transform did, for the panel's button and the toast.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct Summary {
    /// How many cells, rows or columns it changed.
    pub changed: usize,
    /// "Trimmed 14 cells", or a "nothing to change" line when `changed` is 0.
    pub message: String,
}

type Rows = Vec<Vec<String>>;

pub(crate) fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{} {}", group_digits(count), if count == 1 { one } else { many })
}

pub(crate) fn group_digits(value: usize) -> String {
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

fn summary(changed: usize, none: &str, done: impl FnOnce(usize) -> String) -> Summary {
    Summary { changed, message: if changed == 0 { none.to_string() } else { done(changed) } }
}

fn collapse_spaces(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut last_space = false;
    for ch in value.chars() {
        if ch == ' ' || ch == '\t' {
            if !last_space {
                out.push(' ');
            }
            last_space = true;
        } else {
            out.push(ch);
            last_space = false;
        }
    }
    out
}

/// Split off the header row when there is one.
fn split_header(mut rows: Rows, header: bool) -> (Option<Vec<String>>, Rows) {
    if header && !rows.is_empty() {
        let head = rows.remove(0);
        (Some(head), rows)
    } else {
        (None, rows)
    }
}

fn join_header(head: Option<Vec<String>>, body: Rows) -> Rows {
    match head {
        Some(head) => std::iter::once(head).chain(body).collect(),
        None => body,
    }
}

pub(crate) fn width(rows: &[Vec<String>]) -> usize {
    rows.iter().map(Vec::len).max().unwrap_or(0)
}

fn check_column(rows: &[Vec<String>], column: usize) -> Result<(), String> {
    if column < width(rows) { Ok(()) } else { Err("That column is not in this sheet.".into()) }
}

pub(crate) fn cell(row: &[String], column: usize) -> &str {
    row.get(column).map(String::as_str).unwrap_or("")
}

fn title_case(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut start = true;
    for ch in value.chars() {
        if ch.is_alphanumeric() || ch == '\'' || ch == '’' {
            if start {
                out.extend(ch.to_uppercase());
            } else {
                out.extend(ch.to_lowercase());
            }
            start = false;
        } else {
            out.push(ch);
            start = true;
        }
    }
    out
}

/// Natural order: "file2" before "file10", ignoring upper and lower case.
pub(crate) fn natural_cmp(a: &str, b: &str) -> Ordering {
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
                let (a, b) = (first.trim_start_matches('0'), second.trim_start_matches('0'));
                let order = a.len().cmp(&b.len()).then_with(|| a.cmp(b)).then_with(|| first.len().cmp(&second.len()));
                if order != Ordering::Equal {
                    return order;
                }
            }
            (Some(x), Some(y)) => {
                let order = x.to_lowercase().cmp(y.to_lowercase());
                if order != Ordering::Equal {
                    return order;
                }
                left.next();
                right.next();
            }
        }
    }
}

/// A number as people type it in a sheet: "1,234.5", "-3", "$12", "40%".
pub(crate) fn parse_number(value: &str) -> Option<f64> {
    let mut text = value.trim();
    for prefix in ['$', '€', '£', '¥'] {
        text = text.strip_prefix(prefix).unwrap_or(text);
    }
    text = text.strip_suffix('%').unwrap_or(text).trim();
    if text.is_empty() || !text.chars().any(|ch| ch.is_ascii_digit()) {
        return None;
    }
    let plain: String = text.chars().filter(|ch| *ch != ',').collect();
    plain.parse::<f64>().ok().filter(|number| number.is_finite())
}

/// Days since 0000-03-01 for a civil date, so dates compare as numbers.
fn day_number(year: i64, month: i64, day: i64) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (y, m) = if month <= 2 { (year - 1, month + 9) } else { (year, month - 3) };
    Some(365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + day)
}

/// The order of the parts in a slashed date: day first (31/12/2024) or month first (12/31/2024).
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum DayOrder {
    DayFirst,
    MonthFirst,
}

pub(crate) fn date_parts(value: &str) -> Option<(Vec<i64>, f64, bool)> {
    let value = value.trim();
    let (date, time) = match value.find(['T', ' ']) {
        Some(index) => (&value[..index], value[index + 1..].trim()),
        None => (value, ""),
    };
    let iso = date.contains('-');
    let parts: Vec<i64> = date.split(['-', '/', '.']).map(|part| part.parse::<i64>().ok()).collect::<Option<_>>()?;
    if parts.len() != 3 {
        return None;
    }
    let mut seconds = 0.0;
    if !time.is_empty() {
        let time = time.trim_end_matches('Z');
        let pieces: Vec<f64> = time.split(':').map(|part| part.parse::<f64>().ok()).collect::<Option<_>>()?;
        if pieces.is_empty() || pieces.len() > 3 {
            return None;
        }
        seconds = pieces.iter().zip([3600.0, 60.0, 1.0]).map(|(value, scale)| value * scale).sum();
    }
    Some((parts, seconds, iso))
}

pub(crate) fn parse_date(value: &str, order: DayOrder) -> Option<f64> {
    let (parts, seconds, iso) = date_parts(value)?;
    let days = if iso || parts[0] > 31 {
        day_number(parts[0], parts[1], parts[2])?
    } else {
        let year = if parts[2] < 100 { 2000 + parts[2] } else { parts[2] };
        match order {
            DayOrder::DayFirst => day_number(year, parts[1], parts[0])?,
            DayOrder::MonthFirst => day_number(year, parts[0], parts[1])?,
        }
    };
    Some(days as f64 * 86_400.0 + seconds)
}

/// How a column's values compare: as numbers, as dates, or as text in natural order.
#[derive(Clone, Copy)]
pub(crate) enum ColumnKind {
    Number,
    Date(DayOrder),
    Text,
}

pub(crate) fn column_kind(body: &[Vec<String>], column: usize) -> ColumnKind {
    let values: Vec<&str> = body.iter().map(|row| cell(row, column).trim()).filter(|value| !value.is_empty()).collect();
    if values.is_empty() {
        return ColumnKind::Text;
    }
    if values.iter().all(|value| parse_number(value).is_some()) {
        return ColumnKind::Number;
    }
    let mut day_first = false;
    let mut month_first = false;
    for value in &values {
        match date_parts(value) {
            Some((parts, _, iso)) => {
                if !iso && parts[0] <= 31 {
                    day_first |= parts[0] > 12;
                    month_first |= parts[1] > 12;
                }
            }
            None => return ColumnKind::Text,
        }
    }
    let order = if day_first && !month_first { DayOrder::DayFirst } else { DayOrder::MonthFirst };
    if values.iter().all(|value| parse_date(value, order).is_some()) { ColumnKind::Date(order) } else { ColumnKind::Text }
}

fn compare_cells(left: &str, right: &str, kind: ColumnKind) -> Ordering {
    let number = |value: &str| match kind {
        ColumnKind::Number => parse_number(value),
        ColumnKind::Date(order) => parse_date(value, order),
        ColumnKind::Text => None,
    };
    match (number(left), number(right)) {
        (Some(a), Some(b)) => a.partial_cmp(&b).unwrap_or(Ordering::Equal),
        _ => natural_cmp(left, right),
    }
}

fn matches_test(value: &str, test: TextTest, needle: &str, ignore_case: bool) -> bool {
    if test == TextTest::IsEmpty {
        return value.trim().is_empty();
    }
    let (value, needle) = if ignore_case { (value.to_lowercase(), needle.to_lowercase()) } else { (value.to_string(), needle.to_string()) };
    match test {
        TextTest::Contains => value.contains(&needle),
        TextTest::Equals => value.trim() == needle.trim(),
        TextTest::StartsWith => value.trim_start().starts_with(needle.trim_start()),
        TextTest::IsEmpty => unreachable!(),
    }
}

/// Apply `op` to every row of a sheet. The rows are the whole sheet, never just a preview.
pub fn transform_rows(rows: Rows, op: &TableOp) -> Result<(Rows, Summary), String> {
    match op {
        TableOp::TrimSpaces { collapse } => {
            let mut changed = 0;
            let rows = rows
                .into_iter()
                .map(|row| {
                    row.into_iter()
                        .map(|cell| {
                            let trimmed = cell.trim();
                            let next = if *collapse { collapse_spaces(trimmed) } else { trimmed.to_string() };
                            if next != cell {
                                changed += 1;
                            }
                            next
                        })
                        .collect()
                })
                .collect();
            Ok((rows, summary(changed, "No spaces to trim", |n| format!("Trimmed {}", plural(n, "cell", "cells")))))
        }
        TableOp::RemoveEmptyRows => {
            let before = rows.len();
            let rows: Rows = rows.into_iter().filter(|row| row.iter().any(|cell| !cell.trim().is_empty())).collect();
            let changed = before - rows.len();
            Ok((rows, summary(changed, "No empty rows", |n| format!("Removed {}", plural(n, "empty row", "empty rows")))))
        }
        TableOp::RemoveDuplicateRows { header, columns, ignore_case } => {
            for column in columns {
                check_column(&rows, *column)?;
            }
            let (head, body) = split_header(rows, *header);
            let before = body.len();
            let mut seen = HashSet::new();
            let body: Rows = body
                .into_iter()
                .filter(|row| {
                    let key: Vec<String> = if columns.is_empty() {
                        // Trailing empty cells don't make a row different.
                        let mut cells: Vec<&str> = row.iter().map(String::as_str).collect();
                        while cells.last().is_some_and(|value| value.is_empty()) {
                            cells.pop();
                        }
                        cells.into_iter().map(str::to_string).collect()
                    } else {
                        columns.iter().map(|column| cell(row, *column).to_string()).collect()
                    };
                    let key = if *ignore_case { key.into_iter().map(|value| value.to_lowercase()).collect() } else { key };
                    seen.insert(key)
                })
                .collect();
            let changed = before - body.len();
            Ok((join_header(head, body), summary(changed, "No duplicate rows", |n| format!("Removed {}", plural(n, "duplicate row", "duplicate rows")))))
        }
        TableOp::RemoveEmptyColumns { header } => {
            let count = width(&rows);
            let skip = usize::from(*header);
            let keep: Vec<bool> = (0..count)
                .map(|column| rows.iter().skip(skip).any(|row| !cell(row, column).trim().is_empty()))
                .collect();
            let changed = keep.iter().filter(|kept| !**kept).count();
            if changed == count && count > 0 {
                return Err("Every column is empty, so nothing was removed.".into());
            }
            let rows = if changed == 0 {
                rows
            } else {
                rows.into_iter()
                    .map(|row| row.into_iter().enumerate().filter(|(index, _)| keep.get(*index).copied().unwrap_or(true)).map(|(_, value)| value).collect())
                    .collect()
            };
            Ok((rows, summary(changed, "No empty columns", |n| format!("Removed {}", plural(n, "empty column", "empty columns")))))
        }
        TableOp::EvenOutRows => {
            let target = rows.first().map(Vec::len).unwrap_or(0);
            let mut padded = 0;
            let mut long = 0;
            let rows: Rows = rows
                .into_iter()
                .map(|mut row| {
                    if row.len() < target {
                        row.resize(target, String::new());
                        padded += 1;
                    } else if row.len() > target {
                        long += 1;
                    }
                    row
                })
                .collect();
            let longer = if long == 0 {
                String::new()
            } else {
                format!("; {} longer than the first row", plural(long, "row is", "rows are"))
            };
            let message = if padded == 0 {
                format!("Every row is as wide as the first{longer}")
            } else {
                format!("Padded {}{longer}", plural(padded, "short row", "short rows"))
            };
            Ok((rows, Summary { changed: padded, message }))
        }
        TableOp::ChangeCase { header, column, case } => {
            check_column(&rows, *column)?;
            let (head, mut body) = split_header(rows, *header);
            let mut changed = 0;
            for row in &mut body {
                if let Some(value) = row.get_mut(*column) {
                    let next = match case {
                        TextCase::Upper => value.to_uppercase(),
                        TextCase::Lower => value.to_lowercase(),
                        TextCase::Title => title_case(value),
                    };
                    if next != *value {
                        *value = next;
                        changed += 1;
                    }
                }
            }
            Ok((join_header(head, body), summary(changed, "Nothing to change", |n| format!("Changed {}", plural(n, "cell", "cells")))))
        }
        TableOp::SortRows { header, keys } => {
            if keys.is_empty() {
                return Err("Choose a column to sort by.".into());
            }
            for key in keys {
                check_column(&rows, key.column)?;
            }
            let (head, body) = split_header(rows, *header);
            let kinds: Vec<ColumnKind> = keys.iter().map(|key| column_kind(&body, key.column)).collect();
            let mut order: Vec<usize> = (0..body.len()).collect();
            order.sort_by(|a, b| {
                for (key, kind) in keys.iter().zip(&kinds) {
                    let (left, right) = (cell(&body[*a], key.column).trim(), cell(&body[*b], key.column).trim());
                    let ordering = match (left.is_empty(), right.is_empty()) {
                        (true, true) => Ordering::Equal,
                        (true, false) => Ordering::Greater,
                        (false, true) => Ordering::Less,
                        _ => {
                            let ordering = compare_cells(left, right, *kind);
                            if key.descending { ordering.reverse() } else { ordering }
                        }
                    };
                    if ordering != Ordering::Equal {
                        return ordering;
                    }
                }
                Ordering::Equal
            });
            let changed = order.iter().enumerate().filter(|(place, index)| *place != **index).count();
            let mut slots: Vec<Option<Vec<String>>> = body.into_iter().map(Some).collect();
            let body: Rows = order.into_iter().map(|index| slots[index].take().unwrap_or_default()).collect();
            Ok((join_header(head, body), summary(changed, "Already in order", |n| format!("Moved {}", plural(n, "row", "rows")))))
        }
        TableOp::FilterRows { header, column, test, value, keep, ignore_case } => {
            check_column(&rows, *column)?;
            if *test != TextTest::IsEmpty && value.is_empty() {
                return Err("Type the text to look for.".into());
            }
            let (head, body) = split_header(rows, *header);
            let before = body.len();
            let body: Rows = body.into_iter().filter(|row| matches_test(cell(row, *column), *test, value, *ignore_case) == *keep).collect();
            let changed = before - body.len();
            Ok((join_header(head, body), summary(changed, "No rows to remove", |n| format!("Removed {}", plural(n, "row", "rows")))))
        }
        TableOp::SplitColumn { header, column, delimiter } => {
            check_column(&rows, *column)?;
            if delimiter.is_empty() {
                return Err("Type the character to split on.".into());
            }
            let (head, body) = split_header(rows, *header);
            let parts = body.iter().map(|row| cell(row, *column).split(delimiter.as_str()).count()).max().unwrap_or(1);
            let changed = body.iter().filter(|row| cell(row, *column).contains(delimiter.as_str())).count();
            if parts < 2 {
                return Ok((join_header(head, body), summary(0, "No values to split", |_| String::new())));
            }
            let spread = |mut row: Vec<String>, values: Vec<String>| {
                if row.len() <= *column {
                    row.resize(*column + 1, String::new());
                }
                row.splice(*column..=*column, values);
                row
            };
            let head = head.map(|row| {
                let name = cell(&row, *column).trim().to_string();
                let names = (1..=parts).map(|n| if name.is_empty() { format!("Part {n}") } else { format!("{name} {n}") }).collect();
                spread(row, names)
            });
            let body = body
                .into_iter()
                .map(|row| {
                    let mut values: Vec<String> = cell(&row, *column).split(delimiter.as_str()).map(|part| part.trim().to_string()).collect();
                    values.resize(parts, String::new());
                    spread(row, values)
                })
                .collect();
            Ok((join_header(head, body), summary(changed, "No values to split", |n| format!("Split {} into {parts} columns", plural(n, "value", "values")))))
        }
        TableOp::JoinColumns { header, columns, separator } => {
            let mut columns = columns.clone();
            columns.sort_unstable();
            columns.dedup();
            if columns.len() < 2 {
                return Err("Choose at least two columns to join.".into());
            }
            for column in &columns {
                check_column(&rows, *column)?;
            }
            let first = columns[0];
            let (head, body) = split_header(rows, *header);
            let join = |row: Vec<String>| {
                let joined: Vec<&str> = columns.iter().map(|column| cell(&row, *column).trim()).filter(|value| !value.is_empty()).collect();
                let joined = joined.join(separator);
                let mut out = Vec::with_capacity(row.len());
                for (index, value) in row.into_iter().enumerate() {
                    if index == first {
                        out.push(joined.clone());
                    } else if !columns.contains(&index) {
                        out.push(value);
                    }
                }
                if out.len() <= first {
                    out.resize(first, String::new());
                    out.push(joined);
                }
                out
            };
            let changed = body.len();
            let head = head.map(join);
            let body = body.into_iter().map(join).collect();
            Ok((join_header(head, body), summary(changed, "No rows to join", |_| format!("Joined {} columns", columns.len()))))
        }
        TableOp::Transpose => {
            let columns = width(&rows);
            if rows.is_empty() || columns == 0 {
                return Ok((rows, summary(0, "Nothing to transpose", |_| String::new())));
            }
            let transposed: Rows = (0..columns).map(|column| rows.iter().map(|row| cell(row, column).to_string()).collect()).collect();
            let message = format!("Turned {} into {}", plural(rows.len(), "row", "rows"), plural(transposed.len(), "row", "rows"));
            Ok((transposed, Summary { changed: columns.max(1), message }))
        }
        TableOp::MoveColumn { from, to } => {
            check_column(&rows, *from)?;
            let count = width(&rows);
            let to = (*to).min(count - 1);
            if *from == to {
                return Ok((rows, summary(0, "The column is already there", |_| String::new())));
            }
            let rows = rows
                .into_iter()
                .map(|mut row| {
                    row.resize(count, String::new());
                    let value = row.remove(*from);
                    row.insert(to, value);
                    row
                })
                .collect();
            Ok((rows, Summary { changed: 1, message: "Moved 1 column".into() }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table(rows: &[&[&str]]) -> Rows {
        rows.iter().map(|row| row.iter().map(|cell| cell.to_string()).collect()).collect()
    }

    fn run(rows: &[&[&str]], json: &str) -> (Rows, Summary) {
        let op: TableOp = serde_json::from_str(json).expect("op");
        transform_rows(table(rows), &op).expect("transform")
    }

    #[test]
    fn removes_duplicates_keeping_the_first() {
        let rows: &[&[&str]] = &[&["Name", "City"], &["Ann", "Oslo"], &["ann", "Oslo"], &["Ann", "Oslo"], &["Bo", "Oslo"]];
        let (out, summary) = run(rows, r#"{"kind":"remove-duplicate-rows"}"#);
        assert_eq!(out.len(), 4);
        assert_eq!(summary.message, "Removed 1 duplicate row");
        let (out, _) = run(rows, r#"{"kind":"remove-duplicate-rows","ignore_case":true}"#);
        assert_eq!(out, table(&[&["Name", "City"], &["Ann", "Oslo"], &["Bo", "Oslo"]]));
        let (out, summary) = run(rows, r#"{"kind":"remove-duplicate-rows","columns":[1]}"#);
        assert_eq!(out, table(&[&["Name", "City"], &["Ann", "Oslo"]]));
        assert_eq!(summary.changed, 3);
    }

    #[test]
    fn removes_empty_columns_and_evens_out_rows() {
        let (out, summary) = run(&[&["A", "B", "C"], &["1", "", "3"], &["4", " "]], r#"{"kind":"remove-empty-columns"}"#);
        assert_eq!(out, table(&[&["A", "C"], &["1", "3"], &["4"]]));
        assert_eq!(summary.message, "Removed 1 empty column");
        let (out, summary) = run(&[&["A", "B", "C"], &["1"], &["1", "2", "3", "4"]], r#"{"kind":"even-out-rows"}"#);
        assert_eq!(out[1], vec!["1", "", ""]);
        assert_eq!(out[2].len(), 4);
        assert_eq!(summary.message, "Padded 1 short row; 1 row is longer than the first row");
    }

    #[test]
    fn changes_case_below_the_header() {
        let (out, summary) = run(&[&["name"], &["ann lee"], &["O'NEIL-SMITH"]], r#"{"kind":"change-case","column":0,"case":"title"}"#);
        assert_eq!(out, table(&[&["name"], &["Ann Lee"], &["O'neil-Smith"]]));
        assert_eq!(summary.changed, 2);
    }

    #[test]
    fn sorts_numbers_dates_and_text_with_empty_cells_last() {
        let (out, _) = run(&[&["n"], &["10"], &[""], &["9"], &["1,200"], &["-3"]], r#"{"kind":"sort-rows","keys":[{"column":0}]}"#);
        assert_eq!(out.iter().map(|row| row[0].as_str()).collect::<Vec<_>>(), ["n", "-3", "9", "10", "1,200", ""]);
        let (out, _) = run(&[&["d"], &["13/01/2024"], &["02/03/2023"], &["01/02/2024"]], r#"{"kind":"sort-rows","keys":[{"column":0,"descending":true}]}"#);
        assert_eq!(out.iter().map(|row| row[0].as_str()).collect::<Vec<_>>(), ["d", "01/02/2024", "13/01/2024", "02/03/2023"]);
        let (out, _) = run(&[&["d"], &["2024-01-10"], &["2023-12-31T10:00"], &["2024-01-02"]], r#"{"kind":"sort-rows","keys":[{"column":0}]}"#);
        assert_eq!(out[1][0], "2023-12-31T10:00");
        let rows: &[&[&str]] = &[&["k", "v"], &["b", "2"], &["a", "file10"], &["a", "file2"], &["B", "1"]];
        let (out, summary) = run(rows, r#"{"kind":"sort-rows","keys":[{"column":0},{"column":1}]}"#);
        assert_eq!(out, table(&[&["k", "v"], &["a", "file2"], &["a", "file10"], &["B", "1"], &["b", "2"]]));
        assert_eq!(summary.changed, 3);
    }

    #[test]
    fn filters_rows() {
        let rows: &[&[&str]] = &[&["City"], &["Oslo"], &["Bergen"], &[""], &["oslo east"]];
        let (out, summary) = run(rows, r#"{"kind":"filter-rows","column":0,"test":"contains","value":"OSLO"}"#);
        assert_eq!(out, table(&[&["City"], &["Oslo"], &["oslo east"]]));
        assert_eq!(summary.message, "Removed 2 rows");
        let (out, _) = run(rows, r#"{"kind":"filter-rows","column":0,"test":"is-empty","keep":false}"#);
        assert_eq!(out.len(), 4);
        let (out, _) = run(rows, r#"{"kind":"filter-rows","column":0,"test":"equals","value":"oslo","ignore_case":false}"#);
        assert_eq!(out.len(), 1);
    }

    #[test]
    fn splits_and_joins_columns() {
        let rows: &[&[&str]] = &[&["Name", "Age"], &["Ann Lee", "30"], &["Bo", "4"], &["Cy de Vries", "5"]];
        let (out, summary) = run(rows, r#"{"kind":"split-column","column":0,"delimiter":" "}"#);
        assert_eq!(out[0], vec!["Name 1", "Name 2", "Name 3", "Age"]);
        assert_eq!(out[2], vec!["Bo", "", "", "4"]);
        assert_eq!(summary.message, "Split 2 values into 3 columns");
        let (joined, _) = transform_rows(out, &serde_json::from_str(r#"{"kind":"join-columns","columns":[0,1,2],"separator":" "}"#).unwrap()).unwrap();
        assert_eq!(joined[0], vec!["Name 1 Name 2 Name 3", "Age"]);
        assert_eq!(joined[1], vec!["Ann Lee", "30"]);
        assert_eq!(joined[2], vec!["Bo", "4"]);
    }

    #[test]
    fn transposes_and_moves_columns() {
        let (out, _) = run(&[&["a", "b", "c"], &["1", "2"]], r#"{"kind":"transpose"}"#);
        assert_eq!(out, table(&[&["a", "1"], &["b", "2"], &["c", ""]]));
        let (out, _) = run(&[&["a", "b", "c"], &["1", "2", "3"]], r#"{"kind":"move-column","from":0,"to":2}"#);
        assert_eq!(out, table(&[&["b", "c", "a"], &["2", "3", "1"]]));
    }

    #[test]
    fn rejects_columns_outside_the_sheet() {
        let op: TableOp = serde_json::from_str(r#"{"kind":"change-case","column":5,"case":"upper"}"#).unwrap();
        assert!(transform_rows(table(&[&["a"]]), &op).is_err());
    }
}
