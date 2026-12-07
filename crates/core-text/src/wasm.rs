use crate::{DataFormat, TextOp, decode_text_bytes, transform_text};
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

fn format_of(name: &str) -> Result<DataFormat, JsValue> {
    serde_json::from_value(serde_json::Value::String(name.into())).map_err(|_| error("That format is not supported.".into()))
}

/// The first problem in `text` as `{ message, line, column }` JSON, or "null" when it is valid.
#[wasm_bindgen(js_name = validateText)]
pub fn validate_text_js(text: &str, format: &str) -> Result<String, JsValue> {
    serde_json::to_string(&crate::validate(text, format_of(format)?)).map_err(|_| error("The result could not be prepared.".into()))
}

/// Convert JSON, NDJSON, YAML or Markdown to another format (see structured::convert).
#[wasm_bindgen(js_name = convertStructured)]
pub fn convert_structured_js(text: &str, from: &str, to: &str, title: &str) -> Result<String, JsValue> {
    crate::convert_structured(text, format_of(from)?, format_of(to)?, title).map_err(error)
}

/// The Markdown preview: HTML for the body, with raw HTML shown as text and no web images.
#[wasm_bindgen(js_name = markdownHtml)]
pub fn markdown_html_js(text: &str) -> String {
    crate::markdown::html_fragment(text)
}

/// Markdown as Typst markup, for the PDF template.
#[wasm_bindgen(js_name = markdownTypst)]
pub fn markdown_typst_js(text: &str) -> String {
    crate::markdown::typst(text)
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

#[wasm_bindgen(js_name = batchText)]
pub fn batch_text_js(bytes: &[u8], extension: &str, op: &str) -> Result<BatchFile, JsValue> {
    let op: crate::batch::TextBatchOp = serde_json::from_value(serde_json::Value::String(op.to_string()))
        .map_err(|_| error("That batch change is not supported.".into()))?;
    let output = crate::batch::batch_text(bytes, extension, op).map_err(error)?;
    let meta = serde_json::to_string(&output).map_err(|err| error(err.to_string()))?;
    Ok(BatchFile { bytes: output.bytes, meta })
}
