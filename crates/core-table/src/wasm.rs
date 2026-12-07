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

fn parse_options(json: &str) -> Result<crate::WriteOptions, JsValue> {
    serde_json::from_str(json).map_err(|_| error("The conversion settings could not be read.".into()))
}

/// Write one whole sheet in `format` ("csv", "json", "xlsx", …). Returns the file's bytes.
#[wasm_bindgen(js_name = writeRows)]
pub fn write_rows_js(rows_json: &str, format: &str, options_json: &str) -> Result<Vec<u8>, JsValue> {
    let format: crate::TableFormat = serde_json::from_value(serde_json::Value::String(format.into()))
        .map_err(|_| error("That format is not supported.".into()))?;
    crate::write_rows(&parse_rows(rows_json)?, format, &parse_options(options_json)?).map_err(error)
}

/// Write every sheet into one XLSX workbook. `sheets_json` is `[[name, rows], …]`.
#[wasm_bindgen(js_name = writeWorkbook)]
pub fn write_workbook_js(sheets_json: &str, options_json: &str) -> Result<Vec<u8>, JsValue> {
    let sheets: Vec<(String, Vec<Vec<String>>)> =
        serde_json::from_str(sheets_json).map_err(|_| error("The sheets could not be read.".into()))?;
    crate::write_workbook(&sheets, &parse_options(options_json)?).map_err(error)
}

/// The JSON the Typst table template reads, for Convert to PDF.
#[wasm_bindgen(js_name = typstTableData)]
pub fn typst_table_data_js(rows_json: &str, options_json: &str) -> Result<String, JsValue> {
    crate::typst_table_data(&parse_rows(rows_json)?, &parse_options(options_json)?).map_err(error)
}

/// Stats for each column of a whole sheet, as JSON.
#[wasm_bindgen(js_name = columnStats)]
pub fn column_stats_js(rows_json: &str, header: bool, decimal_comma: bool) -> Result<String, JsValue> {
    serde_json::to_string(&crate::column_stats(&parse_rows(rows_json)?, header, decimal_comma))
        .map_err(|_| error("The column stats could not be prepared.".into()))
}

/// The first sheet of another file, every row, as JSON. For Append and Merge.
#[wasm_bindgen(js_name = readFirstSheet)]
pub fn read_first_sheet_js(bytes: &[u8], extension: &str) -> Result<String, JsValue> {
    let rows = crate::read_first_sheet(bytes, extension).map_err(error)?;
    serde_json::to_string(&rows).map_err(|_| error("The file could not be read.".into()))
}

/// Run a Combine job. `others_json` is `[{ name, rows }]`. With `preview_rows` above 0 it
/// returns a CombinePreview; with 0, every output as `[fileName, rows]` for writeRows.
#[wasm_bindgen(js_name = combineTables)]
pub fn combine_tables_js(
    current_json: &str,
    name: &str,
    header: bool,
    others_json: &str,
    op_json: &str,
    preview_rows: usize,
) -> Result<String, JsValue> {
    let others: Vec<crate::OtherTable> =
        serde_json::from_str(others_json).map_err(|_| error("The other files could not be read.".into()))?;
    let op: crate::CombineOp = serde_json::from_str(op_json).map_err(|_| error("That job is not supported.".into()))?;
    let result = crate::combine(parse_rows(current_json)?, name, header, &others, &op).map_err(error)?;
    let json = if preview_rows > 0 {
        serde_json::to_string(&crate::combine_preview(&result, &op, name, header, preview_rows))
    } else {
        let names = crate::output_names(&result, &op, name);
        let files: Vec<(String, &Vec<Vec<String>>)> = names.into_iter().zip(result.outputs.iter().map(|(_, rows)| rows)).collect();
        serde_json::to_string(&files)
    };
    json.map_err(|_| error("The result could not be prepared.".into()))
}

/// One Batch output: `bytes` and `meta` (JSON: extension, changed, message).
#[wasm_bindgen]
pub struct BatchFile {
    bytes: Vec<u8>,
    meta: String,
}

#[wasm_bindgen]
impl BatchFile {
    #[wasm_bindgen(getter)]
    pub fn bytes(&self) -> Vec<u8> {
        self.bytes.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn meta(&self) -> String {
        self.meta.clone()
    }
}

#[wasm_bindgen(js_name = batchTable)]
pub fn batch_table_js(bytes: &[u8], extension: &str, op: &str) -> Result<BatchFile, JsValue> {
    let op: crate::batch::TableBatchOp = serde_json::from_value(serde_json::Value::String(op.to_string()))
        .map_err(|_| error("That batch change is not supported.".into()))?;
    let output = crate::batch::batch_table(bytes, extension, op).map_err(error)?;
    let meta = serde_json::to_string(&output).map_err(|err| error(err.to_string()))?;
    Ok(BatchFile { bytes: output.bytes, meta })
}
