use crate::files::{canonical_file, finish_atomic, refuse_same_path, temp_sibling_with_ext};
use image::{DynamicImage, GenericImageView, ImageFormat, imageops::FilterType};
use serde::Serialize;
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
pub struct BatchResult {
    pub source: String,
    pub path: Option<String>,
    pub error: Option<String>,
    pub bytes: u64,
    pub width: u32,
    pub height: u32,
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
    let buffer = image::RgbaImage::from_raw(width, height, pixmap.data().to_vec())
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

fn load(app: Option<&AppHandle>, path: &Path) -> Result<DynamicImage, String> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if extension == "svg" {
        return rasterize_svg(path);
    }
    if extension == "heic" || extension == "heif" {
        let app = app.ok_or_else(|| "HEIC preview needs the desktop app.".to_string())?;
        let converted = convert_heic(app, path)?;
        return image::open(&converted)
            .map_err(|_| "The HEIC image could not be decoded.".to_string());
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
        _ => image
            .save_with_format(&temp, format)
            .map_err(|_| "The image could not be encoded.".to_string()),
    };

    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(error);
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

    let (image, renderable) = if extension == "svg" {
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
        (image, renderable)
    } else if extension == "heic" || extension == "heif" {
        let app = app.ok_or_else(|| "HEIC preview needs the desktop app.".to_string())?;
        let converted = convert_heic(app, &canonical)?;
        let image = image::open(&converted)
            .map_err(|_| "The HEIC image could not be decoded.".to_string())?;
        (image, converted)
    } else {
        let image = image::open(&canonical).map_err(|_| {
            "This image could not be decoded. The format may need an optional codec.".to_string()
        })?;
        (image, canonical.clone())
    };

    let (width, height) = image.dimensions();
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
        alpha: image.color().has_alpha(),
    })
}

#[tauri::command]
pub fn inspect_image(app: AppHandle, path: String) -> Result<ImageInfo, String> {
    if let Ok(canonical) = canonical_file(Path::new(&path)) {
        let _ = app.asset_protocol_scope().allow_file(&canonical);
    }
    inspect_image_core(Some(&app), Path::new(&path))
}

#[tauri::command]
pub fn resize_image(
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
pub fn crop_image(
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
pub fn rotate_image(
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
pub fn encode_image(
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

#[tauri::command]
pub fn batch_resize_images(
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

}
