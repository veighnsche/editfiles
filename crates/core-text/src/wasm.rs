use crate::decode_text_bytes;
use wasm_bindgen::prelude::*;

fn error(message: String) -> JsValue {
    JsValue::from_str(&message)
}

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = decodeTextBytes)]
pub fn decode_text_js(bytes: &[u8]) -> Result<String, JsValue> {
    decode_text_bytes(bytes).map_err(error)
}
