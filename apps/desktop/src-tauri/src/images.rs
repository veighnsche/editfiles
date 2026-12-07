use crate::files::{canonical_file, finish_atomic, refuse_same_path, temp_sibling_with_ext};
use crate::media_jobs::{JobHandle, emit_batch_progress, validate_job};
use image::{DynamicImage, GenericImageView, ImageEncoder, ImageFormat, imageops::FilterType};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
pub struct ImageInfo {
    pub path: String,
    pub name: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub alpha: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImageResult {
    pub path: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StripMetadataResult {
    pub path: String,
    pub before_bytes: u64,
    pub after_bytes: u64,
    /// What was removed, such as "exif" or "comment" (core-image strip_metadata_report).
    pub removed: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BatchResult {
    pub source: String,
    pub path: Option<String>,
    pub error: Option<String>,
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageBatchRequest {
    pub sources: Vec<String>,
    pub destination_directory: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub percent: Option<f64>,
    pub preserve_aspect: bool,
    pub allow_upscale: bool,
    pub format: String,
    pub quality: Option<u8>,
    /// Clockwise quarter turns (0 to 3), then the flips: Batch's Rotate operation.
    #[serde(default)]
    pub quarter_turns: u8,
    #[serde(default)]
    pub flip_horizontal: bool,
    #[serde(default)]
    pub flip_vertical: bool,
    /// Remove metadata without re-encoding instead of resizing or converting.
    #[serde(default)]
    pub strip_metadata: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageBatchOutcome {
    pub items: Vec<BatchResult>,
    pub canceled: bool,
}

fn parse_format(value: &str) -> Option<ImageFormat> {
    match value.to_ascii_lowercase().as_str() {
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

fn format_extension(format: ImageFormat) -> &'static str {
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

fn format_name(format: ImageFormat) -> &'static str {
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

fn source_format(path: &Path) -> Option<ImageFormat> {
    ImageFormat::from_path(path).ok()
}

fn format_for(
    requested: Option<String>,
    destination: Option<&Path>,
    source: &Path,
) -> Result<ImageFormat, String> {
    if let Some(requested) = requested {
        return parse_format(&requested)
            .ok_or_else(|| "That output format is not supported.".to_string());
    }
    if let Some(destination) = destination {
        if let Some(format) = source_format(destination) {
            return Ok(format);
        }
    }
    source_format(source).ok_or_else(|| "The source format is not supported.".to_string())
}

fn image_name(path: &Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Image")
        .to_string()
}

fn rasterize_svg(path: &Path) -> Result<DynamicImage, String> {
    let data = fs::read(path)
        .map_err(|_| "This SVG could not be read.".to_string())?;
    let mut options = resvg::usvg::Options::default();
    options.fontdb_mut().load_system_fonts();
    let tree = resvg::usvg::Tree::from_data(&data, &options)
        .map_err(|_| "This SVG could not be parsed.".to_string())?;
    let size = tree.size();
    let max = 4096.0_f32;
    let scale = (max / size.width()).min(max / size.height()).min(1.0);
    let width = (size.width() * scale).round().max(1.0) as u32;
    let height = (size.height() * scale).round().max(1.0) as u32;
    let mut pixmap = resvg::tiny_skia::Pixmap::new(width, height)
        .ok_or_else(|| "This SVG is too large to rasterize.".to_string())?;
    resvg::render(
        &tree,
        resvg::tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    let mut straight = Vec::with_capacity((width as usize) * (height as usize) * 4);
    for pixel in pixmap.pixels() {
        let color = pixel.demultiply();
        straight.extend_from_slice(&[color.red(), color.green(), color.blue(), color.alpha()]);
    }
    let buffer = image::RgbaImage::from_raw(width, height, straight)
        .ok_or_else(|| "This SVG could not be rasterized.".to_string())?;
    Ok(DynamicImage::ImageRgba8(buffer))
}

#[cfg(target_os = "macos")]
fn convert_heic(app: &AppHandle, path: &Path) -> Result<PathBuf, String> {
    let output = cache_path(app, "png")?;
    let result = std::process::Command::new("/usr/bin/sips")
        .arg("-s")
        .arg("format")
        .arg("png")
        .arg(path)
        .arg("--out")
        .arg(&output)
        .output()
        .map_err(|_| "The HEIC image could not be decoded.".to_string())?;
    if !result.status.success() || !output.is_file() {
        return Err("The HEIC image could not be decoded.".to_string());
    }
    Ok(output)
}

#[cfg(not(target_os = "macos"))]
fn convert_heic(_app: &AppHandle, _path: &Path) -> Result<PathBuf, String> {
    Err("HEIC decoding needs the HEIC engine on this platform.".into())
}

fn checked_pixel_capacity(width: u32, height: u32, channels: usize) -> Result<usize, String> {
    let bytes = (width as usize)
        .checked_mul(height as usize)
        .and_then(|pixels| pixels.checked_mul(channels))
        .ok_or_else(|| "This AVIF is too large to decode.".to_string())?;
    if bytes > 512 * 1024 * 1024 {
        return Err("This AVIF is too large to decode.".into());
    }
    Ok(bytes)
}

fn decode_avif(path: &Path) -> Result<DynamicImage, String> {
    let data = fs::read(path).map_err(|_| "This AVIF could not be read.".to_string())?;
    let decoder = avif_decode::Decoder::from_avif(&data)
        .map_err(|_| "This AVIF could not be parsed.".to_string())?;
    let decoded = decoder
        .to_image()
        .map_err(|_| "This AVIF could not be decoded.".to_string())?;
    match decoded {
        avif_decode::Image::Rgb8(img) => {
            let (width, height) = (img.width() as u32, img.height() as u32);
            let mut raw = Vec::with_capacity(checked_pixel_capacity(width, height, 3)?);
            for px in img.pixels() {
                raw.extend_from_slice(&[px.r, px.g, px.b]);
            }
            image::RgbImage::from_raw(width, height, raw)
                .map(DynamicImage::ImageRgb8)
                .ok_or_else(|| "This AVIF could not be decoded.".to_string())
        }
        avif_decode::Image::Rgba8(img) => {
            let (width, height) = (img.width() as u32, img.height() as u32);
            let mut raw = Vec::with_capacity(checked_pixel_capacity(width, height, 4)?);
            for px in img.pixels() {
                raw.extend_from_slice(&[px.r, px.g, px.b, px.a]);
            }
            image::RgbaImage::from_raw(width, height, raw)
                .map(DynamicImage::ImageRgba8)
                .ok_or_else(|| "This AVIF could not be decoded.".to_string())
        }
        avif_decode::Image::Rgb16(img) => {
            let (width, height) = (img.width() as u32, img.height() as u32);
            let mut raw = Vec::with_capacity(checked_pixel_capacity(width, height, 3)?);
            for px in img.pixels() {
                raw.extend_from_slice(&[(px.r >> 8) as u8, (px.g >> 8) as u8, (px.b >> 8) as u8]);
            }
            image::RgbImage::from_raw(width, height, raw)
                .map(DynamicImage::ImageRgb8)
                .ok_or_else(|| "This AVIF could not be decoded.".to_string())
        }
        avif_decode::Image::Rgba16(img) => {
            let (width, height) = (img.width() as u32, img.height() as u32);
            let mut raw = Vec::with_capacity(checked_pixel_capacity(width, height, 4)?);
            for px in img.pixels() {
                raw.extend_from_slice(&[
                    (px.r >> 8) as u8,
                    (px.g >> 8) as u8,
                    (px.b >> 8) as u8,
                    (px.a >> 8) as u8,
                ]);
            }
            image::RgbaImage::from_raw(width, height, raw)
                .map(DynamicImage::ImageRgba8)
                .ok_or_else(|| "This AVIF could not be decoded.".to_string())
        }
        avif_decode::Image::Gray8(img) => {
            let (width, height) = (img.width() as u32, img.height() as u32);
            let raw: Vec<u8> = img.pixels().map(|px| px.value()).collect();
            image::GrayImage::from_raw(width, height, raw)
                .map(DynamicImage::ImageLuma8)
                .ok_or_else(|| "This AVIF could not be decoded.".to_string())
        }
        avif_decode::Image::Gray16(img) => {
            let (width, height) = (img.width() as u32, img.height() as u32);
            let raw: Vec<u8> = img.pixels().map(|px| (px.value() >> 8) as u8).collect();
            image::GrayImage::from_raw(width, height, raw)
                .map(DynamicImage::ImageLuma8)
                .ok_or_else(|| "This AVIF could not be decoded.".to_string())
        }
    }
}

fn load(app: Option<&AppHandle>, path: &Path) -> Result<DynamicImage, String> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if extension == "svg" {
        return rasterize_svg(path);
    }
    if extension == "avif" {
        return decode_avif(path);
    }
    if extension == "heic" || extension == "heif" {
        let app = app.ok_or_else(|| "HEIC preview needs the desktop app.".to_string())?;
        let converted = convert_heic(app, path)?;
        let decoded = image::open(&converted)
            .map_err(|_| "The HEIC image could not be decoded.".to_string());
        let _ = fs::remove_file(&converted);
        return decoded;
    }
    image::open(path).map_err(|_| {
        "This image could not be decoded. The format may need an optional codec.".to_string()
    })
}

fn cache_path(app: &AppHandle, extension: &str) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|_| "The image work folder is unavailable.".to_string())?
        .join("image-work");
    fs::create_dir_all(&directory)
        .map_err(|_| "The image work folder could not be created.".to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    Ok(directory.join(format!(
        "work-{}-{stamp}.{extension}",
        std::process::id()
    )))
}

fn save_image(
    image: &DynamicImage,
    destination: &Path,
    format: ImageFormat,
    quality: u8,
) -> Result<(), String> {
    save_image_cancellable(image, destination, format, quality, &|| false)
}

fn save_image_cancellable(
    image: &DynamicImage,
    destination: &Path,
    format: ImageFormat,
    quality: u8,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<(), String> {
    if is_cancelled() {
        return Err("Canceled.".into());
    }
    let temp = temp_sibling_with_ext(destination, format_extension(format))?;
    let write_result = match format {
        ImageFormat::Jpeg => (|| -> Result<(), String> {
            let file =
                File::create(&temp).map_err(|_| "The image could not be written.".to_string())?;
            let mut writer = BufWriter::new(file);
            let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(
                &mut writer,
                quality.clamp(1, 100),
            );
            encoder
                .encode_image(image)
                .map_err(|_| "The JPEG could not be encoded.".to_string())?;
            Ok(())
        })(),
        ImageFormat::WebP => {
            let rgba = image.to_rgba8();
            let encoded = webp::Encoder::from_rgba(&rgba, rgba.width(), rgba.height());
            let memory = encoded.encode(quality.clamp(1, 100) as f32);
            fs::write(&temp, &*memory)
                .map_err(|_| "The WebP could not be written.".to_string())
        }
        ImageFormat::Avif => (|| -> Result<(), String> {
            let file =
                File::create(&temp).map_err(|_| "The image could not be written.".to_string())?;
            let mut writer = BufWriter::new(file);
            let encoder = image::codecs::avif::AvifEncoder::new_with_speed_quality(
                &mut writer,
                4,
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
            Ok(())
        })(),
        _ => image
            .save_with_format(&temp, format)
            .map_err(|_| "The image could not be encoded.".to_string()),
    };

    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

    if is_cancelled() {
        let _ = fs::remove_file(&temp);
        return Err("Canceled.".into());
    }

    finish_atomic(&temp, destination)?;
    Ok(())
}

pub(crate) fn prune_image_cache(app: &AppHandle) {
    let Ok(root) = app
        .path()
        .app_cache_dir()
        .map(|directory| directory.join("image-work"))
    else {
        return;
    };
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let old = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|time| now.duration_since(time).ok())
            .map(|age| age.as_secs() > 24 * 60 * 60)
            .unwrap_or(false);
        if old {
            let _ = fs::remove_file(&path);
        }
    }
}

fn finish(
    app: &AppHandle,
    image: DynamicImage,
    destination: Option<String>,
    requested_format: Option<String>,
    quality: Option<u8>,
    source: &Path,
) -> Result<ImageResult, String> {
    let destination_path = destination.as_ref().map(PathBuf::from);
    let format = format_for(
        requested_format,
        destination_path.as_deref(),
        source,
    )?;

    let path = match destination_path {
        Some(path) => path,
        None => cache_path(app, format_extension(format))?,
    };

    refuse_same_path(source, &path)?;

    let dimensions = image.dimensions();
    save_image(&image, &path, format, quality.unwrap_or(84))?;
    let bytes = fs::metadata(&path)
        .map_err(|_| "The output size could not be read.".to_string())?
        .len();

    Ok(ImageResult {
        path: path.to_string_lossy().to_string(),
        format: format_name(format).into(),
        width: dimensions.0,
        height: dimensions.1,
        bytes,
    })
}

fn inspect_image_core(app: Option<&AppHandle>, path: &Path) -> Result<ImageInfo, String> {
    let canonical = canonical_file(path)?;
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let format = match extension.as_str() {
        "svg" => "SVG".to_string(),
        "heic" | "heif" => "HEIC".to_string(),
        _ => source_format(&canonical)
            .map(format_name)
            .unwrap_or("Image")
            .to_string(),
    };

    let (width, height, alpha, renderable) = if extension == "svg" {
        let image = rasterize_svg(&canonical)?;
        let renderable = match app {
            Some(app) => {
                let path = cache_path(app, "png")?;
                image
                    .save_with_format(&path, ImageFormat::Png)
                    .map_err(|_| "The SVG preview could not be written.".to_string())?;
                path
            }
            None => canonical.clone(),
        };
        let (width, height) = image.dimensions();
        (width, height, image.color().has_alpha(), renderable)
    } else if extension == "heic" || extension == "heif" {
        let app = app.ok_or_else(|| "HEIC preview needs the desktop app.".to_string())?;
        let converted = convert_heic(app, &canonical)?;
        let image = image::open(&converted)
            .map_err(|_| "The HEIC image could not be decoded.".to_string())?;
        let (width, height) = image.dimensions();
        (width, height, image.color().has_alpha(), converted)
    } else if extension == "avif" {
        let image = decode_avif(&canonical)?;
        let (width, height) = image.dimensions();
        (width, height, image.color().has_alpha(), canonical.clone())
    } else {
        // Header only: dimensions and alpha come from the decoder without its pixels (N4).
        use image::ImageDecoder as _;
        let decoder = image::ImageReader::open(&canonical)
            .map_err(|_| "This image could not be read.".to_string())?
            .with_guessed_format()
            .map_err(|_| "This image could not be read.".to_string())?
            .into_decoder()
            .map_err(|_| {
                "This image could not be decoded. The format may need an optional codec."
                    .to_string()
            })?;
        let (width, height) = decoder.dimensions();
        (width, height, decoder.color_type().has_alpha(), canonical.clone())
    };

    let bytes = fs::metadata(&canonical)
        .map_err(|_| "The image size could not be read.".to_string())?
        .len();

    Ok(ImageInfo {
        path: renderable.to_string_lossy().to_string(),
        name: image_name(&canonical),
        format,
        width,
        height,
        bytes,
        alpha,
    })
}

fn inspect_image_blocking(app: &AppHandle, path: &Path) -> Result<ImageInfo, String> {
    if let Ok(canonical) = canonical_file(path) {
        let _ = app.asset_protocol_scope().allow_file(&canonical);
    }
    inspect_image_core(Some(app), path)
}

#[tauri::command]
pub async fn inspect_image(app: AppHandle, path: String) -> Result<ImageInfo, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_image_blocking(&app, Path::new(&path)))
        .await
        .map_err(|_| "Reading the image stopped unexpectedly.".to_string())?
}

#[tauri::command]
pub async fn resize_image(
    app: AppHandle,
    source: String,
    destination: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    percent: Option<f64>,
    preserve_aspect: Option<bool>,
    format: Option<String>,
    quality: Option<u8>,
) -> Result<ImageResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        resize_image_blocking(app, source, destination, width, height, percent, preserve_aspect, format, quality)
    })
    .await
    .map_err(|_| "Resizing the image stopped unexpectedly.".to_string())?
}

pub(crate) fn resize_image_blocking(
    app: AppHandle,
    source: String,
    destination: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    percent: Option<f64>,
    preserve_aspect: Option<bool>,
    format: Option<String>,
    quality: Option<u8>,
) -> Result<ImageResult, String> {
    let source_path = canonical_file(Path::new(&source))?;
    let mut image = load(Some(&app), &source_path)?;
    let (original_width, original_height) = image.dimensions();

    let (target_width, target_height) = if let Some(percent) = percent {
        if !percent.is_finite() || percent <= 0.0 {
            return Err("Choose a resize percentage between 1 and 1000.".into());
        }
        let factor = (percent / 100.0).clamp(0.01, 10.0);
        (
            ((original_width as f64 * factor).round() as u32).max(1),
            ((original_height as f64 * factor).round() as u32).max(1),
        )
    } else if let (Some(width), Some(height)) = (width, height) {
        if preserve_aspect.unwrap_or(true) {
            let scale = (width as f64 / original_width as f64)
                .min(height as f64 / original_height as f64);
            (
                ((original_width as f64 * scale).round() as u32).max(1),
                ((original_height as f64 * scale).round() as u32).max(1),
            )
        } else {
            (width.max(1), height.max(1))
        }
    } else if let Some(width) = width {
        (
            width.max(1),
            ((original_height as f64 * width as f64 / original_width as f64).round() as u32)
                .max(1),
        )
    } else if let Some(height) = height {
        (
            ((original_width as f64 * height as f64 / original_height as f64).round() as u32)
                .max(1),
            height.max(1),
        )
    } else {
        return Err("Choose a width, a height or a percentage.".into());
    };

    if target_width != original_width || target_height != original_height {
        if preserve_aspect.unwrap_or(true) && width.is_some() && height.is_some() {
            image = image.resize(target_width, target_height, FilterType::Lanczos3);
        } else {
            image = image.resize_exact(target_width, target_height, FilterType::Lanczos3);
        }
    }

    finish(&app, image, destination, format, quality, &source_path)
}

#[tauri::command]
pub async fn crop_image(
    app: AppHandle,
    source: String,
    destination: Option<String>,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    format: Option<String>,
    quality: Option<u8>,
) -> Result<ImageResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crop_image_blocking(app, source, destination, x, y, width, height, format, quality)
    })
    .await
    .map_err(|_| "Cropping the image stopped unexpectedly.".to_string())?
}

pub(crate) fn crop_image_blocking(
    app: AppHandle,
    source: String,
    destination: Option<String>,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    format: Option<String>,
    quality: Option<u8>,
) -> Result<ImageResult, String> {
    let source_path = canonical_file(Path::new(&source))?;
    let image = load(Some(&app), &source_path)?;
    let (image_width, image_height) = image.dimensions();
    if width == 0 || height == 0 || x >= image_width || y >= image_height {
        return Err("That crop rectangle is outside the image.".into());
    }
    if x.saturating_add(width) > image_width || y.saturating_add(height) > image_height {
        return Err("That crop rectangle is outside the image.".into());
    }
    let cropped = image.crop_imm(x, y, width, height);
    finish(&app, cropped, destination, format, quality, &source_path)
}

#[tauri::command]
pub async fn rotate_image(
    app: AppHandle,
    source: String,
    destination: Option<String>,
    quarter_turns: u8,
    flip_horizontal: bool,
    flip_vertical: bool,
    format: Option<String>,
    quality: Option<u8>,
) -> Result<ImageResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        rotate_image_blocking(app, source, destination, quarter_turns, flip_horizontal, flip_vertical, format, quality)
    })
    .await
    .map_err(|_| "Rotating the image stopped unexpectedly.".to_string())?
}

pub(crate) fn rotate_image_blocking(
    app: AppHandle,
    source: String,
    destination: Option<String>,
    quarter_turns: u8,
    flip_horizontal: bool,
    flip_vertical: bool,
    format: Option<String>,
    quality: Option<u8>,
) -> Result<ImageResult, String> {
    let source_path = canonical_file(Path::new(&source))?;
    let mut image = load(Some(&app), &source_path)?;
    image = match quarter_turns % 4 {
        1 => image.rotate90(),
        2 => image.rotate180(),
        3 => image.rotate270(),
        _ => image,
    };
    if flip_horizontal {
        image = image.fliph();
    }
    if flip_vertical {
        image = image.flipv();
    }
    finish(&app, image, destination, format, quality, &source_path)
}

#[tauri::command]
pub async fn encode_image(
    app: AppHandle,
    source: String,
    destination: Option<String>,
    format: String,
    quality: Option<u8>,
) -> Result<ImageResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        encode_image_blocking(app, source, destination, format, quality)
    })
    .await
    .map_err(|_| "Encoding the image stopped unexpectedly.".to_string())?
}

pub(crate) fn encode_image_blocking(
    app: AppHandle,
    source: String,
    destination: Option<String>,
    format: String,
    quality: Option<u8>,
) -> Result<ImageResult, String> {
    let source_path = canonical_file(Path::new(&source))?;
    let image = load(Some(&app), &source_path)?;
    finish(
        &app,
        image,
        destination,
        Some(format),
        quality,
        &source_path,
    )
}

/// The Compress tool: the same format, smaller. PNG becomes a palette PNG; JPEG, WebP and
/// AVIF are re-encoded at `quality`.
#[tauri::command]
pub async fn compress_image(app: AppHandle, source: String, quality: u8) -> Result<ImageResult, String> {
    tauri::async_runtime::spawn_blocking(move || compress_image_blocking(app, source, quality))
        .await
        .map_err(|_| "Compressing the image stopped unexpectedly.".to_string())?
}

pub(crate) fn compress_image_blocking(app: AppHandle, source: String, quality: u8) -> Result<ImageResult, String> {
    let source_path = canonical_file(Path::new(&source))?;
    let format = format_for(None, None, &source_path)?;
    match format {
        ImageFormat::Png => {
            let image = load(Some(&app), &source_path)?;
            let bytes = editfiles_core_image::encode_png_palette(&image, quality.clamp(1, 100))?;
            let path = cache_path(&app, "png")?;
            fs::write(&path, &bytes).map_err(|_| "The image could not be written.".to_string())?;
            Ok(ImageResult {
                path: path.to_string_lossy().to_string(),
                format: format_name(format).into(),
                width: image.width(),
                height: image.height(),
                bytes: bytes.len() as u64,
            })
        }
        ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Avif => {
            let image = load(Some(&app), &source_path)?;
            finish(&app, image, None, None, Some(quality.clamp(1, 100)), &source_path)
        }
        _ => Err("Compress works on JPEG, PNG, WebP and AVIF. Export to one of those for a smaller file.".into()),
    }
}

fn batch_target_dimensions(
    original_width: u32,
    original_height: u32,
    width: Option<u32>,
    height: Option<u32>,
    percent: Option<f64>,
    preserve_aspect: bool,
    allow_upscale: bool,
) -> Result<(u32, u32), String> {
    if width.is_none() && height.is_none() && percent.is_none() {
        return Ok((original_width, original_height));
    }

    let (mut target_width, mut target_height) = if let Some(percent) = percent {
        if !percent.is_finite() || percent <= 0.0 {
            return Err("Choose a resize percentage between 1 and 1000.".into());
        }
        let factor = (percent / 100.0).clamp(0.01, 10.0);
        (
            ((original_width as f64 * factor).round() as u32).max(1),
            ((original_height as f64 * factor).round() as u32).max(1),
        )
    } else if let (Some(width), Some(height)) = (width, height) {
        if preserve_aspect {
            let scale = (width as f64 / original_width as f64)
                .min(height as f64 / original_height as f64);
            (
                ((original_width as f64 * scale).round() as u32).max(1),
                ((original_height as f64 * scale).round() as u32).max(1),
            )
        } else {
            (width.max(1), height.max(1))
        }
    } else if let Some(width) = width {
        (
            width.max(1),
            ((original_height as f64 * width as f64 / original_width as f64).round() as u32)
                .max(1),
        )
    } else if let Some(height) = height {
        (
            ((original_width as f64 * height as f64 / original_height as f64).round() as u32)
                .max(1),
            height.max(1),
        )
    } else {
        return Err("Choose a width, a height or a percentage.".into());
    };

    if !allow_upscale {
        let scale = (original_width as f64 / target_width as f64)
            .min(original_height as f64 / target_height as f64);
        if scale < 1.0 {
            target_width = ((target_width as f64 * scale).round() as u32).max(1);
            target_height = ((target_height as f64 * scale).round() as u32).max(1);
        }
    }

    Ok((target_width, target_height))
}

fn unique_batch_destination(
    directory: &Path,
    stem: &str,
    suffix: &str,
    extension: &str,
) -> PathBuf {
    let base = format!("{stem}-{suffix}");
    let mut candidate = directory.join(format!("{base}.{extension}"));
    let mut counter = 2;
    while candidate.exists() {
        candidate = directory.join(format!("{base}-{counter}.{extension}"));
        counter += 1;
    }
    candidate
}

fn process_image_batch_item(
    app: Option<&AppHandle>,
    source: &str,
    request: &ImageBatchRequest,
    directory: &Path,
    keep_source: bool,
    is_cancelled: &dyn Fn() -> bool,
) -> Result<BatchResult, String> {
    if is_cancelled() {
        return Err("Canceled.".into());
    }
    let source_path = canonical_file(Path::new(source))?;
    if request.strip_metadata {
        return strip_batch_item(source, &source_path, directory);
    }
    let mut image = load(app, &source_path)?;
    if is_cancelled() {
        return Err("Canceled.".into());
    }
    let rotating = request.quarter_turns % 4 != 0 || request.flip_horizontal || request.flip_vertical;
    image = match request.quarter_turns % 4 {
        1 => image.rotate90(),
        2 => image.rotate180(),
        3 => image.rotate270(),
        _ => image,
    };
    if request.flip_horizontal {
        image = image.fliph();
    }
    if request.flip_vertical {
        image = image.flipv();
    }
    let (original_width, original_height) = image.dimensions();
    let (target_width, target_height) = batch_target_dimensions(
        original_width,
        original_height,
        request.width,
        request.height,
        request.percent,
        request.preserve_aspect,
        request.allow_upscale,
    )?;

    if target_width != original_width || target_height != original_height {
        image = image.resize_exact(target_width, target_height, FilterType::Lanczos3);
    }
    if is_cancelled() {
        return Err("Canceled.".into());
    }

    let stem = source_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("image");
    let source_extension = crate::files::extension(&source_path);
    let requested_format = if keep_source {
        source_format(&source_path).unwrap_or(ImageFormat::Png)
    } else {
        parse_format(&request.format)
            .ok_or_else(|| "That output format is not supported.".to_string())?
    };
    let extension = format_extension(requested_format);
    let suffix = if rotating {
        "rotated"
    } else if request.percent.is_some()
        || request.width.is_some()
        || request.height.is_some()
    {
        "resized"
    } else if source_extension == extension {
        "compressed"
    } else {
        "converted"
    };
    let target = unique_batch_destination(directory, stem, suffix, extension);
    save_image_cancellable(
        &image,
        &target,
        requested_format,
        request.quality.unwrap_or(84),
        is_cancelled,
    )?;
    let bytes = fs::metadata(&target)
        .map_err(|_| "The output size could not be read.".to_string())?
        .len();
    Ok(BatchResult {
        source: source.to_string(),
        path: Some(target.to_string_lossy().to_string()),
        error: None,
        bytes,
        width: target_width,
        height: target_height,
    })
}

/// Batch's Strip metadata: the same lossless removal as the image window, saved as
/// "<name>-clean.<ext>" in the output folder.
fn strip_batch_item(source: &str, source_path: &Path, directory: &Path) -> Result<BatchResult, String> {
    let stem = source_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("image");
    let ext = crate::files::extension(source_path);
    let extension = if ext == "jpeg" { "jpg" } else { ext.as_str() };
    if !editfiles_core_image::METADATA_FORMATS.contains(&extension) {
        return Err("Metadata can be removed from JPEG, PNG, WebP and GIF files.".into());
    }
    let target = unique_batch_destination(directory, stem, "clean", extension);
    let result = strip_image_metadata_core(source_path, &target)?;
    let (width, height) = image::image_dimensions(&target).unwrap_or((0, 0));
    Ok(BatchResult {
        source: source.to_string(),
        path: Some(result.path),
        error: None,
        bytes: result.after_bytes,
        width,
        height,
    })
}

fn run_image_batch(
    app: &AppHandle,
    job: &str,
    request: &ImageBatchRequest,
) -> Result<ImageBatchOutcome, String> {
    validate_job(job)?;
    if request.sources.is_empty() {
        return Err("Add at least one image.".into());
    }

    let directory = PathBuf::from(&request.destination_directory);
    fs::create_dir_all(&directory)
        .map_err(|_| "The output folder could not be created.".to_string())?;
    if !directory.is_dir() {
        return Err("Choose a folder for the batch output.".into());
    }

    let keep_source = request.format.is_empty() || request.format.eq_ignore_ascii_case("source");
    if !keep_source && parse_format(&request.format).is_none() {
        return Err("That output format is not supported.".into());
    }
    let handle = JobHandle::start(app, job)?;
    let total = request.sources.len() as u32;
    let mut items = Vec::new();
    let mut canceled = false;

    for (index, source) in request.sources.iter().enumerate() {
        if handle.is_cancelled() {
            canceled = true;
            break;
        }

        let label = Path::new(source)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("image")
            .to_string();
        let index_u32 = index as u32;
        emit_batch_progress(
            app,
            job,
            Some(index as f64 / total as f64 * 100.0),
            index_u32,
            total,
            label.clone(),
        );

        let result = process_image_batch_item(
            Some(app),
            source,
            request,
            &directory,
            keep_source,
            &|| handle.is_cancelled(),
        );

        match result {
            Ok(item) => items.push(item),
            Err(error) => {
                if !handle.is_cancelled() {
                    items.push(BatchResult {
                        source: source.clone(),
                        path: None,
                        error: Some(error),
                        bytes: 0,
                        width: 0,
                        height: 0,
                    });
                }
            }
        }

        if handle.is_cancelled() {
            canceled = true;
            break;
        }

        emit_batch_progress(
            app,
            job,
            Some((index + 1) as f64 / total as f64 * 100.0),
            index_u32,
            total,
            label,
        );
    }

    Ok(ImageBatchOutcome { items, canceled })
}

#[tauri::command]
pub async fn batch_images(
    app: AppHandle,
    job: String,
    request: ImageBatchRequest,
) -> Result<ImageBatchOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || run_image_batch(&app, &job, &request))
        .await
        .map_err(|_| "The image batch stopped unexpectedly.".to_string())?
}

pub fn strip_image_metadata_core(
    source: &Path,
    destination: &Path,
) -> Result<StripMetadataResult, String> {
    let source_path = canonical_file(source)?;
    refuse_same_path(&source_path, destination)?;
    let bytes = fs::read(&source_path)
        .map_err(|_| "The image could not be read.".to_string())?;
    let before_bytes = bytes.len() as u64;
    let ext = crate::files::extension(&source_path);
    if !editfiles_core_image::METADATA_FORMATS.contains(&ext.as_str()) {
        return Err("Metadata can be removed from JPEG, PNG, WebP and GIF files.".into());
    }
    let dest_ext = crate::files::extension(destination);
    let expected_ext = if ext == "jpeg" { "jpg" } else { ext.as_str() };
    let same_family = match expected_ext {
        "jpg" => matches!(dest_ext.as_str(), "jpg" | "jpeg"),
        other => dest_ext == other,
    };
    if !dest_ext.is_empty() && !same_family {
        return Err(format!(
            "Removing metadata keeps the same image format; save as .{expected_ext}."
        ));
    }

    let (output_bytes, removed) = editfiles_core_image::strip_metadata_report(&bytes, &ext)?;

    let temp = temp_sibling_with_ext(destination, &ext)?;
    if fs::write(&temp, &output_bytes).is_err() {
        let _ = fs::remove_file(&temp);
        return Err("The cleaned image could not be written.".into());
    }
    let after_bytes = finish_atomic(&temp, destination)?;

    Ok(StripMetadataResult {
        path: destination.to_string_lossy().to_string(),
        before_bytes,
        after_bytes,
        removed: removed.into_iter().map(String::from).collect(),
    })
}

/// Strip metadata from the open image. Without a destination it writes a working copy, so the
/// tool changes the open image like the others and Undo can bring the metadata back.
#[tauri::command]
pub async fn strip_image_metadata(
    app: AppHandle,
    source: String,
    destination: Option<String>,
) -> Result<StripMetadataResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        strip_image_metadata_blocking(app, source, destination)
    })
    .await
    .map_err(|_| "Removing metadata stopped unexpectedly.".to_string())?
}

pub(crate) fn strip_image_metadata_blocking(
    app: AppHandle,
    source: String,
    destination: Option<String>,
) -> Result<StripMetadataResult, String> {
    let destination = match destination {
        Some(path) => PathBuf::from(path),
        None => {
            let extension = Path::new(&source)
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or("png")
                .to_ascii_lowercase();
            cache_path(&app, &extension)?
        }
    };
    strip_image_metadata_core(Path::new(&source), &destination)
}

#[tauri::command]
pub async fn batch_resize_images(
    app: AppHandle,
    sources: Vec<String>,
    destination_directory: String,
    width: Option<u32>,
    height: Option<u32>,
    percent: Option<f64>,
    format: String,
    quality: Option<u8>,
) -> Result<Vec<BatchResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        batch_resize_images_blocking(app, sources, destination_directory, width, height, percent, format, quality)
    })
    .await
    .map_err(|_| "The image batch stopped unexpectedly.".to_string())?
}

pub(crate) fn batch_resize_images_blocking(
    app: AppHandle,
    sources: Vec<String>,
    destination_directory: String,
    width: Option<u32>,
    height: Option<u32>,
    percent: Option<f64>,
    format: String,
    quality: Option<u8>,
) -> Result<Vec<BatchResult>, String> {
    let directory = PathBuf::from(&destination_directory);
    fs::create_dir_all(&directory)
        .map_err(|_| "The output folder could not be created.".to_string())?;

    let requested_format = parse_format(&format)
        .ok_or_else(|| "That output format is not supported.".to_string())?;
    let extension = format_extension(requested_format);
    let mut results = Vec::new();

    for (index, source) in sources.iter().enumerate() {
        let result = (|| -> Result<ImageResult, String> {
            let source_path = canonical_file(Path::new(source))?;
            let mut image = load(Some(&app), &source_path)?;
            let (original_width, original_height) = image.dimensions();
            let (target_width, target_height) = if let Some(percent) = percent {
                let factor = (percent / 100.0).clamp(0.01, 10.0);
                (
                    ((original_width as f64 * factor).round() as u32).max(1),
                    ((original_height as f64 * factor).round() as u32).max(1),
                )
            } else if let Some(width) = width {
                (
                    width.max(1),
                    ((original_height as f64 * width as f64 / original_width as f64).round()
                        as u32)
                        .max(1),
                )
            } else if let Some(height) = height {
                (
                    ((original_width as f64 * height as f64 / original_height as f64).round()
                        as u32)
                        .max(1),
                    height.max(1),
                )
            } else {
                (original_width, original_height)
            };

            if target_width != original_width || target_height != original_height {
                image = image.resize_exact(target_width, target_height, FilterType::Lanczos3);
            }

            let stem = source_path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or("image");
            let mut destination = directory.join(format!("{stem}.{extension}"));
            if destination.exists() {
                destination = directory.join(format!("{stem}-{index}.{extension}"));
            }
            if let Ok(source_canonical) = fs::canonicalize(&source_path) {
                if let Ok(destination_canonical) = fs::canonicalize(&destination) {
                    if source_canonical == destination_canonical {
                        return Err("The output would overwrite the source.".into());
                    }
                }
            }

            save_image(&image, &destination, requested_format, quality.unwrap_or(84))?;
            let bytes = fs::metadata(&destination)
                .map_err(|_| "The output size could not be read.".to_string())?
                .len();
            Ok(ImageResult {
                path: destination.to_string_lossy().to_string(),
                format: format_name(requested_format).into(),
                width: target_width,
                height: target_height,
                bytes,
            })
        })();

        match result {
            Ok(result) => results.push(BatchResult {
                source: source.clone(),
                path: Some(result.path),
                error: None,
                bytes: result.bytes,
                width: result.width,
                height: result.height,
            }),
            Err(error) => results.push(BatchResult {
                source: source.clone(),
                path: None,
                error: Some(error),
                bytes: 0,
                width: 0,
                height: 0,
            }),
        }
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/sample-image.png")
    }

    fn temp_path(extension: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "editfiles-image-{}-{stamp}.{extension}",
            std::process::id()
        ))
    }

    #[test]
    fn rasterizes_the_svg_fixture() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/sample.svg");
        let image = rasterize_svg(&fixture).expect("svg");
        assert!(image.width() > 0);
        assert!(image.height() > 0);
    }

    #[test]
    fn inspects_the_image_fixture() {
        let info = inspect_image_core(None, &fixture()).expect("fixture");
        assert_eq!(info.width, 1200);
        assert_eq!(info.height, 800);
        assert_eq!(info.format, "PNG");
    }

    #[test]
    fn saves_image_atomically() {
        let image = image::open(fixture()).expect("open fixture");
        let destination = temp_path("jpg");
        save_image(&image, &destination, ImageFormat::Jpeg, 80).expect("save jpg");
        assert!(destination.is_file());
        assert!(fs::metadata(&destination).expect("meta").len() > 0);
        let _ = fs::remove_file(destination);
    }

    #[test]
    fn batch_target_keeps_aspect_and_respects_upscale_guard() {
        assert_eq!(
            batch_target_dimensions(1200, 800, None, None, None, true, false)
                .expect("original"),
            (1200, 800)
        );

        let (width, height) =
            batch_target_dimensions(1200, 800, Some(600), Some(600), None, true, false)
                .expect("target");
        assert_eq!((width, height), (600, 400));

        let (width, height) =
            batch_target_dimensions(1200, 800, Some(2400), None, None, true, false)
                .expect("target");
        assert_eq!((width, height), (1200, 800));

        let (width, height) =
            batch_target_dimensions(1200, 800, Some(2400), None, None, true, true)
                .expect("target");
        assert_eq!((width, height), (2400, 1600));
    }

    #[test]
    fn processes_one_batch_image_and_writes_the_output() {
        let directory = std::env::temp_dir().join(format!(
            "editfiles-image-batch-output-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).expect("dir");
        let request = ImageBatchRequest {
            sources: vec![fixture().to_string_lossy().to_string()],
            destination_directory: directory.to_string_lossy().to_string(),
            width: Some(320),
            height: None,
            percent: None,
            preserve_aspect: true,
            allow_upscale: false,
            format: "webp".into(),
            quality: Some(75),
            ..Default::default()
        };
        let result = process_image_batch_item(
            None,
            &request.sources[0],
            &request,
            &directory,
            false,
            &|| false,
        )
        .expect("batch image");
        assert!(result.error.is_none());
        assert_eq!((result.width, result.height), (320, 213));
        let output = PathBuf::from(result.path.expect("path"));
        assert!(output.is_file());
        assert!(fs::metadata(&output).expect("meta").len() > 0);
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn batch_rotates_and_strips_images() {
        let directory = std::env::temp_dir().join(format!(
            "editfiles-image-batch-rotate-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).expect("dir");
        let source = fixture().to_string_lossy().to_string();
        let rotate = ImageBatchRequest {
            sources: vec![source.clone()],
            destination_directory: directory.to_string_lossy().to_string(),
            preserve_aspect: true,
            format: "source".into(),
            quarter_turns: 1,
            flip_horizontal: true,
            ..Default::default()
        };
        let rotated = process_image_batch_item(None, &source, &rotate, &directory, true, &|| false)
            .expect("rotate");
        assert_eq!((rotated.width, rotated.height), (800, 1200));
        assert!(rotated.path.as_deref().unwrap().ends_with("-rotated.png"));

        let strip = ImageBatchRequest { strip_metadata: true, ..rotate.clone() };
        let cleaned = process_image_batch_item(None, &source, &strip, &directory, true, &|| false)
            .expect("strip");
        assert_eq!((cleaned.width, cleaned.height), (1200, 800));
        assert!(cleaned.path.as_deref().unwrap().ends_with("-clean.png"));
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn decodes_and_converts_avif_fixture() {
        let directory = std::env::temp_dir().join(format!(
            "editfiles-avif-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).expect("dir");
        let avif_path = directory.join("sample.avif");
        let source_img = image::open(fixture()).expect("open png");
        save_image(&source_img, &avif_path, ImageFormat::Avif, 70).expect("encode avif");
        assert!(avif_path.is_file());

        let decoded = load(None, &avif_path).expect("decode avif");
        assert_eq!(decoded.dimensions(), (1200, 800));

        let info = inspect_image_core(None, &avif_path).expect("inspect avif");
        assert_eq!(info.format, "AVIF");
        assert_eq!((info.width, info.height), (1200, 800));

        let request = ImageBatchRequest {
            sources: vec![avif_path.to_string_lossy().to_string()],
            destination_directory: directory.to_string_lossy().to_string(),
            width: Some(300),
            height: None,
            percent: None,
            preserve_aspect: true,
            allow_upscale: false,
            format: "png".into(),
            quality: Some(85),
            ..Default::default()
        };
        let batch_item = process_image_batch_item(
            None,
            &request.sources[0],
            &request,
            &directory,
            false,
            &|| false,
        )
        .expect("batch avif");
        assert_eq!((batch_item.width, batch_item.height), (300, 200));
        let out_path = PathBuf::from(batch_item.path.expect("out path"));
        assert!(out_path.is_file());
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn cooperative_image_batch_cancel_writes_no_output() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let directory = std::env::temp_dir().join(format!(
            "editfiles-image-cancel-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).expect("dir");
        let request = ImageBatchRequest {
            sources: vec![fixture().to_string_lossy().to_string()],
            destination_directory: directory.to_string_lossy().to_string(),
            width: Some(600),
            height: None,
            percent: None,
            preserve_aspect: true,
            allow_upscale: false,
            format: "png".into(),
            quality: Some(85),
            ..Default::default()
        };
        // Trigger cancel right before the final atomic rename (after decode + resize + encode).
        let checks = AtomicUsize::new(0);
        let cancel_before_commit = || checks.fetch_add(1, Ordering::SeqCst) >= 4;
        let err = process_image_batch_item(
            None,
            &request.sources[0],
            &request,
            &directory,
            false,
            &cancel_before_commit,
        )
        .expect_err("must cancel before commit");
        assert_eq!(err, "Canceled.");
        let remaining: Vec<_> = fs::read_dir(&directory)
            .expect("read dir")
            .flatten()
            .collect();
        assert!(remaining.is_empty(), "expected no output or temp files, found {remaining:?}");
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn batch_destinations_do_not_collide() {
        let directory = std::env::temp_dir().join(format!(
            "editfiles-image-batch-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).expect("dir");
        fs::write(directory.join("clip-resized.png"), b"one").expect("one");
        let next = unique_batch_destination(&directory, "clip", "resized", "png");
        assert!(next.ends_with("clip-resized-2.png"));
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn strips_jpeg_exif_metadata_losslessly() {
        let directory = std::env::temp_dir().join(format!(
            "editfiles-exif-strip-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).expect("dir");
        let jpg_with_exif = directory.join("with-exif.jpg");
        let cleaned = directory.join("cleaned.jpg");

        let source_img = image::open(fixture()).expect("open png");
        save_image(&source_img, &jpg_with_exif, ImageFormat::Jpeg, 85).expect("save jpg");

        // Inject a synthetic EXIF APP1 (0xE1) and COM (0xFE) segment.
        let raw = fs::read(&jpg_with_exif).expect("read jpg");
        let mut jpeg = img_parts::jpeg::Jpeg::from_bytes(raw.into()).expect("parse jpg");
        jpeg.segments_mut().insert(
            1,
            img_parts::jpeg::JpegSegment::new_with_contents(
                0xE1,
                b"Exif\0\0SyntheticCameraGPSMetadata".to_vec().into(),
            ),
        );
        jpeg.segments_mut().insert(
            2,
            img_parts::jpeg::JpegSegment::new_with_contents(
                0xFE,
                b"Private comment".to_vec().into(),
            ),
        );
        let mut tagged = Vec::new();
        jpeg.encoder().write_to(&mut tagged).expect("write tagged");
        fs::write(&jpg_with_exif, &tagged).expect("save tagged");

        let result = strip_image_metadata_core(&jpg_with_exif, &cleaned).expect("strip exif");
        assert_eq!(result.removed, vec!["exif", "comment"]);
        assert!(result.after_bytes < result.before_bytes);

        let cleaned_bytes = fs::read(&cleaned).expect("read cleaned");
        assert!(
            !cleaned_bytes
                .windows(15)
                .any(|w| w == b"SyntheticCamera"),
            "EXIF payload must be stripped"
        );
        let decoded = image::open(&cleaned).expect("decode cleaned jpg");
        assert_eq!(decoded.dimensions(), (1200, 800));
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn strips_png_text_and_exif_metadata_losslessly() {
        let directory = std::env::temp_dir().join(format!(
            "editfiles-png-strip-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).expect("dir");
        let png_with_meta = directory.join("with-meta.png");
        let cleaned = directory.join("cleaned.png");

        let raw = fs::read(fixture()).expect("read fixture png");
        let mut png = img_parts::png::Png::from_bytes(raw.into()).expect("parse png");
        let insert_at = png.chunks().len().saturating_sub(1);
        png.chunks_mut().insert(
            insert_at,
            img_parts::png::PngChunk::new(*b"eXIf", b"II*\0SyntheticPngExif".to_vec().into()),
        );
        png.chunks_mut().insert(
            insert_at,
            img_parts::png::PngChunk::new(*b"tEXt", b"Author\0PrivateAuthor".to_vec().into()),
        );
        png.chunks_mut().insert(
            insert_at,
            img_parts::png::PngChunk::new(*b"iTXt", b"Comment\0\0\0\0\0PrivateNote".to_vec().into()),
        );
        let mut tagged = Vec::new();
        png.encoder().write_to(&mut tagged).expect("write tagged png");
        fs::write(&png_with_meta, &tagged).expect("save tagged png");

        let result = strip_image_metadata_core(&png_with_meta, &cleaned).expect("strip png");
        assert_eq!(result.removed, vec!["date", "text", "exif"]);
        assert!(result.after_bytes < result.before_bytes);

        let cleaned_bytes = fs::read(&cleaned).expect("read cleaned png");
        assert!(!cleaned_bytes.windows(16).any(|w| w == b"SyntheticPngExif"));
        assert!(!cleaned_bytes.windows(13).any(|w| w == b"PrivateAuthor"));
        let reparsed = img_parts::png::Png::from_bytes(cleaned_bytes.into()).expect("reparse png");
        assert!(reparsed.chunks().iter().all(|c| !matches!(
            c.kind(),
            [b'e', b'X', b'I', b'f']
                | [b't', b'E', b'X', b't']
                | [b'i', b'T', b'X', b't']
                | [b'z', b'T', b'X', b't']
        )));
        let decoded = image::open(&cleaned).expect("decode cleaned png");
        assert_eq!(decoded.dimensions(), (1200, 800));
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn strips_webp_exif_and_xmp_metadata_losslessly() {
        let directory = std::env::temp_dir().join(format!(
            "editfiles-webp-strip-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).expect("dir");
        let webp_with_meta = directory.join("with-meta.webp");
        let cleaned = directory.join("cleaned.webp");

        let source_img = image::open(fixture()).expect("open png");
        save_image(&source_img, &webp_with_meta, ImageFormat::WebP, 80).expect("save webp");

        let raw = fs::read(&webp_with_meta).expect("read webp");
        let mut webp = img_parts::webp::WebP::from_bytes(raw.into()).expect("parse webp");
        use img_parts::ImageEXIF;
        webp.set_exif(Some(b"II*\0SyntheticWebpExif".to_vec().into()));
        webp.chunks_mut().push(img_parts::riff::RiffChunk::new(
            *b"XMP ",
            img_parts::riff::RiffContent::Data(
                b"<x:xmpmeta>SyntheticWebpXmp</x:xmpmeta>".to_vec().into(),
            ),
        ));
        let mut tagged = Vec::new();
        webp.encoder().write_to(&mut tagged).expect("write tagged webp");
        fs::write(&webp_with_meta, &tagged).expect("save tagged webp");

        let result = strip_image_metadata_core(&webp_with_meta, &cleaned).expect("strip webp");
        assert_eq!(result.removed, vec!["exif", "xmp"]);
        assert!(result.after_bytes < result.before_bytes);

        let cleaned_bytes = fs::read(&cleaned).expect("read cleaned webp");
        assert!(!cleaned_bytes.windows(17).any(|w| w == b"SyntheticWebpExif"));
        assert!(!cleaned_bytes.windows(16).any(|w| w == b"SyntheticWebpXmp"));
        let decoded = image::open(&cleaned).expect("decode cleaned webp");
        assert_eq!(decoded.dimensions(), (1200, 800));
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn strip_metadata_rejects_mismatched_extension() {
        let directory = std::env::temp_dir().join(format!(
            "editfiles-strip-mismatch-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).expect("dir");
        let wrong_dest = directory.join("wrong.jpg");
        let err = strip_image_metadata_core(&fixture(), &wrong_dest)
            .expect_err("png stripped to .jpg must be rejected");
        assert!(err.contains(".png"), "expected .png guidance, got: {err}");
        assert!(!wrong_dest.exists());
        let _ = fs::remove_dir_all(directory);
    }
}
