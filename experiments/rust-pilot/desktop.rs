//! Windows x64 research probe. Build with rustc --edition 2021 -O desktop.rs.
//! Spawn hidden with redirected stdio and a fresh 32-hex QUIETCONTROL_WATCH_TEST.
//! One JSON line on startup, then one per idle/status/open/click/close/exit.
//! close retires only the counter. background, width, height and desktopId
//! identify this private desktop for an independent read-only DWM test.
#![windows_subsystem = "windows"]
#![allow(non_snake_case)]

use std::{ffi::c_void, io::{self, BufRead, Write}, ptr::{null, null_mut}, sync::mpsc, thread};

type Handle = isize;
type Result<T> = std::result::Result<T, &'static str>;
const WAKE: u32 = 0x8001; // WM_APP + 1
const BUTTON: isize = 1;
const COUNTER: isize = 2;
const NO_ACTIVATE: u32 = 0x08000000;

#[repr(C)]
struct WndClass {
    style: u32,
    proc: unsafe extern "system" fn(Handle, u32, usize, isize) -> isize,
    class_extra: i32,
    window_extra: i32,
    instance: Handle,
    icon: Handle,
    cursor: Handle,
    brush: Handle,
    menu: *const u16,
    name: *const u16,
}
#[repr(C)]
struct Msg {
    hwnd: Handle, id: u32, wp: usize, lp: isize, time: u32, x: i32, y: i32, private: u32,
}
#[repr(C)]
#[derive(Default)]
struct Rect { left: i32, top: i32, right: i32, bottom: i32 }
#[repr(C)]
struct Paint {
    dc: Handle, erase: i32, area: Rect, restore: i32, incremental: i32, reserved: [u8; 32],
}

#[link(name="kernel32")]
extern "system" {
    fn GetCurrentThreadId() -> u32;
    fn GetModuleHandleW(name: *const u16) -> Handle;
}
#[link(name="ole32")]
extern "system" {
    fn CoCreateGuid(id: *mut u128) -> i32;
}
#[link(name="gdi32")]
extern "system" {
    fn GetStockObject(index: i32) -> Handle;
    fn SetDCBrushColor(dc: Handle, color: u32) -> u32;
}
#[link(name="user32")]
extern "system" {
    fn CreateDesktopW(name: *const u16, device: *const u16, mode: *mut c_void, flags: u32,
                      access: u32, security: *mut c_void) -> Handle;
    fn CloseDesktop(desk: Handle) -> i32;
    fn SetThreadDesktop(desk: Handle) -> i32;
    fn GetThreadDesktop(thread: u32) -> Handle;
    fn GetUserObjectInformationW(obj: Handle, index: i32, out: *mut c_void, len: u32, needed: *mut u32) -> i32;
    fn RegisterClassW(class: *const WndClass) -> u16;
    fn UnregisterClassW(class: *const u16, instance: Handle) -> i32;
    fn CreateWindowExW(ex: u32, class: *const u16, text: *const u16, style: u32,
                       x: i32, y: i32, w: i32, h: i32, parent: Handle, menu: Handle,
                       instance: Handle, param: *mut c_void) -> Handle;
    fn DestroyWindow(hwnd: Handle) -> i32;
    fn ShowWindow(hwnd: Handle, mode: i32) -> i32;
    fn UpdateWindow(hwnd: Handle) -> i32;
    fn SetProcessDpiAwarenessContext(context: Handle) -> i32;
    fn GetClientRect(hwnd: Handle, rect: *mut Rect) -> i32;
    fn BeginPaint(hwnd: Handle, paint: *mut Paint) -> Handle;
    fn EndPaint(hwnd: Handle, paint: *const Paint) -> i32;
    fn FillRect(dc: Handle, rect: *const Rect, brush: Handle) -> i32;
    fn DefWindowProcW(hwnd: Handle, id: u32, wp: usize, lp: isize) -> isize;
    fn GetDlgItem(hwnd: Handle, id: i32) -> Handle;
    fn GetWindowThreadProcessId(hwnd: Handle, pid: *mut u32) -> u32;
    fn IsWindowVisible(hwnd: Handle) -> i32;
    fn GetWindowTextW(hwnd: Handle, text: *mut u16, len: i32) -> i32;
    fn SetWindowTextW(hwnd: Handle, text: *const u16) -> i32;
    fn SendMessageW(hwnd: Handle, msg: u32, wp: usize, lp: isize) -> isize;
    fn PeekMessageW(msg: *mut Msg, hwnd: Handle, first: u32, last: u32, remove: u32) -> i32;
    fn GetMessageW(msg: *mut Msg, hwnd: Handle, first: u32, last: u32) -> i32;
    fn DispatchMessageW(msg: *const Msg) -> isize;
    fn PostThreadMessageW(thread: u32, id: u32, wp: usize, lp: isize) -> i32;
}

fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain([0]).collect() }

fn verified(desk: Handle, name: &[u16]) -> bool {
    let mut actual = [0u16; 80];
    let (mut input, mut used) = (1u32, 0u32);
    unsafe {
        desk != 0 &&
        GetUserObjectInformationW(desk, 6, (&mut input as *mut u32).cast(), 4, &mut used) != 0 &&
        used == 4 && input == 0 &&
        GetUserObjectInformationW(desk, 2, actual.as_mut_ptr().cast(), 160, &mut used) != 0 &&
        used as usize == name.len() * 2 && actual.starts_with(name)
    }
}

fn owned(hwnd: Handle) -> bool {
    let mut pid = 0;
    unsafe { hwnd != 0 && GetWindowThreadProcessId(hwnd, &mut pid) == GetCurrentThreadId() &&
             pid == std::process::id() && IsWindowVisible(hwnd) != 0 }
}
fn count(label: Handle) -> Option<u32> {
    if !owned(label) { return None; }
    let mut text = [0u16; 16];
    let n = unsafe { GetWindowTextW(label, text.as_mut_ptr(), text.len() as i32) };
    if n <= 0 { return None; }
    String::from_utf16(&text[..n as usize]).ok()?.parse().ok()
}

// A stationary blue gradient with two curved bands and an unmarked footer.
// GDI clips each fill to the invalid region. No bitmap, timer or polling loop.
unsafe extern "system" fn background_proc(hwnd: Handle, msg: u32, wp: usize, lp: isize) -> isize {
    if msg != 0x0f { return DefWindowProcW(hwnd, msg, wp, lp); } // WM_PAINT
    let mut paint: Paint = std::mem::zeroed();
    let dc = BeginPaint(hwnd, &mut paint);
    let brush = GetStockObject(18); // DC_BRUSH, owned by Windows
    let mut area = Rect::default();
    if dc != 0 && brush != 0 && GetClientRect(hwnd, &mut area) != 0 {
        let (w, h) = (area.right, area.bottom);
        let fill = |left, top, right, bottom, r, g, b| {
            SetDCBrushColor(dc, (r | g << 8 | b << 16) as u32);
            FillRect(dc, &Rect { left, top, right, bottom }, brush);
        };
        for y in paint.area.top..paint.area.bottom.min(h - 32) {
            let k = y * 100 / h.max(1);
            fill(0, y, w, y + 1, 18 + k, 68 + k, 145 + k);
        }
        for x in paint.area.left..paint.area.right {
            let t = x * 256 / w.max(1);
            let ridge = h * (222 - t / 3 - (t - 80).pow(2) / 440) / 256;
            let shore = h * (181 + t / 3 - (t - 64).pow(2) / 410) / 256;
            fill(x, ridge, x + 1, h - 32, 31, 105 + t / 5, 202 + t / 8);
            fill(x, shore, x + 1, h - 32, 16, 63 + t / 6, 145 + t / 4);
        }
        fill(0, h - 32, w, h, 11, 33, 66);
    }
    EndPaint(hwnd, &paint);
    0
}

unsafe extern "system" fn fixture_proc(hwnd: Handle, msg: u32, wp: usize, lp: isize) -> isize {
    // Only the real button's BN_CLICKED notification updates the label.
    if msg == 0x111 && wp == BUTTON as usize && owned(hwnd) && owned(lp) &&
       lp == GetDlgItem(hwnd, BUTTON as i32) {
        let label = GetDlgItem(hwnd, COUNTER as i32);
        if let Some(n) = count(label).and_then(|n| n.checked_add(1)) {
            SetWindowTextW(label, wide(&n.to_string()).as_ptr());
        }
        return 0;
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}

struct Fixture { window: Handle, button: Handle, label: Handle }
impl Fixture {
    fn open(class: &[u16], module: Handle, background: Handle) -> Result<Self> {
        if !owned(background) { return Err("background"); }
        unsafe {
            // An owned top-level window always remains above its background.
            let window = CreateWindowExW(NO_ACTIVATE, class.as_ptr(), wide("Local counter").as_ptr(),
                0x10c00000, 60, 60, 360, 160, background, 0, module, null_mut());
            if window == 0 { return Err("create-window"); }
            let button = CreateWindowExW(0, wide("BUTTON").as_ptr(), wide("Count").as_ptr(),
                0x50000000, 20, 30, 120, 40, window, BUTTON, module, null_mut());
            let label = CreateWindowExW(0, wide("STATIC").as_ptr(), wide("0").as_ptr(),
                0x50000000, 170, 40, 100, 30, window, COUNTER, module, null_mut());
            // A hidden launcher may suppress the first WS_VISIBLE during creation.
            // Show only this thread's new window without activating it.
            ShowWindow(window, 4);
            let f = Self { window, button, label };
            if f.read()? != 0 { return Err("initial-count"); }
            Ok(f)
        }
    }
    fn read(&self) -> Result<u32> {
        if !owned(self.window) { return Err("fixture-window"); }
        if !owned(self.button) { return Err("fixture-button"); }
        if unsafe { GetDlgItem(self.window, BUTTON as i32) != self.button ||
                    GetDlgItem(self.window, COUNTER as i32) != self.label } {
            return Err("fixture-identity");
        }
        count(self.label).ok_or("label")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if owned(self.window) { unsafe { DestroyWindow(self.window); } }
    }
}

fn report(ok: bool, guid: u128, background: Handle, fixture: &Option<Fixture>) -> Result<()> {
    let n = match fixture { Some(f) => f.read()?, None => 0 };
    let window = fixture.as_ref().map_or(0, |f| f.window as usize);
    let active = background != 0;
    let mut size = Rect::default();
    if active && (!owned(background) || unsafe { GetClientRect(background, &mut size) } == 0 ||
        size.right <= 0 || size.bottom <= 0) { return Err("background-client"); }
    writeln!(io::stdout().lock(),
        concat!(r#"{{"ok":{},"pid":{},"ready":{},"isolated":{},"paused":false,"open":{},"count":{},"#,
                r#""desktopId":"{:032x}","background":{},"window":{},"width":{},"height":{}}}"#),
        ok, std::process::id(), active, active, fixture.is_some(), n,
        guid, background as usize, window, size.right, size.bottom).map_err(|_| "stdout")
}

fn worker(desk: Handle, name: &[u16], guid: u128) -> Result<()> {
    let tid = unsafe { GetCurrentThreadId() };
    let check = || {
        if verified(unsafe { GetThreadDesktop(tid) }, name) { Ok(()) } else { Err("desktop") }
    };
    if unsafe { SetThreadDesktop(desk) } == 0 { return Err("bind"); }
    check()?;
    unsafe { SetProcessDpiAwarenessContext(-4); }
    let module = unsafe { GetModuleHandleW(null()) };
    let class = wide("QuietRustTestCounter");
    let wc = WndClass {style:0, proc:fixture_proc, class_extra:0, window_extra:0, instance:module,
        icon:0, cursor:0, brush:6, menu:null(), name:class.as_ptr()};
    if module == 0 || unsafe { RegisterClassW(&wc) } == 0 { return Err("register-class"); }
    let backdrop_class = wide("QuietRustTestBackground");
    let wc = WndClass { proc:background_proc, brush:0, name:backdrop_class.as_ptr(), ..wc };
    if unsafe { RegisterClassW(&wc) } == 0 { return Err("register-background"); }
    let background = unsafe {
        let h = CreateWindowExW(NO_ACTIVATE, backdrop_class.as_ptr(), wide("").as_ptr(),
            0x90000000, 0, 0, 1280, 720, 0, 0, module, null_mut()); // WS_POPUP | WS_VISIBLE
        if h == 0 { return Err("create-background"); }
        ShowWindow(h, 4); // SW_SHOWNOACTIVATE, including under a hidden launcher
        UpdateWindow(h);
        h
    };
    check()?;

    // Block on the native queue, including while the fixture is open. A private
    // Rust channel carries commands. A posted wakeup alone never causes input.
    let mut msg: Msg = unsafe { std::mem::zeroed() };
    unsafe { PeekMessageW(&mut msg, 0, 0, 0, 0); }
    let (send, recv) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let stdin = io::stdin();
        let mut lines = stdin.lock().lines();
        loop {
            let command = lines.next().and_then(|r| r.ok()).unwrap_or_else(|| "exit".into());
            let end = command == "exit";
            if send.send(command).is_err() || unsafe { PostThreadMessageW(tid, WAKE, 0, 0) } == 0 || end {
                break;
            }
        }
    });
    let mut fixture = None;
    report(true, guid, background, &fixture)?;
    loop {
        if unsafe { GetMessageW(&mut msg, 0, 0, 0) } <= 0 { return Err("message-loop"); }
        if msg.hwnd != 0 || msg.id != WAKE {
            unsafe { DispatchMessageW(&msg); }
            continue;
        }
        let Ok(command) = recv.try_recv() else { continue };
        check()?;
        let ok = match command.as_str() {
            "status" | "idle" => true,
            "open" if fixture.is_none() => { fixture = Some(Fixture::open(&class, module, background)?); true }
            "click" if fixture.is_some() => {
                let f = fixture.as_ref().unwrap();
                let next = f.read()?.checked_add(1).ok_or("counter-limit")?;
                check()?;
                unsafe { SendMessageW(f.button, 0x00f5, 0, 0); } // BM_CLICK
                if f.read()? != next { return Err("click-readback"); }
                true
            }
            "close" => { fixture = None; true }
            "exit" => {
                drop(fixture);
                if !owned(background) || unsafe { DestroyWindow(background) } == 0 ||
                   unsafe { UnregisterClassW(backdrop_class.as_ptr(), module) } == 0 {
                    return Err("destroy-background");
                }
                if unsafe { UnregisterClassW(class.as_ptr(), module) } == 0 { return Err("unregister"); }
                return Ok(());
            }
            _ => false,
        };
        check()?;
        report(ok, guid, background, &fixture)?;
    }
}

fn run() -> Result<()> {
    let key = std::env::var("QUIETCONTROL_WATCH_TEST").map_err(|_| "test-only")?;
    if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit()) ||
        key.bytes().all(|b| b == b'0') || std::env::args_os().len() != 1 { return Err("test-only"); }
    // A reused caller key must never attach this process to an earlier desktop.
    let mut guid = 0u128;
    if unsafe { CoCreateGuid(&mut guid) } != 0 || guid == 0 { return Err("guid"); }
    let name = wide(&format!("QuietControl-{guid:032x}"));
    // READOBJECTS | CREATEWINDOW | CREATEMENU | ENUMERATE | WRITEOBJECTS only.
    let desk = unsafe { CreateDesktopW(name.as_ptr(), null(), null_mut(), 0, 0xc7, null_mut()) };
    if desk == 0 { return Err("create-desktop"); }
    let result = if verified(desk, &name) {
        thread::spawn(move || worker(desk, &name, guid)).join().unwrap_or(Err("worker"))
    } else { Err("unexpected-desktop") };
    // GUI resources are gone. A USER helper can keep the desktop busy until
    // process exit. Never switch a thread back or terminate such a helper.
    if unsafe { CloseDesktop(desk) } == 0 && io::Error::last_os_error().raw_os_error() != Some(170) {
        return Err("close-desktop");
    }
    result?;
    report(true, guid, 0, &None)
}

fn main() {
    if let Err(reason) = run() {
        eprintln!("{{\"ok\":false,\"error\":\"{reason}\"}}");
        std::process::exit(1);
    }
}
