#[path = "../web-scope.rs"]
#[allow(dead_code)]
mod web_scope;
use std::sync::mpsc;
use std::{
    cell::{Cell, OnceCell},
    rc::Rc,
};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    core::{Interface, PCWSTR},
    Win32::{
        Foundation::{HWND, RECT},
        System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED},
    },
};

pub struct Browser {
    scope: Rc<OnceCell<web_scope::Scope>>,
    blocked: Rc<Cell<bool>>,
    pub pid: u32,
    view: ICoreWebView2,
    controller: ICoreWebView2Controller,
}

impl Browser {
    pub unsafe fn new(w: isize) -> Self {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
        let folder = std::env::current_dir().unwrap().join("profile");
        assert!(!folder.exists());
        let (tx, rx) = mpsc::channel();
        CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
            Box::new(move |cb| {
                let dir = CoTaskMemPWSTR::from(folder.to_str().unwrap());
                let opt = CoreWebView2EnvironmentOptions::default();
                opt.set_additional_browser_arguments(
                    "--disable-background-networking --disable-sync --no-first-run".into(),
                );
                let opts: ICoreWebView2EnvironmentOptions = opt.into();
                CreateCoreWebView2EnvironmentWithOptions(
                    PCWSTR::null(),
                    *dir.as_ref().as_pcwstr(),
                    &opts,
                    &cb,
                )
                .map_err(Error::WindowsError)
            }),
            Box::new(move |hr, env| {
                hr?;
                let _ = tx.send(env);
                Ok(())
            }),
        )
        .expect("create WebView2 environment");
        let env = rx.recv().unwrap().unwrap();
        let (tx, rx) = mpsc::channel();
        CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
            Box::new(move |cb| {
                env.CreateCoreWebView2Controller(HWND(w as _), &cb)
                    .map_err(Error::WindowsError)
            }),
            Box::new(move |hr, c| {
                hr?;
                let _ = tx.send(c);
                Ok(())
            }),
        )
        .expect("create WebView2 controller");
        let controller = rx.recv().unwrap().unwrap();
        controller
            .SetBounds(RECT {
                left: 0,
                top: 0,
                right: 1024,
                bottom: 768,
            })
            .unwrap();
        controller.SetIsVisible(true).unwrap();
        let view = controller.CoreWebView2().unwrap();
        let settings = view.Settings().unwrap();
        settings.SetAreDevToolsEnabled(false).unwrap();
        settings.SetAreDefaultContextMenusEnabled(false).unwrap();
        settings.SetAreHostObjectsAllowed(false).unwrap();
        settings.SetAreDefaultScriptDialogsEnabled(false).unwrap();
        let mut token = 0;
        let scope = Rc::new(OnceCell::<web_scope::Scope>::new());
        let allowed = scope.clone();
        let blocked = Rc::new(Cell::new(false));
        let blocked_nav = blocked.clone();
        view.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(a) = args {
                    let mut uri = windows::core::PWSTR::null();
                    let read = a.Uri(&mut uri).is_ok();
                    let url = take_pwstr(uri);
                    let ok = allowed
                        .get()
                        .map_or(url == "about:blank", |s| s.allows(&url));
                    if !read || !ok || blocked_nav.get() {
                        blocked_nav.set(true);
                        a.SetCancel(true)?;
                    }
                }
                Ok(())
            })),
            &mut token,
        )
        .unwrap();
        view.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(a) = args {
                    a.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .unwrap();
        let blocked_download = blocked.clone();
        view.cast::<ICoreWebView2_4>()
            .unwrap()
            .add_DownloadStarting(
                &DownloadStartingEventHandler::create(Box::new(move |_, a| {
                    blocked_download.set(true);
                    if let Some(a) = a {
                        a.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            )
            .unwrap();
        let blocked_popup = blocked.clone();
        view.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, a| {
                blocked_popup.set(true);
                if let Some(a) = a {
                    a.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .unwrap();
        let mut pid = 0;
        view.BrowserProcessId(&mut pid).unwrap();
        eprintln!("WebView2 browser PID {pid}");
        Self {
            scope,
            blocked,
            view,
            controller,
            pid,
        }
    }
    unsafe fn call(&self, method: &str, args: String) -> serde_json::Value {
        let view = self.view.clone();
        let (tx, rx) = mpsc::channel();
        let method = method.to_owned();
        let res = CallDevToolsProtocolMethodCompletedHandler::wait_for_async_operation(
            Box::new(move |cb| {
                let name = CoTaskMemPWSTR::from(method.as_str());
                let params = CoTaskMemPWSTR::from(args.as_str());
                view.CallDevToolsProtocolMethod(
                    *name.as_ref().as_pcwstr(),
                    *params.as_ref().as_pcwstr(),
                    &cb,
                )
                .map_err(Error::WindowsError)
            }),
            Box::new(move |hr, value| {
                hr?;
                let _ = tx.send(value);
                Ok(())
            }),
        );
        if res.is_err() {
            return serde_json::Value::Null;
        }
        serde_json::from_str(&rx.recv().unwrap()).unwrap_or_default()
    }
}
#[allow(dead_code)]
mod host {
    include!("../station-probe.rs");
    include!("../web-win.rs");
    use std::io::{BufRead, Read, Write};
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
    };
    pub unsafe fn run() {
        let a: Vec<_> = env::args().collect();
        assert!(!env::vars_os().any(|(k, _)| k
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("WEBVIEW2_")));
        assert!(a.len() == 3 && valid(&a[1]) && valid(&a[2]) && !token_info().0);
        verify_station(GetProcessWindowStation());
        verify_name(GetProcessWindowStation(), &format!("QCProbe-{}", a[1]));
        verify_name(
            GetThreadDesktop(GetCurrentThreadId()),
            &format!("QuietControl-{}", a[2]),
        );
        let mut member = 0;
        check(IsProcessInJob(-1, 0, &mut member));
        assert_eq!(member, 1);
        let w = handle(CreateWindowExW(
            0,
            wide("STATIC").as_ptr(),
            wide("").as_ptr(),
            0x90000000,
            10,
            10,
            1024,
            768,
            0,
            0,
            0,
            0,
        ));
        let b = super::Browser::new(w);
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut input = io::stdin().lock();
            loop {
                let mut data = Vec::new();
                if (&mut input).take(100000).read_until(0, &mut data).is_err()
                    || data.pop() != Some(0)
                {
                    break;
                }
                if tx.send(data).is_err() {
                    break;
                }
            }
        });
        loop {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let data = match rx.recv_timeout(Duration::from_millis(5)) {
                Ok(data) => data,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                _ => continue,
            };
            let q: serde_json::Value = serde_json::from_slice(&data).unwrap();
            let method = q["method"].as_str().unwrap();
            assert!(matches!(
                method,
                "Page.enable"
                    | "Page.navigate"
                    | "Page.getFrameTree"
                    | "Page.createIsolatedWorld"
                    | "Page.captureScreenshot"
                    | "Runtime.evaluate"
                    | "Emulation.setDeviceMetricsOverride"
                    | "Page.setDownloadBehavior"
            ));
            if method == "Page.navigate" {
                let initial = q["params"]["url"]
                    .as_str()
                    .and_then(super::web_scope::Scope::new);
                if initial.is_none_or(|s| b.scope.set(s).is_err()) {
                    b.blocked.set(true);
                }
            }
            let value = if b.blocked.get() {
                serde_json::Value::Null
            } else {
                b.call(method, q["params"].to_string())
            };
            let result = if b.blocked.get() {
                serde_json::json!({"id":q["id"],"blocked":true})
            } else if value.is_null() {
                serde_json::json!({"id":q["id"],"error":true})
            } else {
                serde_json::json!({"id":q["id"],"result":value})
            };
            let mut out = io::stdout().lock();
            write!(out, "{result}\0").unwrap();
            out.flush().unwrap();
        }
        b.controller.Close().unwrap();
    }
}
fn main() {
    unsafe { host::run() }
}
