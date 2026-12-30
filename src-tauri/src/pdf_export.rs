#[cfg(target_os = "macos")]
mod macos {
    use objc2::{
        define_class, msg_send,
        rc::Retained,
        runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel},
        sel, AnyThread, DefinedClass,
    };
    use objc2_foundation::{NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString};
    use objc2_web_kit::WKWebView;
    use std::ffi::c_void;
    use std::sync::Mutex;
    use tokio::sync::oneshot;

    const PAGE_MARGIN: f64 = 18.0 * 72.0 / 25.4;

    unsafe fn paint_page(view: &AnyObject, size: NSSize, red: f64, green: f64, blue: f64) {
        let (Some(color_class), Some(path_class)) =
            (AnyClass::get(c"NSColor"), AnyClass::get(c"NSBezierPath"))
        else {
            return;
        };
        unsafe {
            let original: NSRect = msg_send![view, frame];
            let page = NSRect::new(NSPoint::new(0.0, 0.0), size);
            let color: *mut AnyObject = msg_send![
                color_class,
                colorWithSRGBRed: red / 255.0,
                green: green / 255.0,
                blue: blue / 255.0,
                alpha: 1.0_f64
            ];
            let _: () = msg_send![view, setFrame: page];
            let _: () = msg_send![color, setFill];
            let _: () = msg_send![path_class, fillRect: page];
            let _: () = msg_send![view, setFrame: original];
        }
    }

    unsafe extern "C-unwind" fn paint_light_page(view: &AnyObject, _selector: Sel, size: NSSize) {
        unsafe { paint_page(view, size, 253.0, 252.0, 248.0) }
    }

    unsafe extern "C-unwind" fn paint_dark_page(view: &AnyObject, _selector: Sel, size: NSSize) {
        unsafe { paint_page(view, size, 39.0, 45.0, 59.0) }
    }

    unsafe fn paint_page_margins(view: &AnyObject, dark: bool) -> Result<(), String> {
        let name = if dark {
            c"InknbDarkPrintView"
        } else {
            c"InknbLightPrintView"
        };
        let class = match AnyClass::get(name) {
            Some(class) => class,
            None => {
                let mut builder = ClassBuilder::new(name, view.class())
                    .ok_or("Could not prepare the PDF page background.")?;
                let paint = if dark {
                    paint_dark_page as unsafe extern "C-unwind" fn(_, _, _)
                } else {
                    paint_light_page as unsafe extern "C-unwind" fn(_, _, _)
                };
                unsafe { builder.add_method(sel!(drawPageBorderWithSize:), paint) };
                builder.register()
            }
        };
        unsafe { AnyObject::set_class(view, class) };
        Ok(())
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[ivars = Mutex<Option<oneshot::Sender<Result<bool, String>>>>]
        struct PdfExportDelegate;

        unsafe impl NSObjectProtocol for PdfExportDelegate {}

        impl PdfExportDelegate {
            #[unsafe(method(printOperationDidRun:success:contextInfo:))]
            fn did_run(
                &self,
                _operation: *mut AnyObject,
                success: Bool,
                context_info: *mut c_void,
            ) {
                if let Ok(mut slot) = self.ivars().lock() {
                    if let Some(sender) = slot.take() {
                        let _ = sender.send(Ok(success.as_bool()));
                    }
                }
                if !context_info.is_null() {
                    let _ = unsafe { Retained::from_raw(context_info.cast::<PdfExportDelegate>()) };
                }
            }
        }
    );

    pub async fn run_print_operation(
        window: tauri::WebviewWindow,
        save_path: Option<String>,
        dark: bool,
    ) -> Result<bool, String> {
        let (sender, receiver) = oneshot::channel::<Result<bool, String>>();
        let sender = Mutex::new(Some(sender));

        window
            .with_webview(move |platform| {
                let fail = |message: &str| {
                    if let Ok(mut slot) = sender.lock() {
                        if let Some(tx) = slot.take() {
                            let _ = tx.send(Err(message.into()));
                        }
                    }
                };

                unsafe {
                    let webview = &*(platform.inner() as *mut WKWebView);
                    let ns_window: *mut AnyObject = msg_send![webview, window];
                    if ns_window.is_null() {
                        fail("Could not find the active window for PDF export.");
                        return;
                    }

                    let Some(print_info_class) = AnyClass::get(c"NSPrintInfo") else {
                        fail("NSPrintInfo is unavailable on this system.");
                        return;
                    };
                    let shared_info: *mut AnyObject = msg_send![print_info_class, sharedPrintInfo];
                    if shared_info.is_null() {
                        fail("Could not read macOS print configuration.");
                        return;
                    }
                    let print_info: Option<Retained<AnyObject>> = msg_send![shared_info, copy];
                    let Some(print_info) = print_info else {
                        fail("Could not copy macOS print configuration.");
                        return;
                    };

                    let dict: *mut AnyObject = msg_send![&*print_info, dictionary];
                    if !dict.is_null() {
                        if let Some(number_class) = AnyClass::get(c"NSNumber") {
                            let no_value: *mut AnyObject =
                                msg_send![number_class, numberWithBool: Bool::NO];
                            let header_key = NSString::from_str("NSPrintHeaderAndFooter");
                            let _: () = msg_send![dict, setObject: no_value, forKey: &*header_key];
                        }

                        if let Some(path) = &save_path {
                            let Some(url_class) = AnyClass::get(c"NSURL") else {
                                fail("NSURL is unavailable on this system.");
                                return;
                            };
                            let ns_path = NSString::from_str(path);
                            let file_url: *mut AnyObject =
                                msg_send![url_class, fileURLWithPath: &*ns_path];
                            if file_url.is_null() {
                                fail("Could not create destination URL for PDF export.");
                                return;
                            }
                            let disposition_key = NSString::from_str("NSJobDisposition");
                            let save_job = NSString::from_str("NSPrintSaveJob");
                            let _: () =
                                msg_send![dict, setObject: &*save_job, forKey: &*disposition_key];

                            let saving_url_key = NSString::from_str("NSJobSavingURL");
                            let _: () =
                                msg_send![dict, setObject: file_url, forKey: &*saving_url_key];
                        }
                    }

                    let _: () = msg_send![&*print_info, setTopMargin: PAGE_MARGIN];
                    let _: () = msg_send![&*print_info, setBottomMargin: PAGE_MARGIN];
                    let _: () = msg_send![&*print_info, setLeftMargin: PAGE_MARGIN];
                    let _: () = msg_send![&*print_info, setRightMargin: PAGE_MARGIN];
                    let _: () = msg_send![&*print_info, setHorizontalPagination: 1_isize];
                    let _: () = msg_send![&*print_info, setVerticalPagination: 0_isize];
                    let _: () = msg_send![&*print_info, setVerticallyCentered: Bool::NO];
                    let _: () = msg_send![&*print_info, setHorizontallyCentered: Bool::NO];

                    let operation: Option<Retained<AnyObject>> =
                        msg_send![webview, printOperationWithPrintInfo: &*print_info];
                    let Some(operation) = operation else {
                        fail("Could not start macOS print operation.");
                        return;
                    };

                    let print_view: *mut AnyObject = msg_send![&*operation, view];
                    let Some(print_view) = print_view.as_ref() else {
                        fail("Could not prepare the document for printing.");
                        return;
                    };
                    if let Err(message) = paint_page_margins(print_view, dark) {
                        fail(&message);
                        return;
                    }

                    let show_panel = Bool::new(save_path.is_none());
                    let _: () = msg_send![&*operation, setShowsPrintPanel: show_panel];
                    let _: () = msg_send![&*operation, setShowsProgressPanel: show_panel];

                    let tx = sender.lock().ok().and_then(|mut slot| slot.take());
                    let delegate: Retained<PdfExportDelegate> = {
                        let allocated = PdfExportDelegate::alloc().set_ivars(Mutex::new(tx));
                        msg_send![super(allocated), init]
                    };
                    let raw_delegate = Retained::into_raw(delegate);
                    let _: () = msg_send![
                        &*operation,
                        runOperationModalForWindow: ns_window,
                        delegate: raw_delegate,
                        didRunSelector: sel!(printOperationDidRun:success:contextInfo:),
                        contextInfo: raw_delegate.cast::<c_void>()
                    ];
                }
            })
            .map_err(|error| error.to_string())?;

        receiver
            .await
            .map_err(|_| "PDF export was interrupted.".to_string())?
    }
}

#[tauri::command]
pub async fn export_pdf(
    window: tauri::WebviewWindow,
    path: String,
    dark: bool,
) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        macos::run_print_operation(window, Some(path), dark).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, path, dark);
        Err("PDF export is only supported on macOS.".into())
    }
}

#[tauri::command]
pub async fn print_document(window: tauri::WebviewWindow, dark: bool) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        macos::run_print_operation(window, None, dark).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, dark);
        Err("Printing is only supported on macOS.".into())
    }
}
