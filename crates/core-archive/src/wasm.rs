use crate::{
    ArchiveFormat, ArchiveInput, ExtractLimits, ExtractSink, create_archive_bytes, detect_format,
    extract_archive, list_archive, list_archive_page,
};
use std::io::{Cursor, Read};
use wasm_bindgen::prelude::*;

fn error(message: String) -> JsValue {
    JsValue::from_str(&message)
}

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = archiveFormat)]
pub fn archive_format(name: &str) -> Option<String> {
    detect_format(name).map(|format| format.label().to_string())
}

#[wasm_bindgen(js_name = listArchive)]
pub fn list_archive_js(bytes: &[u8], name: &str) -> Result<String, JsValue> {
    let data = list_archive(Cursor::new(bytes), name).map_err(error)?;
    serde_json::to_string(&data)
        .map_err(|_| error("The archive list could not be prepared.".into()))
}

/// One page of a long listing. `offset` and `count` are entry indexes.
#[wasm_bindgen(js_name = listArchivePage)]
pub fn list_archive_page_js(
    bytes: &[u8],
    name: &str,
    offset: u32,
    count: u32,
) -> Result<String, JsValue> {
    let data =
        list_archive_page(Cursor::new(bytes), name, offset as usize, count as usize).map_err(error)?;
    serde_json::to_string(&data)
        .map_err(|_| error("The archive list could not be prepared.".into()))
}

struct JsSink<'a> {
    callback: &'a js_sys::Function,
}

impl ExtractSink for JsSink<'_> {
    fn directory(&mut self, name: &str) -> Result<(), String> {
        self.callback
            .call3(
                &JsValue::NULL,
                &JsValue::from_str(name),
                &js_sys::Uint8Array::new_with_length(0),
                &JsValue::TRUE,
            )
            .map(|_| ())
            .map_err(|_| "The browser could not receive an archive folder.".to_string())
    }

    fn file(&mut self, name: &str, reader: &mut dyn Read, limit: u64) -> Result<u64, String> {
        let mut bytes = Vec::new();
        let mut limited = reader.take(limit.saturating_add(1));
        limited
            .read_to_end(&mut bytes)
            .map_err(|_| "An archive entry could not be read.".to_string())?;
        if bytes.len() as u64 > limit {
            return Err("This archive exceeds the extraction size limit.".into());
        }
        let copied = bytes.len() as u64;
        let data = js_sys::Uint8Array::from(bytes.as_slice());
        self.callback
            .call3(
                &JsValue::NULL,
                &JsValue::from_str(name),
                &data,
                &JsValue::FALSE,
            )
            .map_err(|_| "The browser could not receive an archive entry.".to_string())?;
        Ok(copied)
    }
}

#[wasm_bindgen(js_name = extractArchive)]
pub fn extract_archive_js(
    bytes: &[u8],
    name: &str,
    max_files: u32,
    max_bytes: f64,
    on_entry: &js_sys::Function,
) -> Result<String, JsValue> {
    if !max_bytes.is_finite() || max_bytes <= 0.0 {
        return Err(error("The extraction limit is invalid.".into()));
    }
    let limits = ExtractLimits {
        max_files: max_files as usize,
        max_bytes: max_bytes as u64,
    };
    let mut sink = JsSink { callback: on_entry };
    let summary = extract_archive(Cursor::new(bytes), name, limits, &mut sink).map_err(error)?;
    serde_json::to_string(&summary)
        .map_err(|_| error("The extraction summary could not be prepared.".into()))
}

#[wasm_bindgen(js_name = createArchive)]
pub fn create_archive_js(format: &str, entries: js_sys::Array) -> Result<Vec<u8>, JsValue> {
    let format = match format {
        "zip" => ArchiveFormat::Zip,
        "7z" => ArchiveFormat::SevenZ,
        "tar" => ArchiveFormat::Tar,
        "tgz" => ArchiveFormat::TarGz,
        "gz" => ArchiveFormat::Gz,
        _ => return Err(error("This archive format cannot be created.".into())),
    };
    let mut sources = Vec::with_capacity(entries.length() as usize);
    for item in entries.iter() {
        let object = item
            .dyn_into::<js_sys::Object>()
            .map_err(|_| error("An archive entry is invalid.".into()))?;
        let name = js_sys::Reflect::get(&object, &JsValue::from_str("name"))
            .ok()
            .and_then(|value| value.as_string())
            .ok_or_else(|| error("An archive entry has no name.".into()))?;
        let is_dir = js_sys::Reflect::get(&object, &JsValue::from_str("dir"))
            .ok()
            .and_then(|value| value.as_bool())
            .unwrap_or(false);
        let bytes = js_sys::Reflect::get(&object, &JsValue::from_str("bytes"))
            .ok()
            .filter(|value| !value.is_undefined() && !value.is_null())
            .map(|value| js_sys::Uint8Array::new(&value).to_vec())
            .unwrap_or_default();
        sources.push(ArchiveInput {
            name,
            bytes,
            is_dir,
        });
    }
    create_archive_bytes(format, &sources).map_err(error)
}
