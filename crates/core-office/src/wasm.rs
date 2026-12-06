use crate::read_document_text;
use wasm_bindgen::prelude::*;

fn error(message: String) -> JsValue {
    JsValue::from_str(&message)
}

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = readDocumentText)]
pub fn read_document_text_js(bytes: &[u8], extension: &str) -> Result<String, JsValue> {
    read_document_text(bytes, extension).map_err(error)
}
