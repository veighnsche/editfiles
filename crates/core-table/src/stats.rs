//! Column stats for the Inspect panel (docs/REDESIGN.md 9.3 "Inspect").

use crate::transform::{ColumnKind, DayOrder, cell, column_kind, natural_cmp, parse_date, parse_number, width};
use crate::write::column_names;
use serde::Serialize;
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ColumnStats {
    pub name: String,
    /// Cells with a value.
    pub count: usize,
    pub empty: usize,
    pub unique: usize,
    /// "number", "date", "text", "mixed" (numbers and text) or "empty".
    pub kind: &'static str,
    /// Smallest and largest value, as written in the sheet.
    pub min: Option<String>,
    pub max: Option<String>,
    /// Numbers only.
    pub sum: Option<f64>,
    pub average: Option<f64>,
}

/// A number written with a decimal comma: "1.234,5", "-3,25", "12".
fn parse_decimal_comma(value: &str) -> Option<f64> {
    let text = value.trim();
    if text.contains(',') && text.matches(',').count() > 1 {
        return None;
    }
    let plain: String = text.chars().filter(|ch| *ch != '.' && *ch != ' ').map(|ch| if ch == ',' { '.' } else { ch }).collect();
    parse_number(&plain)
}

/// Stats for every column. `decimal_comma` follows the file's own convention: a sheet with
/// semicolons between values writes "3,5" for three and a half.
pub fn column_stats(rows: &[Vec<String>], header: bool, decimal_comma: bool) -> Vec<ColumnStats> {
    let names = column_names(rows, header);
    let body = if header && !rows.is_empty() { &rows[1..] } else { rows };
    let number = |value: &str| if decimal_comma { parse_decimal_comma(value) } else { parse_number(value) };
    (0..width(rows))
        .map(|column| {
            let values: Vec<&str> = body.iter().map(|row| cell(row, column).trim()).filter(|value| !value.is_empty()).collect();
            let empty = body.len() - values.len();
            let unique = values.iter().collect::<HashSet<_>>().len();
            let numbers: Vec<(f64, &str)> = values.iter().filter_map(|value| number(value).map(|n| (n, *value))).collect();
            let mut stats = ColumnStats {
                name: names[column].clone(),
                count: values.len(),
                empty,
                unique,
                kind: "empty",
                min: None,
                max: None,
                sum: None,
                average: None,
            };
            if values.is_empty() {
                return stats;
            }
            let extremes = |keyed: &[(f64, &str)]| {
                let min = keyed.iter().min_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, text)| text.to_string());
                let max = keyed.iter().max_by(|a, b| a.0.total_cmp(&b.0)).map(|(_, text)| text.to_string());
                (min, max)
            };
            if numbers.len() == values.len() {
                let sum: f64 = numbers.iter().map(|(n, _)| n).sum();
                (stats.min, stats.max) = extremes(&numbers);
                stats.kind = "number";
                stats.sum = Some(sum);
                stats.average = Some(sum / numbers.len() as f64);
            } else if let ColumnKind::Date(order) = column_kind(body, column) {
                let order: DayOrder = order;
                let dates: Vec<(f64, &str)> = values.iter().filter_map(|value| parse_date(value, order).map(|n| (n, *value))).collect();
                (stats.min, stats.max) = extremes(&dates);
                stats.kind = "date";
            } else {
                stats.kind = if numbers.is_empty() { "text" } else { "mixed" };
                let mut sorted = values.clone();
                sorted.sort_by(|a, b| natural_cmp(a, b));
                stats.min = sorted.first().map(|value| value.to_string());
                stats.max = sorted.last().map(|value| value.to_string());
            }
            stats
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table(rows: &[&[&str]]) -> Vec<Vec<String>> {
        rows.iter().map(|row| row.iter().map(|cell| cell.to_string()).collect()).collect()
    }

    #[test]
    fn describes_each_column() {
        let rows = table(&[&["n", "d", "t", "m"], &["10", "2024-01-05", "b", "1"], &["2.5", "2023-12-31", "a", "x"], &["", "", "a", ""]]);
        let stats = column_stats(&rows, true, false);
        assert_eq!(stats[0].kind, "number");
        assert_eq!((stats[0].count, stats[0].empty), (2, 1));
        assert_eq!(stats[0].sum, Some(12.5));
        assert_eq!(stats[0].min.as_deref(), Some("2.5"));
        assert_eq!(stats[1].kind, "date");
        assert_eq!(stats[1].max.as_deref(), Some("2024-01-05"));
        assert_eq!((stats[2].kind, stats[2].unique), ("text", 2));
        assert_eq!(stats[3].kind, "mixed");
    }

    #[test]
    fn reads_decimal_commas() {
        let rows = table(&[&["v"], &["1.234,5"], &["0,5"]]);
        let stats = column_stats(&rows, true, true);
        assert_eq!(stats[0].sum, Some(1235.0));
        assert_eq!(stats[0].average, Some(617.5));
    }
}
