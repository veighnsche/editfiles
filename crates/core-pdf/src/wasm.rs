use crate::{compress_pdf, extract_pdf_pages, merge_pdfs, page_count, rotate_pdf_pages, split_pdf};
use wasm_bindgen::prelude::*;

fn error(message: String) -> JsValue {
    JsValue::from_str(&message)
}

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = pdfPageCount)]
pub fn pdf_page_count(bytes: &[u8]) -> Result<usize, JsValue> {
    page_count(bytes).map_err(error)
}

#[wasm_bindgen(js_name = extractPdfPages)]
pub fn extract_pdf_pages_js(bytes: &[u8], pages: Vec<u32>) -> Result<Vec<u8>, JsValue> {
    extract_pdf_pages(bytes, &pages).map_err(error)
}

#[wasm_bindgen(js_name = rotatePdfPages)]
pub fn rotate_pdf_pages_js(
    bytes: &[u8],
    pages: Vec<u32>,
    degrees: i64,
) -> Result<Vec<u8>, JsValue> {
    rotate_pdf_pages(bytes, &pages, degrees).map_err(error)
}

#[wasm_bindgen(js_name = compressPdf)]
pub fn compress_pdf_js(bytes: &[u8]) -> Result<Vec<u8>, JsValue> {
    compress_pdf(bytes).map_err(error)
}

#[wasm_bindgen(js_name = mergePdfs)]
pub fn merge_pdfs_js(sources: js_sys::Array) -> Result<Vec<u8>, JsValue> {
    let mut documents = Vec::with_capacity(sources.length() as usize);
    for source in sources.iter() {
        documents.push(js_sys::Uint8Array::new(&source).to_vec());
    }
    merge_pdfs(&documents)
        .map(|(bytes, _)| bytes)
        .map_err(error)
}

#[wasm_bindgen(js_name = splitPdf)]
pub fn split_pdf_js(bytes: &[u8]) -> Result<js_sys::Array, JsValue> {
    let pages = split_pdf(bytes).map_err(error)?;
    let output = js_sys::Array::new();
    for page in pages {
        output.push(&js_sys::Uint8Array::from(page.as_slice()));
    }
    Ok(output)
}
