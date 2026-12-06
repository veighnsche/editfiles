//! Native document-window details on macOS: the edited dot in the close button and the
//! represented file behind the title (⌘-click for the path, drag the proxy icon).
//! Other platforms have no equivalent, so these are no-ops there.

#[cfg(target_os = "macos")]
pub fn set_document_edited(window: &tauri::Window, edited: bool) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        if let Ok(pointer) = target.ns_window() {
            if pointer.is_null() {
                return;
            }
            // SAFETY: `ns_window` is the live NSWindow of this Tauri window, used on the main thread.
            let ns_window = unsafe { &*(pointer as *mut AnyObject) };
            let _: () = unsafe { msg_send![ns_window, setDocumentEdited: edited] };
        }
    });
}

#[cfg(target_os = "macos")]
pub fn set_represented_file(window: &tauri::WebviewWindow, path: &str) {
    let target = window.clone();
    let path = path.to_string();
    let _ = window.run_on_main_thread(move || {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        use objc2_foundation::NSString;
        if let Ok(pointer) = target.ns_window() {
            if pointer.is_null() {
                return;
            }
            let name = NSString::from_str(&path);
            // SAFETY: as above; NSString lives for the duration of the call.
            let ns_window = unsafe { &*(pointer as *mut AnyObject) };
            let _: () = unsafe { msg_send![ns_window, setRepresentedFilename: &*name] };
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn set_document_edited(_window: &tauri::Window, _edited: bool) {}

#[cfg(not(target_os = "macos"))]
pub fn set_represented_file(_window: &tauri::WebviewWindow, _path: &str) {}
