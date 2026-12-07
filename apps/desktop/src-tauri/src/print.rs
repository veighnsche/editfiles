//! Printing a PDF with PDFKit (docs/LARGE_FILES_PLAN.md 3.2 and 2.2).
//!
//! The system prints the real file: PDFKit draws vectors, so there is no page cap and no
//! rasterizing. Only macOS has PDFKit; other hosts keep their own print path.

use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
fn print_on_main(path: &Path, title: Option<&str>) -> Result<(), String> {
    use objc2::AnyThread;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSPrintInfo;
    use objc2_foundation::{NSString, NSURL};
    use objc2_pdf_kit::{PDFDocument, PDFPrintScalingMode};

    let marker = MainThreadMarker::new()
        .ok_or_else(|| "The print panel must open on the main thread.".to_string())?;
    let path_string = NSString::from_str(&path.to_string_lossy());
    let url = NSURL::fileURLWithPath(&path_string);
    // SAFETY: `PDFDocument` is created and used on the main thread, and `url` outlives the
    // initializer call.
    let document = unsafe { PDFDocument::initWithURL(PDFDocument::alloc(), &url) }
        .ok_or_else(|| "This PDF could not be read for printing.".to_string())?;
    let print_info = NSPrintInfo::sharedPrintInfo();
    // SAFETY: the document and print info are live, and this runs on the main thread.
    let operation = unsafe {
        document.printOperationForPrintInfo_scalingMode_autoRotate(
            Some(&print_info),
            PDFPrintScalingMode::PageScaleToFit,
            true,
            marker,
        )
    }
    .ok_or_else(|| "The print panel could not be prepared.".to_string())?;
    if let Some(title) = title {
        operation.setJobTitle(Some(&NSString::from_str(title)));
    }
    // This is the system print panel for the real document; cancelling it is not a failure.
    operation.runOperation();
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn print_on_main(_path: &Path, _title: Option<&str>) -> Result<(), String> {
    Err("Printing a PDF file is only available in the macOS app.".into())
}

#[tauri::command]
pub async fn print_pdf_file(
    app: tauri::AppHandle,
    path: String,
    title: Option<String>,
    job: Option<String>,
) -> Result<(), String> {
    let job = crate::jobs::Job::start(&app, job, None)?;
    let target: PathBuf = crate::documents::canonical_pdf(Path::new(&path))?;
    let title = title
        .map(|title| title.trim().to_string())
        .filter(|title| !title.is_empty())
        .or_else(|| {
            target
                .file_name()
                .and_then(|name| name.to_str())
                .map(|name| name.to_string())
        });
    job.started(None);
    job.check()?;

    #[cfg(target_os = "macos")]
    {
        let (sender, receiver) = std::sync::mpsc::channel();
        let printing_path = target.clone();
        app.run_on_main_thread(move || {
            let _ = sender.send(print_on_main(&printing_path, title.as_deref()));
        })
        .map_err(|_| "The print panel could not open.".to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            job.run(|_job| {
                receiver
                    .recv()
                    .map_err(|_| "The print panel could not open.".to_string())?
            })
        })
        .await
        .map_err(|_| "Printing stopped unexpectedly.".to_string())?
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, title);
        let result = print_on_main(&target, None);
        match &result {
            Ok(()) => job.finish(),
            Err(message) => job.fail(message),
        }
        result
    }
}
