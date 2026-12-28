use std::{
    io::Cursor,
    sync::mpsc,
    time::{Duration, Instant},
};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    core::{Interface, PCWSTR},
    Win32::{
        Foundation::{HWND, RECT},
        System::Com::{
            CoInitializeEx, CoUninitialize, StructuredStorage::CreateStreamOnHGlobal,
            COINIT_APARTMENTTHREADED, STREAM_SEEK_SET,
        },
    },
};

pub struct Browser {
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
                right: 128,
                bottom: 32,
            })
            .unwrap();
        controller.SetIsVisible(true).unwrap();
        let view = controller.CoreWebView2().unwrap();
        let settings = view.Settings().unwrap();
        settings.SetAreDevToolsEnabled(false).unwrap();
        settings.SetAreDefaultContextMenusEnabled(false).unwrap();
        settings.SetAreHostObjectsAllowed(false).unwrap();
        let mut pid = 0;
        view.BrowserProcessId(&mut pid).unwrap();
        eprintln!("WebView2 browser PID {pid}");
        let mut token = 0;
        let handler = ProcessFailedEventHandler::create(Box::new(|_, args| {
            if let Some(a) = args {
                let mut kind = Default::default();
                let mut reason = Default::default();
                let mut code = 0;
                if let Ok(detail) = a.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                    if a.ProcessFailedKind(&mut kind).is_ok()
                        && detail.Reason(&mut reason).is_ok()
                        && detail.ExitCode(&mut code).is_ok()
                    {
                        eprintln!(
                            "WebView2 failure kind={} reason={} code={code}",
                            kind.0, reason.0
                        );
                        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                            && reason == COREWEBVIEW2_PROCESS_FAILED_REASON_LAUNCH_FAILED
                            && code == 18
                        {
                            std::process::exit(42);
                        }
                    }
                }
            }
            eprintln!("browser process failure");
            std::process::exit(41)
        }));
        view.add_ProcessFailed(&handler, &mut token).unwrap();
        Self {
            view,
            controller,
            pid,
        }
    }
    pub unsafe fn frame(&self, i: usize) -> Vec<u8> {
        if i == 0 {
            let (tx, rx) = mpsc::channel();
            let cb = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                let mut ok = Default::default();
                if let Some(a) = args {
                    a.IsSuccess(&mut ok)?;
                }
                let _ = tx.send(ok.as_bool());
                Ok(())
            }));
            let mut token = 0;
            self.view.add_NavigationCompleted(&cb, &mut token).unwrap();
            let html = r#"<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{margin:0}input{position:absolute;opacity:0}div{height:100vh;background:linear-gradient(to right,#dc4820 50%,#2468d0 50%)}input:checked+div{transform:scaleX(-1)}</style><input type=checkbox id=toggle><div></div>"#;
            let text = CoTaskMemPWSTR::from(html);
            self.view
                .NavigateToString(*text.as_ref().as_pcwstr())
                .unwrap();
            assert!(wait_with_pump(rx).unwrap());
            self.view.remove_NavigationCompleted(token).unwrap();
        }
        // Only this compiled-in local page. Never accept external script or URL.
        let view = self.view.clone();
        let (tx, rx) = mpsc::channel();
        ExecuteScriptCompletedHandler::wait_for_async_operation(
            Box::new(move |cb| {
                let js = CoTaskMemPWSTR::from(match i {
                    0 => "document.querySelector('#toggle').checked",
                    1 => "(()=>{const t=document.querySelector('#toggle');if(t.checked)return null;t.click();return t.checked})()",
                    2 => "(()=>{const t=document.querySelector('#toggle');if(!t.checked)return null;t.click();return t.checked})()",
                    _ => unreachable!(),
                });
                view.ExecuteScript(*js.as_ref().as_pcwstr(), &cb).map_err(Error::WindowsError)
            }),
            Box::new(move |hr, value| {hr?; let _ = tx.send(value); Ok(())}),
        ).expect("controlled DOM readback");
        assert_eq!(rx.recv().unwrap(), if i == 1 { "true" } else { "false" });
        eprintln!("DOM verified step={i}");
        for _ in 0..15 {
            let until = Instant::now() + Duration::from_millis(80);
            while Instant::now() < until {
                crate::probe::pump();
                std::thread::sleep(Duration::from_millis(4));
            }
            let stream = CreateStreamOnHGlobal(Default::default(), true).unwrap();
            let dst = stream.clone();
            let view = self.view.clone();
            CapturePreviewCompletedHandler::wait_for_async_operation(
                Box::new(move |cb| {
                    view.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &dst, &cb)
                        .map_err(Error::WindowsError)
                }),
                Box::new(|hr| hr),
            )
            .expect("CapturePreview PNG");
            stream.Seek(0, STREAM_SEEK_SET, None).unwrap();
            let mut buf = vec![0u8; 1_000_000];
            let mut n = 0;
            stream
                .Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut n))
                .ok()
                .unwrap();
            buf.truncate(n as usize);
            if check_png(&buf, i) {
                return buf;
            }
        }
        panic!("preview did not match the two expected CSS colors");
    }
}
impl Drop for Browser {
    fn drop(&mut self) {
        unsafe {
            self.controller.Close().unwrap();
        }
    }
}
pub unsafe fn finish() {
    CoUninitialize();
}
fn expected(i: usize, left: bool) -> [u8; 3] {
    if left ^ (i == 1) {
        [220, 72, 32]
    } else {
        [36, 104, 208]
    }
}
fn near(rgb: &[u8], target: [u8; 3]) -> bool {
    rgb.iter().zip(target).all(|(&a, b)| a.abs_diff(b) <= 5)
}
fn check_png(bytes: &[u8], i: usize) -> bool {
    let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
    let n = reader.output_buffer_size().unwrap();
    assert!(n <= 1_000_000);
    let mut pixels = vec![0; n];
    let out = reader.next_frame(&mut pixels).unwrap();
    let (w, h) = (out.width as usize, out.height as usize);
    let stride = out.color_type.samples();
    assert!(
        w >= 32 && h >= 8 && (stride == 3 || stride == 4) && out.bit_depth == png::BitDepth::Eight
    );
    [1, 2, 3].into_iter().all(|y| {
        [1, 3].into_iter().all(|x| {
            let k = (y * h / 4 * w + x * w / 4) * stride;
            (stride == 3 || pixels[k + 3] == 255) && near(&pixels[k..k + 3], expected(i, x == 1))
        })
    })
}
pub fn verify(bytes: &[u8], i: usize) {
    assert!(check_png(bytes, i));
    println!(
        "browser frame {i}: {} PNG bytes, six CSS samples verified",
        bytes.len()
    );
}
pub fn matches_web(frames: &[Vec<u32>]) -> bool {
    frames.iter().enumerate().all(|(i, p)| {
        [8, 16, 24].into_iter().all(|y| {
            [32, 96]
                .into_iter()
                .all(|x| near(&p[y * 128 + x].to_le_bytes()[..3], expected(i, x == 32)))
        })
    })
}
