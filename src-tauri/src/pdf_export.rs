#[cfg(target_os = "macos")]
mod macos {
    use objc2::{
        define_class, msg_send,
        rc::Retained,
        runtime::{AnyClass, AnyObject, Bool},
        sel, AnyThread, DefinedClass,
    };
    use objc2_foundation::{NSObject, NSObjectProtocol, NSString};
    use objc2_web_kit::WKWebView;
    use std::ffi::c_void;
    use std::sync::Mutex;
    use tokio::sync::oneshot;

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

                    let _: () = msg_send![&*print_info, setTopMargin: 0.0_f64];
                    let _: () = msg_send![&*print_info, setBottomMargin: 0.0_f64];
                    let _: () = msg_send![&*print_info, setLeftMargin: 0.0_f64];
                    let _: () = msg_send![&*print_info, setRightMargin: 0.0_f64];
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
pub async fn export_pdf(window: tauri::WebviewWindow, path: String) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        macos::run_print_operation(window, Some(path)).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, path);
        Err("PDF export is only supported on macOS.".into())
    }
}

#[tauri::command]
pub async fn print_document(window: tauri::WebviewWindow) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        macos::run_print_operation(window, None).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Err("Printing is only supported on macOS.".into())
    }
}
