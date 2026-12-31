//! Standalone test-only Win32 window. No CLI options, network or system input.
//! Run only in a private project created by the guards or first-use test.
#![windows_subsystem = "windows"]
use std::sync::atomic::{AtomicU32, Ordering};
use std::{env, fs, io::Write, ptr::null, thread, time::Duration};
type H = isize;

#[repr(C)]
struct Class {
    style: u32,
    procedure: unsafe extern "system" fn(H, u32, usize, H) -> H,
    class_extra: i32,
    extra: i32,
    instance: H,
    icon: H,
    cursor: H,
    background: H,
    menu: *const u16,
    name: *const u16,
}
#[repr(C)]
struct Message {
    window: H,
    id: u32,
    w: usize,
    l: H,
    time: u32,
    x: i32,
    y: i32,
    private: u32,
}
#[repr(C)]
struct Paint {
    dc: H,
    erase: i32,
    area: [i32; 4],
    restore: i32,
    incremental: i32,
    extra: [u8; 32],
}
#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(name: *const u16) -> H;
    fn GetCurrentThreadId() -> u32;
    fn QueryInformationJobObject(
        job: H,
        class: u32,
        data: *mut u32,
        size: u32,
        written: *mut u32,
    ) -> i32;
}
#[link(name = "user32")]
extern "system" {
    fn GetThreadDesktop(id: u32) -> H;
    fn CreateDesktopW(
        name: *const u16,
        device: *const u16,
        mode: *mut u8,
        flags: u32,
        access: u32,
        security: H,
    ) -> H;
    fn CloseDesktop(h: H) -> i32;
    fn GetUserObjectInformationW(h: H, id: i32, p: *mut u8, n: u32, used: *mut u32) -> i32;
    fn SetProcessDpiAwarenessContext(h: H) -> i32;
    fn RegisterClassW(class: *const Class) -> u16;
    fn CreateWindowExW(
        ex: u32,
        class: *const u16,
        title: *const u16,
        style: u32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        parent: H,
        menu: H,
        instance: H,
        p: H,
    ) -> H;
    fn ShowWindow(h: H, mode: i32) -> i32;
    fn DefWindowProcW(h: H, msg: u32, w: usize, l: H) -> H;
    fn GetMessageW(msg: *mut Message, h: H, low: u32, high: u32) -> i32;
    fn DispatchMessageW(msg: *const Message) -> H;
    fn SetTimer(h: H, id: usize, timeout: u32, callback: H) -> usize;
    fn InvalidateRect(h: H, rect: *const [i32; 4], erase: i32) -> i32;
    fn UpdateWindow(h: H) -> i32;
    fn BeginPaint(h: H, p: *mut Paint) -> H;
    fn EndPaint(h: H, p: *const Paint) -> i32;
    fn FillRect(dc: H, rect: *const [i32; 4], brush: H) -> i32;
    fn PostQuitMessage(code: i32);
}
#[link(name = "gdi32")]
extern "system" {
    fn CreateSolidBrush(color: u32) -> H;
    fn DeleteObject(h: H) -> i32;
    fn GdiFlush() -> i32;
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
unsafe fn private_desktop() -> bool {
    let desk = GetThreadDesktop(GetCurrentThreadId());
    let (mut name, mut used, mut input) = ([0u16; 64], 0u32, 1u32);
    if desk == 0
        || GetUserObjectInformationW(desk, 6, (&mut input as *mut u32).cast(), 4, &mut used) == 0
        || input != 0
        || used != 4
        || GetUserObjectInformationW(desk, 2, name.as_mut_ptr().cast(), 128, &mut used) == 0
    {
        return false;
    }
    let name = String::from_utf16_lossy(&name[..name.iter().position(|c| *c == 0).unwrap_or(0)]);
    name.strip_prefix("QuietControl-")
        .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn receipt(msg: &str) {
    if let Ok(mut file) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open("events.txt")
    {
        let _ = writeln!(file, "{} {msg}", std::process::id());
        let _ = file.sync_all();
    }
}
static TRACE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
static FRAME: AtomicU32 = AtomicU32::new(0);
fn trace(stage: &str, message: u32) {
    if TRACE.get() != Some(&true) {
        return;
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_micros();
    let mut f = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open("draw.log")
        .unwrap();
    writeln!(
        f,
        "{now} {message} {stage} {}",
        FRAME.load(Ordering::Relaxed)
    )
    .unwrap();
}
unsafe fn paint(dc: H, message: u32) {
    // A fixed pair of colors and a per-process marker for stale-frame tests.
    trace("begin", message);
    let pid = std::process::id();
    for (left, right, color) in [
        (0, 128, 0xc76518),
        (128, 256, 0xfcfaf8),
        (256, 384, 0x374dd9),
    ] {
        let brush = CreateSolidBrush(color);
        FillRect(dc, &[left, 0, right, 192], brush);
        DeleteObject(brush);
    }
    if TRACE.get() == Some(&true) {
        let current = FRAME.load(Ordering::Relaxed);
        for i in 0..16 {
            let brush = CreateSolidBrush(if current & (1 << i) == 0 {
                0x101010
            } else {
                0xf0f0f0
            });
            FillRect(dc, &[i * 24, 108, (i + 1) * 24, 136], brush);
            DeleteObject(brush);
        }
    }
    for i in 0..32 {
        let brush = CreateSolidBrush(if pid & (1 << i) == 0 {
            0x101010
        } else {
            0xf0f0f0
        });
        FillRect(dc, &[i * 12, 150, (i + 1) * 12, 182], brush);
        DeleteObject(brush);
        if i == 8 && TRACE.get() == Some(&true) {
            GdiFlush();
            trace("partial", message);
            thread::sleep(Duration::from_millis(24));
        }
    }
    GdiFlush();
    trace("end", message);
}
unsafe extern "system" fn procedure(h: H, msg: u32, w: usize, l: H) -> H {
    match msg {
        0x113 if TRACE.get() == Some(&true) && w == 1 => {
            let next = FRAME.load(Ordering::Relaxed) + 1;
            if std::path::Path::new(&format!("frame-{next}.request")).is_file() {
                FRAME.store(next, Ordering::Relaxed);
                // Publish only after a real repaint. Captures must show this
                // marker, even if PrintWindow requests another slow repaint.
                if InvalidateRect(h, null(), 0) != 0 && UpdateWindow(h) != 0 {
                    fs::write(
                        format!("frame-{next}.ready"),
                        std::process::id().to_string(),
                    )
                    .unwrap();
                }
            }
            0
        }
        0x0f => {
            let mut p = std::mem::zeroed();
            let dc = BeginPaint(h, &mut p);
            if dc != 0 {
                paint(dc, msg);
            }
            EndPaint(h, &p);
            0
        }
        0x317 | 0x318 => {
            paint(w as H, msg);
            0
        }
        0x201 => {
            receipt("down");
            0
        }
        0x202 => {
            receipt("commit");
            if fs::read_to_string("surface.mode").as_deref().ok() == Some("delayed") {
                thread::sleep(Duration::from_millis(2100));
            }
            0
        }
        0x102 => {
            receipt("character");
            0
        }
        2 => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(h, msg, w, l),
    }
}
fn main() {
    if !unsafe { private_desktop() } || env::args_os().len() != 1 {
        return;
    }
    let Ok(dir) = env::current_dir() else {
        return;
    };
    let Ok(exe) = env::current_exe() else {
        return;
    };
    if exe.parent() != Some(dir.as_path())
        || !dir.ends_with("project")
        || !dir
            .parent()
            .and_then(|p| p.file_name())
            .is_some_and(|s| s.to_string_lossy().starts_with("guards-"))
    {
        return;
    }
    let mode = fs::read_to_string("surface.mode");
    #[cfg(first_use)]
    if mode.as_deref().ok() != Some("check") {
        return;
    }
    if mode.as_deref().ok() == Some("launcher") {
        let id = std::process::id();
        // Exercise the same UI limits as a project whose own sandbox needs
        // another desktop. Do not switch desktops, even on unexpected success.
        let (mut flags, mut size) = (0, 0);
        let name = wide(&format!("QC-Guard-Child-{id}"));
        let error = unsafe {
            assert_ne!(QueryInformationJobObject(0, 4, &mut flags, 4, &mut size), 0);
            assert_eq!(size, 4);
            let desk = CreateDesktopW(name.as_ptr(), null(), std::ptr::null_mut(), 0, 0xc7, 0);
            if desk != 0 {
                CloseDesktop(desk);
                0
            } else {
                std::io::Error::last_os_error().raw_os_error().unwrap_or(-1)
            }
        };
        fs::write(format!("desktop-{id}.txt"), format!("{flags} {error}")).unwrap();
        fs::write(format!("launcher-{id}.ready"), id.to_string()).unwrap();
        let signal = format!("exit-{id}.request");
        for _ in 0..300 {
            if std::path::Path::new(&signal).is_file() {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        std::process::exit(7);
    }
    TRACE.set(mode.as_deref().ok() == Some("frames")).unwrap();
    let class = match mode.as_deref() {
        Ok("frames") => "Chrome_WidgetWin_1",
        Ok("readonly") => "Chrome_WidgetWin_1",
        #[cfg(first_use)]
        Ok("check") => "QCReceiptWindow",
        Ok("delayed") => "QCReceiptWindow",
        _ => return,
    };
    unsafe {
        SetProcessDpiAwarenessContext(-4);
        let instance = GetModuleHandleW(null());
        let name = wide(class);
        let cls = Class {
            style: 0,
            procedure,
            class_extra: 0,
            extra: 0,
            instance,
            icon: 0,
            cursor: 0,
            background: 0,
            menu: null(),
            name: name.as_ptr(),
        };
        if RegisterClassW(&cls) == 0 {
            return;
        }
        let title = wide(&format!("QC Guard {}", std::process::id()));
        let window = CreateWindowExW(
            0,
            name.as_ptr(),
            title.as_ptr(),
            0x80000000,
            32,
            32,
            384,
            192,
            0,
            0,
            instance,
            0,
        );
        if window == 0 {
            return;
        }
        ShowWindow(window, 4);
        if TRACE.get() == Some(&true) && SetTimer(window, 1, 15, 0) == 0 {
            return;
        }
        let mut msg = std::mem::zeroed();
        while GetMessageW(&mut msg, 0, 0, 0) > 0 {
            DispatchMessageW(&msg);
        }
    }
}
