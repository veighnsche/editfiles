use crate::{
    TransformSpec, inspect, parse_format, strip_metadata, strip_metadata_report, transform,
};
use wasm_bindgen::prelude::*;

fn error(message: String) -> JsValue {
    JsValue::from_str(&message)
}

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = inspectImage)]
pub fn inspect_image_js(bytes: &[u8], extension: &str) -> Result<String, JsValue> {
    let info = inspect(bytes, extension).map_err(error)?;
    serde_json::to_string(&info).map_err(|_| error("The image could not be inspected.".into()))
}

#[wasm_bindgen(js_name = transformImage)]
pub fn transform_image_js(
    bytes: &[u8],
    extension: &str,
    spec: &str,
    format: Option<String>,
    quality: u8,
) -> Result<Vec<u8>, JsValue> {
    let spec: TransformSpec =
        serde_json::from_str(spec).map_err(|_| error("The image operation is invalid.".into()))?;
    let output_format = match format {
        Some(format) => Some(
            parse_format(&format)
                .ok_or_else(|| error("That output format is not supported.".into()))?,
        ),
        None => None,
    };
    transform(bytes, extension, &spec, output_format, quality).map_err(error)
}

#[wasm_bindgen(js_name = stripImageMetadata)]
pub fn strip_image_metadata_js(bytes: &[u8], extension: &str) -> Result<Vec<u8>, JsValue> {
    strip_metadata(bytes, extension).map_err(error)
}

/// What `stripImageMetadata` would remove, comma separated ("exif,xmp"); empty when nothing.
#[wasm_bindgen(js_name = imageMetadataKinds)]
pub fn image_metadata_kinds_js(bytes: &[u8], extension: &str) -> Result<String, JsValue> {
    strip_metadata_report(bytes, extension)
        .map(|(_, removed)| removed.join(","))
        .map_err(error)
}

#[wasm_bindgen(js_name = compressPng)]
pub fn compress_png_js(bytes: &[u8], extension: &str, quality: u8) -> Result<Vec<u8>, JsValue> {
    crate::compress_png(bytes, extension, quality).map_err(error)
}
