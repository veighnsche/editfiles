use crate::{read_table, rows_for_export};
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
