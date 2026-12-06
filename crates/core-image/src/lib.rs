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

pub fn strip_metadata(bytes: &[u8], extension: &str) -> Result<Vec<u8>, String> {
    let ext = extension
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp") {
        return Err("Lossless metadata stripping supports JPEG, PNG and WebP files.".into());
    }
    let source = bytes.to_vec();
    let output = match ext.as_str() {
        "jpg" | "jpeg" => {
            let mut jpeg = img_parts::jpeg::Jpeg::from_bytes(source.into())
                .map_err(|_| "The JPEG could not be parsed.".to_string())?;
            jpeg.segments_mut()
                .retain(|segment| !matches!(segment.marker(), 0xE1 | 0xED | 0xFE));
            let mut out = Vec::new();
            jpeg.encoder()
                .write_to(&mut out)
                .map_err(|_| "The JPEG could not be written.".to_string())?;
            out
        }
        "png" => {
            let mut png = img_parts::png::Png::from_bytes(source.into())
                .map_err(|_| "The PNG could not be parsed.".to_string())?;
            png.chunks_mut().retain(|chunk| {
                !matches!(
                    chunk.kind(),
                    [b'e', b'X', b'I', b'f']
                        | [b't', b'E', b'X', b't']
                        | [b'i', b'T', b'X', b't']
                        | [b'z', b'T', b'X', b't']
                )
            });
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
            webp.remove_chunks_by_id(*b"XMP ");
            webp.set_exif(None);
            let mut out = Vec::new();
            webp.encoder()
                .write_to(&mut out)
                .map_err(|_| "The WebP could not be written.".to_string())?;
            out
        }
        _ => unreachable!(),
    };
    Ok(output)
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
        assert!(strip_metadata(&bytes, "gif").is_err());
    }
}
