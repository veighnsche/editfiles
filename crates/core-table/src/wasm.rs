use crate::{TableOp, current_rows, preview_rows, read_table, rows_for_export, transform_rows, transform_sheet};
use wasm_bindgen::prelude::*;

fn error(message: String) -> JsValue {
    JsValue::from_str(&message)
}

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = readTable)]
pub fn read_table_js(bytes: &[u8], extension: &str) -> Result<String, JsValue> {
    let table = read_table(bytes, extension).map_err(error)?;
    serde_json::to_string(&table)
        .map_err(|_| error("The table preview could not be prepared.".into()))
}

#[wasm_bindgen(js_name = rowsForExport)]
pub fn rows_for_export_js(
    bytes: &[u8],
    extension: &str,
    sheet: usize,
    edited_json: &str,
) -> Result<String, JsValue> {
    let edited: Vec<Vec<String>> = serde_json::from_str(edited_json)
        .map_err(|_| error("The edited sheet could not be read.".into()))?;
    let rows = rows_for_export(bytes, extension, sheet, &edited).map_err(error)?;
    serde_json::to_string(&rows).map_err(|_| error("The export could not be prepared.".into()))
}

fn parse_rows(json: &str) -> Result<Vec<Vec<String>>, JsValue> {
    serde_json::from_str(json).map_err(|_| error("The edited sheet could not be read.".into()))
}

fn parse_base(json: &str) -> Result<Option<Vec<Vec<String>>>, JsValue> {
    if json.is_empty() { Ok(None) } else { parse_rows(json).map(Some) }
}

/// The whole sheet as it stands: the edited preview merged with `base_json` (the full rows
/// of an earlier transform, or "" for the source file).
#[wasm_bindgen(js_name = currentRows)]
pub fn current_rows_js(
    bytes: &[u8],
    extension: &str,
    sheet: usize,
    base_json: &str,
    edited_json: &str,
) -> Result<String, JsValue> {
    let rows = current_rows(bytes, extension, sheet, parse_base(base_json)?, &parse_rows(edited_json)?).map_err(error)?;
    serde_json::to_string(&rows).map_err(|_| error("The export could not be prepared.".into()))
}

/// Run a transform on a whole sheet. Returns `{ rows, truncated, summary, full }` as JSON,
/// where `full` is null unless the preview leaves part of the result out.
#[wasm_bindgen(js_name = transformSheet)]
pub fn transform_sheet_js(
    bytes: &[u8],
    extension: &str,
    sheet: usize,
    base_json: &str,
    edited_json: &str,
    op_json: &str,
) -> Result<String, JsValue> {
    let op: TableOp = serde_json::from_str(op_json).map_err(|_| error("That transform is not supported.".into()))?;
    let (result, full) =
        transform_sheet(bytes, extension, sheet, parse_base(base_json)?, &parse_rows(edited_json)?, &op).map_err(error)?;
    serde_json::to_string(&serde_json::json!({
        "rows": result.rows,
        "truncated": result.truncated,
        "summary": result.summary,
        "full": full,
    }))
    .map_err(|_| error("The result could not be prepared.".into()))
}

/// Run a transform on rows that are the whole sheet (it was loaded in full). Returns
/// `{ rows, truncated, summary, full }` like `transformSheet`.
#[wasm_bindgen(js_name = transformRows)]
pub fn transform_rows_js(rows_json: &str, op_json: &str) -> Result<String, JsValue> {
    let op: TableOp = serde_json::from_str(op_json).map_err(|_| error("That transform is not supported.".into()))?;
    let (full, summary) = transform_rows(parse_rows(rows_json)?, &op).map_err(error)?;
    let (rows, truncated) = preview_rows(&full);
    serde_json::to_string(&serde_json::json!({
        "rows": rows,
        "truncated": truncated,
        "summary": summary,
        "full": if truncated { Some(full) } else { None },
    }))
    .map_err(|_| error("The result could not be prepared.".into()))
}
