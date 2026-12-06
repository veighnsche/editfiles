use crate::read_table;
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
