use crate::{TextOp, decode_text_bytes, transform_text};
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

/// Run a text transform; `op_json` is a `TextOp`. Returns `{ "text", "summary" }` as JSON.
#[wasm_bindgen(js_name = transformText)]
pub fn transform_text_js(text: &str, op_json: &str) -> Result<String, JsValue> {
    let op: TextOp = serde_json::from_str(op_json).map_err(|_| error("That transform is not supported.".into()))?;
    let (text, summary) = transform_text(text, &op).map_err(error)?;
    serde_json::to_string(&serde_json::json!({ "text": text, "summary": summary }))
        .map_err(|_| error("The result could not be prepared.".into()))
}
