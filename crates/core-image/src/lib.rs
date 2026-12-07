//! Byte-oriented image inspection and transforms shared by native and web.
//!
//! The browser and desktop call the same code; only the file/storage plumbing
//! differs. SVG and HEIC decoding stay platform adapters because they depend on
//! system/browser codecs.

use image::{DynamicImage, GenericImageView, ImageEncoder, ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};
use std::io::Cursor;

pub const MAX_SIDE: u32 = 12_000;
pub const MAX_PIXELS: u64 = 40_000_000;

#[cfg(target_arch = "wasm32")]
mod wasm;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ImageInfo {
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub alpha: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TransformSpec {
    None,
    Resize {
        width: u32,
        height: u32,
        #[serde(default = "default_true")]
        preserve: bool,
    },
    Crop {
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    },
    Rotate {
        #[serde(default)]
        quarter_turns: u8,
        #[serde(default)]
        flip_horizontal: bool,
        #[serde(default)]
        flip_vertical: bool,
    },
}

fn default_true() -> bool {
    true
}

pub fn parse_format(extension: &str) -> Option<ImageFormat> {
    match extension
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => Some(ImageFormat::Jpeg),
        "png" => Some(ImageFormat::Png),
        "webp" => Some(ImageFormat::WebP),
        "avif" => Some(ImageFormat::Avif),
        "bmp" => Some(ImageFormat::Bmp),
        "tif" | "tiff" => Some(ImageFormat::Tiff),
        "gif" => Some(ImageFormat::Gif),
        "ico" => Some(ImageFormat::Ico),
        _ => None,
    }
}

pub fn format_label(format: ImageFormat) -> &'static str {
    match format {
        ImageFormat::Jpeg => "JPEG",
        ImageFormat::Png => "PNG",
        ImageFormat::WebP => "WebP",
        ImageFormat::Avif => "AVIF",
        ImageFormat::Bmp => "BMP",
        ImageFormat::Tiff => "TIFF",
        ImageFormat::Gif => "GIF",
        ImageFormat::Ico => "ICO",
        _ => "Image",
    }
}

pub fn format_extension(format: ImageFormat) -> &'static str {
    match format {
        ImageFormat::Jpeg => "jpg",
        ImageFormat::Png => "png",
        ImageFormat::WebP => "webp",
        ImageFormat::Avif => "avif",
        ImageFormat::Bmp => "bmp",
        ImageFormat::Tiff => "tiff",
        ImageFormat::Gif => "gif",
        ImageFormat::Ico => "ico",
        _ => "png",
    }
}

fn decode(bytes: &[u8], extension: &str) -> Result<DynamicImage, String> {
    if bytes.is_empty() {
        return Err("This image is empty.".into());
    }
    let format = parse_format(extension)
        .ok_or_else(|| "This image format is not supported yet.".to_string())?;
    let reader = ImageReader::with_format(Cursor::new(bytes), format);
    let image = reader
        .decode()
        .map_err(|_| "This image could not be decoded.".to_string())?;
    let (width, height) = image.dimensions();
    if width == 0
        || height == 0
        || width > MAX_SIDE
        || height > MAX_SIDE
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err("This image is larger than the 12,000 px / 40 megapixel limit.".into());
    }
    Ok(image)
}

pub fn inspect(bytes: &[u8], extension: &str) -> Result<ImageInfo, String> {
    let image = decode(bytes, extension)?;
    Ok(ImageInfo {
        format: format_label(parse_format(extension).unwrap()).into(),
        width: image.width(),
        height: image.height(),
        alpha: image.color().has_alpha(),
    })
}

fn resize(
    image: DynamicImage,
    width: u32,
    height: u32,
    preserve: bool,
) -> Result<DynamicImage, String> {
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE {
        return Err("Choose a size below 12,000 pixels per side.".into());
    }
    let (mut target_width, mut target_height) = (width, height);
    if preserve {
        let scale = (width as f64 / image.width() as f64)
            .min(height as f64 / image.height() as f64)
            .min(10.0);
        target_width = ((image.width() as f64 * scale).round() as u32).max(1);
        target_height = ((image.height() as f64 * scale).round() as u32).max(1);
    }
    if u64::from(target_width) * u64::from(target_height) > MAX_PIXELS {
        return Err("Choose a size below the 40 megapixel limit.".into());
    }
    Ok(image.resize_exact(
        target_width,
        target_height,
        image::imageops::FilterType::Lanczos3,
    ))
}

pub fn transform(
    bytes: &[u8],
    extension: &str,
    spec: &TransformSpec,
    output_format: Option<ImageFormat>,
    quality: u8,
) -> Result<Vec<u8>, String> {
    let mut image = decode(bytes, extension)?;
    match spec {
        TransformSpec::None => {}
        TransformSpec::Resize {
            width,
            height,
            preserve,
        } => image = resize(image, *width, *height, *preserve)?,
        TransformSpec::Crop {
            x,
            y,
            width,
            height,
        } => {
            if *width == 0
                || *height == 0
                || *x >= image.width()
                || *y >= image.height()
                || x.saturating_add(*width) > image.width()
                || y.saturating_add(*height) > image.height()
            {
                return Err("That crop rectangle is outside the image.".into());
            }
            image = image.crop_imm(*x, *y, *width, *height);
        }
        TransformSpec::Rotate {
            quarter_turns,
            flip_horizontal,
            flip_vertical,
        } => {
            image = match quarter_turns % 4 {
                1 => image.rotate90(),
                2 => image.rotate180(),
                3 => image.rotate270(),
                _ => image,
            };
            if *flip_horizontal {
                image = image.fliph();
            }
            if *flip_vertical {
                image = image.flipv();
            }
        }
    }

    let format = output_format
        .or_else(|| parse_format(extension))
        .ok_or_else(|| "That output format is not supported.".to_string())?;
    encode(image, format, quality)
}

/// Compress a PNG by reducing it to a palette (NeuQuant), keeping transparency. `quality`
/// picks the palette size: 80 and up keeps 256 colours, 55 and up 128, below that 64.
pub fn encode_png_palette(image: &DynamicImage, quality: u8) -> Result<Vec<u8>, String> {
    let rgba = image.to_rgba8();
    let (width, height) = rgba.dimensions();
    let colors = if quality >= 80 { 256 } else if quality >= 55 { 128 } else { 64 };
    let quant = color_quant::NeuQuant::new(10, colors, rgba.as_raw());
    let map = quant.color_map_rgba();
    let mut palette = Vec::with_capacity(colors * 3);
    let mut alpha = Vec::with_capacity(colors);
    for entry in map.chunks_exact(4) {
        palette.extend_from_slice(&entry[..3]);
        alpha.push(entry[3]);
    }
    let indices: Vec<u8> = rgba.pixels().map(|pixel| quant.index_of(&pixel.0) as u8).collect();
    let mut output = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut output, width, height);
        encoder.set_color(png::ColorType::Indexed);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::High);
        encoder.set_palette(palette);
        if alpha.iter().any(|value| *value < 255) {
            encoder.set_trns(alpha);
        }
        let mut writer = encoder.write_header().map_err(|_| "The PNG could not be compressed.".to_string())?;
        writer
            .write_image_data(&indices)
            .map_err(|_| "The PNG could not be compressed.".to_string())?;
    }
    Ok(output)
}

/// Compress tool for PNG: decode, then write a palette PNG at `quality`.
pub fn compress_png(bytes: &[u8], extension: &str, quality: u8) -> Result<Vec<u8>, String> {
    let image = decode(bytes, extension)?;
    encode_png_palette(&image, quality)
}

fn encode(image: DynamicImage, format: ImageFormat, quality: u8) -> Result<Vec<u8>, String> {
    let mut output = Cursor::new(Vec::new());
    match format {
        ImageFormat::Jpeg => {
            let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(
                &mut output,
                quality.clamp(1, 100),
            );
            encoder
                .encode_image(&image)
                .map_err(|_| "The JPEG could not be encoded.".to_string())?;
        }
        ImageFormat::Avif => {
            let encoder = image::codecs::avif::AvifEncoder::new_with_speed_quality(
                &mut output,
                6,
                quality.clamp(1, 100),
            );
            encoder
                .write_image(
                    image.as_bytes(),
                    image.width(),
                    image.height(),
                    image.color().into(),
                )
                .map_err(|_| "The AVIF could not be encoded.".to_string())?;
        }
        other => image
            .write_to(&mut output, other)
            .map_err(|_| "The image could not be encoded.".to_string())?,
    }
    Ok(output.into_inner())
}

/// Formats whose metadata can be removed without touching the pixels.
pub const METADATA_FORMATS: [&str; 5] = ["jpg", "jpeg", "png", "webp", "gif"];

pub fn strip_metadata(bytes: &[u8], extension: &str) -> Result<Vec<u8>, String> {
    strip_metadata_report(bytes, extension).map(|(output, _)| output)
}

/// Removes metadata without re-encoding and says what was removed. The kinds are, in order of
/// first appearance: "exif" (camera, date and location), "xmp", "iptc", "comment", "text",
/// "date" and "application" (other app data blocks). Colour profiles and pixels are kept.
pub fn strip_metadata_report(
    bytes: &[u8],
    extension: &str,
) -> Result<(Vec<u8>, Vec<&'static str>), String> {
    let ext = extension
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase();
    if !METADATA_FORMATS.contains(&ext.as_str()) {
        return Err("Metadata can be removed from JPEG, PNG, WebP and GIF files.".into());
    }
    let mut removed: Vec<&'static str> = Vec::new();
    let mut note = |kind: &'static str| {
        if !removed.contains(&kind) {
            removed.push(kind);
        }
    };
    let source = bytes.to_vec();
    let output = match ext.as_str() {
        "jpg" | "jpeg" => {
            use img_parts::ImageEXIF;
            let mut jpeg = img_parts::jpeg::Jpeg::from_bytes(source.into())
                .map_err(|_| "The JPEG could not be parsed.".to_string())?;
            let orientation = jpeg.exif().and_then(|exif| exif_orientation(&exif));
            jpeg.segments_mut().retain(|segment| {
                let contents = segment.contents();
                let kind = match segment.marker() {
                    0xE1 if contents.starts_with(b"Exif\0") => "exif",
                    0xE1 if contents.starts_with(b"http://ns.adobe.com/") => "xmp",
                    0xE1 => "application",
                    0xED => "iptc",
                    0xFE => "comment",
                    _ => return true,
                };
                note(kind);
                false
            });
            jpeg.set_exif(orientation.map(orientation_exif));
            let mut out = Vec::new();
            jpeg.encoder()
                .write_to(&mut out)
                .map_err(|_| "The JPEG could not be written.".to_string())?;
            out
        }
        "png" => {
            use img_parts::ImageEXIF;
            let mut png = img_parts::png::Png::from_bytes(source.into())
                .map_err(|_| "The PNG could not be parsed.".to_string())?;
            let orientation = png.exif().and_then(|exif| exif_orientation(&exif));
            png.chunks_mut().retain(|chunk| {
                let kind = match &chunk.kind() {
                    b"eXIf" => "exif",
                    b"iTXt" if chunk.contents().starts_with(b"XML:com.adobe.xmp\0") => "xmp",
                    b"tEXt" | b"iTXt" | b"zTXt" => "text",
                    b"tIME" => "date",
                    _ => return true,
                };
                note(kind);
                false
            });
            png.set_exif(orientation.map(orientation_exif));
            let mut out = Vec::new();
            png.encoder()
                .write_to(&mut out)
                .map_err(|_| "The PNG could not be written.".to_string())?;
            out
        }
        "webp" => {
            use img_parts::ImageEXIF;
            let mut webp = img_parts::webp::WebP::from_bytes(source.into())
                .map_err(|_| "The WebP could not be parsed.".to_string())?;
            let orientation = webp.exif().and_then(|exif| exif_orientation(&exif));
            if webp.chunks_by_id(*b"EXIF").next().is_some() {
                note("exif");
            }
            if webp.chunks_by_id(*b"XMP ").next().is_some() {
                note("xmp");
            }
            webp.remove_chunks_by_id(*b"XMP ");
            webp.set_exif(orientation.map(orientation_exif));
            let mut out = Vec::new();
            webp.encoder()
                .write_to(&mut out)
                .map_err(|_| "The WebP could not be written.".to_string())?;
            out
        }
        "gif" => strip_gif(bytes, &mut note)?,
        _ => unreachable!(),
    };
    Ok((output, removed))
}

/// The EXIF Orientation tag (2 to 8) from a TIFF-structured EXIF block; None when upright.
fn exif_orientation(tiff: &[u8]) -> Option<u16> {
    let little = match tiff.get(0..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let u16_at = |at: usize| {
        tiff.get(at..at + 2)
            .map(|b| if little { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) })
    };
    let u32_at = |at: usize| {
        tiff.get(at..at + 4).map(|b| {
            let b = [b[0], b[1], b[2], b[3]];
            if little { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) }
        })
    };
    let ifd = u32_at(4)? as usize;
    let count = u16_at(ifd)? as usize;
    (0..count)
        .map(|n| ifd + 2 + n * 12)
        .find(|&entry| u16_at(entry) == Some(0x0112))
        .and_then(|entry| u16_at(entry + 8))
        .filter(|value| (2..=8).contains(value))
}

/// A minimal EXIF block that holds only the Orientation tag, so a stripped photo stays upright.
fn orientation_exif(orientation: u16) -> img_parts::Bytes {
    let mut tiff = b"MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01".to_vec();
    tiff.extend_from_slice(&orientation.to_be_bytes());
    tiff.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
    tiff.into()
}

/// Walks the GIF blocks and drops comments, XMP and unknown application blocks. Frames, the
/// loop setting and colour profiles are copied byte for byte.
fn strip_gif(data: &[u8], note: &mut dyn FnMut(&'static str)) -> Result<Vec<u8>, String> {
    let bad = || "The GIF could not be parsed.".to_string();
    if data.len() < 13 || !(data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a")) {
        return Err(bad());
    }
    fn table_len(flags: u8) -> usize {
        if flags & 0x80 != 0 {
            3 * (1usize << ((flags & 7) + 1))
        } else {
            0
        }
    }
    fn sub_blocks_end(data: &[u8], mut at: usize) -> Option<usize> {
        loop {
            let len = *data.get(at)? as usize;
            at += 1;
            if len == 0 {
                return Some(at);
            }
            at += len;
            if at > data.len() {
                return None;
            }
        }
    }
    let mut at = 13 + table_len(data[10]);
    if at > data.len() {
        return Err(bad());
    }
    let mut out = Vec::with_capacity(data.len());
    out.extend_from_slice(&data[..at]);
    loop {
        match data.get(at).copied() {
            Some(0x3B) | None => {
                out.push(0x3B);
                break;
            }
            Some(0x21) => {
                let label = *data.get(at + 1).ok_or_else(bad)?;
                let end = sub_blocks_end(data, at + 2).ok_or_else(bad)?;
                let keep = match label {
                    0xFE => {
                        note("comment");
                        false
                    }
                    0xFF => {
                        let id = data.get(at + 3..at + 14).unwrap_or(&[]);
                        if id.starts_with(b"NETSCAPE") || id.starts_with(b"ANIMEXTS") || id.starts_with(b"ICCRGBG1") {
                            true
                        } else if id.starts_with(b"XMP Data") {
                            note("xmp");
                            false
                        } else {
                            note("application");
                            false
                        }
                    }
                    _ => true,
                };
                if keep {
                    out.extend_from_slice(&data[at..end]);
                }
                at = end;
            }
            Some(0x2C) => {
                if at + 10 > data.len() {
                    return Err(bad());
                }
                let start = at + 10 + table_len(data[at + 9]) + 1;
                if start > data.len() {
                    return Err(bad());
                }
                let end = sub_blocks_end(data, start).ok_or_else(bad)?;
                out.extend_from_slice(&data[at..end]);
                at = end;
            }
            Some(_) => return Err(bad()),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png() -> Vec<u8> {
        let image = DynamicImage::new_rgba8(40, 20);
        let mut output = Cursor::new(Vec::new());
        image.write_to(&mut output, ImageFormat::Png).expect("png");
        output.into_inner()
    }

    #[test]
    fn inspects_png() {
        let info = inspect(&png(), "png").expect("inspect");
        assert_eq!(info.width, 40);
        assert_eq!(info.height, 20);
        assert!(info.alpha);
    }

    #[test]
    fn resizes_crops_and_rotates() {
        let resized = transform(
            &png(),
            "png",
            &TransformSpec::Resize {
                width: 20,
                height: 10,
                preserve: true,
            },
            Some(ImageFormat::Png),
            90,
        )
        .expect("resize");
        assert_eq!(inspect(&resized, "png").expect("info").width, 20);

        let cropped = transform(
            &png(),
            "png",
            &TransformSpec::Crop {
                x: 5,
                y: 5,
                width: 10,
                height: 10,
            },
            Some(ImageFormat::Png),
            90,
        )
        .expect("crop");
        let info = inspect(&cropped, "png").expect("info");
        assert_eq!((info.width, info.height), (10, 10));

        let rotated = transform(
            &png(),
            "png",
            &TransformSpec::Rotate {
                quarter_turns: 1,
                flip_horizontal: false,
                flip_vertical: false,
            },
            Some(ImageFormat::Png),
            90,
        )
        .expect("rotate");
        let info = inspect(&rotated, "png").expect("info");
        assert_eq!((info.width, info.height), (20, 40));
    }

    #[test]
    fn encodes_avif_bmp_tiff_gif_ico() {
        let avif = transform(
            &png(),
            "png",
            &TransformSpec::None,
            Some(ImageFormat::Avif),
            80,
        )
        .expect("avif");
        assert!(avif.len() > 16);
        for (ext, format) in [
            ("bmp", ImageFormat::Bmp),
            ("tiff", ImageFormat::Tiff),
            ("gif", ImageFormat::Gif),
            ("ico", ImageFormat::Ico),
        ] {
            let bytes =
                transform(&png(), "png", &TransformSpec::None, Some(format), 80).expect(ext);
            let info = inspect(&bytes, ext).expect(ext);
            assert_eq!((info.width, info.height), (40, 20), "{ext}");
        }
    }
    #[test]
    fn strips_plain_png_without_losing_pixels() {
        let bytes = png();
        let cleaned = strip_metadata(&bytes, "png").expect("strip png");
        let info = inspect(&cleaned, "png").expect("inspect cleaned");
        assert_eq!((info.width, info.height), (40, 20));
        assert!(strip_metadata(&bytes, "bmp").is_err());
    }

    #[test]
    fn keeps_only_the_orientation_when_stripping_exif() {
        let mut jpeg_bytes = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(8, 4).write_to(&mut jpeg_bytes, ImageFormat::Jpeg).unwrap();
        let mut jpeg = img_parts::jpeg::Jpeg::from_bytes(jpeg_bytes.into_inner().into()).unwrap();
        use img_parts::ImageEXIF;
        // Little-endian EXIF: Orientation 6 plus a Make tag that must go.
        let mut tiff = b"II*\0\x08\0\0\0\x02\0".to_vec();
        tiff.extend_from_slice(&[0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0]);
        tiff.extend_from_slice(&[0x0F, 0x01, 2, 0, 4, 0, 0, 0, b'C', b'a', b'm', 0]);
        tiff.extend_from_slice(&[0, 0, 0, 0]);
        jpeg.set_exif(Some(tiff.into()));
        let mut tagged = Vec::new();
        jpeg.encoder().write_to(&mut tagged).unwrap();

        let (cleaned, removed) = strip_metadata_report(&tagged, "jpg").unwrap();
        assert_eq!(removed, vec!["exif"]);
        let kept = img_parts::jpeg::Jpeg::from_bytes(cleaned.into()).unwrap().exif().expect("orientation kept");
        assert_eq!(exif_orientation(&kept), Some(6));
        assert!(!kept.windows(3).any(|w| w == b"Cam"));
        assert_eq!(exif_orientation(&orientation_exif(3)), Some(3));
    }

    #[test]
    fn reports_and_removes_png_text_and_gif_comments() {
        let mut png = img_parts::png::Png::from_bytes(png().into()).unwrap();
        let text = img_parts::png::PngChunk::new(*b"tEXt", img_parts::Bytes::from_static(b"Author\0Someone"));
        let at = png.chunks().len() - 1;
        png.chunks_mut().insert(at, text);
        let mut tagged = Vec::new();
        png.encoder().write_to(&mut tagged).unwrap();
        let (cleaned, removed) = strip_metadata_report(&tagged, "png").unwrap();
        assert_eq!(removed, vec!["text"]);
        assert!(cleaned.len() < tagged.len());

        let mut gif = Cursor::new(Vec::new());
        DynamicImage::new_rgba8(4, 4).write_to(&mut gif, ImageFormat::Gif).unwrap();
        let mut gif = gif.into_inner();
        // A comment block just before the trailer.
        gif.pop();
        gif.extend_from_slice(&[0x21, 0xFE, 5, b'h', b'e', b'l', b'l', b'o', 0, 0x3B]);
        let (cleaned, removed) = strip_metadata_report(&gif, "gif").unwrap();
        assert_eq!(removed, vec!["comment"]);
        assert_eq!(cleaned.len(), gif.len() - 9);
        let info = inspect(&cleaned, "gif").unwrap();
        assert_eq!((info.width, info.height), (4, 4));
    }

    #[test]
    fn compresses_png_to_a_palette_and_keeps_size() {
        let mut image = image::RgbaImage::new(64, 64);
        for (x, y, pixel) in image.enumerate_pixels_mut() {
            *pixel = image::Rgba([(x * 4) as u8, (y * 4) as u8, 128, if x < 8 { 0 } else { 255 }]);
        }
        let mut source = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(image).write_to(&mut source, ImageFormat::Png).unwrap();
        let out = compress_png(source.get_ref(), "png", 60).unwrap();
        let decoded = image::load_from_memory(&out).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (64, 64));
        assert!(decoded.to_rgba8().get_pixel(0, 0).0[3] < 255, "transparency kept");
    }
}
