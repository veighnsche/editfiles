//! QR generation shared by the native app and the web build.

#[cfg(target_arch = "wasm32")]
mod wasm;

const MAX_TEXT: usize = 4096;

fn validate(text: &str, size: u32) -> Result<u32, String> {
    if text.trim().is_empty() {
        return Err("Type something to encode first.".into());
    }
    if text.len() > MAX_TEXT {
        return Err("The QR text is limited to 4 KB.".into());
    }
    Ok(size.clamp(128, 2048))
}

pub fn qr_svg(text: &str, size: u32) -> Result<String, String> {
    let size = validate(text, size)?;
    let code = qrcode::QrCode::new(text.as_bytes())
        .map_err(|_| "This text is too long for a QR code.".to_string())?;
    Ok(code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(size, size)
        .quiet_zone(true)
        .build())
}

pub fn qr_png(text: &str, size: u32) -> Result<Vec<u8>, String> {
    let size = validate(text, size)?;
    let code = qrcode::QrCode::new(text.as_bytes())
        .map_err(|_| "This text is too long for a QR code.".to_string())?;
    let image = code
        .render::<image::Luma<u8>>()
        .min_dimensions(size, size)
        .quiet_zone(true)
        .build();
    let mut output = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut output, image::ImageFormat::Png)
        .map_err(|_| "The QR image could not be written.".to_string())?;
    Ok(output.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_png_and_svg() {
        let png = qr_png("https://example.com", 512).expect("png");
        assert_eq!(&png[..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
        let svg = qr_svg("https://example.com", 512).expect("svg");
        assert!(svg.contains("<svg"));
        assert!(qr_png("", 512).is_err());
    }
}
