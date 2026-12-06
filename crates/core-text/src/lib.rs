//! Byte-oriented text decoding shared by the native app and the web build.

#[cfg(target_arch = "wasm32")]
mod wasm;

pub fn decode_text_bytes(bytes: &[u8]) -> Result<String, String> {
    if let Some((encoding, bom_len)) = encoding_rs::Encoding::for_bom(bytes) {
        let (decoded, _, _) = encoding.decode(&bytes[bom_len..]);
        return Ok(decoded.into_owned());
    }
    if bytes.iter().take(8192).any(|byte| *byte == 0) {
        return Err("This looks like a binary file, not text.".into());
    }
    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return Ok(utf8.to_string());
    }
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(bytes, true);
    let encoding = detector.guess(None, true);
    let (decoded, _, _) = encoding.decode(bytes);
    Ok(decoded.into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf8() {
        assert_eq!(decode_text_bytes("Hello".as_bytes()).expect("utf8"), "Hello");
    }

    #[test]
    fn decodes_utf16_with_bom() {
        let bytes = [0xFF, 0xFE, b'H', 0x00, b'i', 0x00];
        assert_eq!(decode_text_bytes(&bytes).expect("utf16"), "Hi");
    }

    #[test]
    fn decodes_windows_1252() {
        let bytes = b"caf\xe9";
        assert_eq!(decode_text_bytes(bytes).expect("cp1252"), "café");
    }

    #[test]
    fn rejects_binary() {
        assert!(decode_text_bytes(&[0, 1, 2, 3]).is_err());
    }
}
