use crate::{qr_png, qr_svg};
use wasm_bindgen::prelude::*;

fn error(message: String) -> JsValue {
    JsValue::from_str(&message)
}

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = generateQrPng)]
pub fn generate_qr_png(text: &str, size: u32) -> Result<Vec<u8>, JsValue> {
    qr_png(text, size).map_err(error)
}

#[wasm_bindgen(js_name = generateQrSvg)]
pub fn generate_qr_svg(text: &str, size: u32) -> Result<String, JsValue> {
    qr_svg(text, size).map_err(error)
}
