//! Rust-only isolated fixture. A marker in the test directory triggers one independent scroll.
#![windows_subsystem = "windows"]
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
type H = isize;
type Proc = unsafe extern "system" fn(H, u32, usize, isize) -> isize;
#[repr(C)]
struct Class {
    style: u32,
    proc: Proc,
    class_bytes: i32,
    window_bytes: i32,
    instance: H,
    icon: H,
    cursor: H,
    brush: H,
    menu: H,
    name: *const u16,
}
#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(name: *const u16) -> H;
}
#[link(name = "gdi32")]
extern "system" {
    fn CreateSolidBrush(rgb: u32) -> H;
    fn DeleteObject(obj: H) -> i32;
}
#[link(name = "user32")]
extern "system" {
    fn RegisterClassW(c: &Class) -> u16;
    fn CreateWindowExW(
        ex: u32,
        c: *const u16,
        title: *const u16,
        style: u32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        parent: H,
        id: H,
        instance: H,
        data: H,
    ) -> H;
    fn DefWindowProcW(h: H, m: u32, w: usize, l: isize) -> isize;
    fn SetTimer(h: H, id: usize, ms: u32, callback: H) -> usize;
    fn KillTimer(h: H, id: usize) -> i32;
    fn GetDlgItem(h: H, id: i32) -> H;
    fn SendMessageW(h: H, m: u32, w: usize, l: isize) -> isize;
    fn GetMessageW(p: *mut u64, h: H, min: u32, max: u32) -> i32;
    fn DispatchMessageW(p: *const u64) -> isize;
    fn BeginPaint(h: H, p: *mut u64) -> H;
    fn EndPaint(h: H, p: *const u64) -> i32;
    fn FillRect(dc: H, r: *const i32, b: H) -> i32;
    fn InvalidateRect(h: H, r: H, erase: i32) -> i32;
    fn PostQuitMessage(code: i32);
    fn GetUserObjectInformationW(h: H, index: i32, p: *mut u16, bytes: u32, used: *mut u32) -> i32;
    fn GetThreadDesktop(id: u32) -> H;
    fn SetProcessDPIAware() -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentThreadId() -> u32;
}
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
static OFFSET: AtomicU32 = AtomicU32::new(0);
static STATE: AtomicU32 = AtomicU32::new(0);
unsafe fn paint(dc: H) {
    let state = STATE.load(Relaxed);
    for (r, rgb) in [
        ([0, 0, 600, 480], 0xf2eee8),
        (
            [20, 20, 140, 90],
            if state == 0 { 0xe04020 } else { 0x40b020 },
        ),
        ([180, 20, 280, 90], 0x2090f0),
        (
            [330, 20, 430, 90],
            if state >= 4 { 0x40b020 } else { 0x2020c0 },
        ),
    ] {
        let b = CreateSolidBrush(rgb);
        FillRect(dc, r.as_ptr(), b);
        DeleteObject(b);
    }
    let offset = OFFSET.load(Relaxed);
    for row in 0..16 {
        let shade = (offset + row as u32) * 11;
        let b = CreateSolidBrush(0x903000 + shade);
        let r = [20, 360 + row * 4, 480, 364 + row * 4];
        FillRect(dc, r.as_ptr(), b);
        DeleteObject(b);
    }
}
unsafe extern "system" fn proc(h: H, m: u32, w: usize, l: isize) -> isize {
    let x = l as i16;
    let y = (l >> 16) as i16;
    match m {
        0x0f => {
            let mut p = [0u64; 16];
            paint(BeginPaint(h, p.as_mut_ptr()));
            EndPaint(h, p.as_ptr());
        }
        0x318 => paint(w as H),
        0x20a => {
            let offset = OFFSET.load(Relaxed);
            OFFSET.store(
                match (w >> 16) as i16 {
                    -120 => (offset + 3).min(6),
                    120 => offset.saturating_sub(3),
                    _ => return 0,
                },
                Relaxed,
            );
            InvalidateRect(h, 0, 0);
        }
        0x113 if w == 1 => {
            let Ok(exe) = std::env::current_exe() else {
                return 0;
            };
            if exe.with_file_name("scroll.signal").is_file() {
                KillTimer(h, 1);
                let edit = GetDlgItem(h, 42);
                SendMessageW(edit, 0xb6, 0, 1);
                if SendMessageW(edit, 0xce, 0, 0) == 1 {
                    let _ = std::fs::File::create_new(exe.with_file_name("scrolled.ack"));
                }
            }
        }
        0x201 | 0x202 | 0x200 if (20..90).contains(&y) => {
            let next = match (STATE.load(Relaxed), m, x) {
                (0, 0x201, 20..=139) => 10,
                (10, 0x202, 20..=139) => 1,
                (1, 0x201, 180..=279) => 2,
                (2, 0x200, 281..=329) if w == 1 => 3,
                (3, 0x202, 330..=429) => 4,
                _ => return 0,
            };
            STATE.store(next, Relaxed);
            InvalidateRect(h, 0, 0);
        }
        2 => PostQuitMessage(0),
        _ => return DefWindowProcW(h, m, w, l),
    }
    0
}
fn main() {
    unsafe {
        let mut name = [0u16; 256];
        let mut used = 0;
        if GetUserObjectInformationW(
            GetThreadDesktop(GetCurrentThreadId()),
            2,
            name.as_mut_ptr(),
            512,
            &mut used,
        ) == 0
            || !String::from_utf16_lossy(&name).starts_with("QuietControl-")
        {
            return;
        }
        SetProcessDPIAware();
        let inst = GetModuleHandleW(std::ptr::null());
        let class = wide("QCVisualFixture");
        let c = Class {
            style: 0,
            proc,
            class_bytes: 0,
            window_bytes: 0,
            instance: inst,
            icon: 0,
            cursor: 0,
            brush: 0,
            menu: 0,
            name: class.as_ptr(),
        };
        assert!(RegisterClassW(&c) != 0);
        let title = wide(&format!("QC Visual {}", std::process::id()));
        let root = CreateWindowExW(
            0,
            class.as_ptr(),
            title.as_ptr(),
            0x12cf0000,
            40,
            42,
            600,
            480,
            0,
            0,
            inst,
            0,
        );
        assert!(root != 0);
        let text = (0..65)
            .map(|i| format!("Row {i:03}   {}\r\n", "W".repeat(i % 23)))
            .collect::<String>();
        let edit = CreateWindowExW(
            0,
            wide("EDIT").as_ptr(),
            wide(&text).as_ptr(),
            0x50200044,
            20,
            120,
            280,
            230,
            root,
            42,
            inst,
            0,
        );
        assert!(edit != 0);
        let list = CreateWindowExW(
            0,
            wide("LISTBOX").as_ptr(),
            wide("").as_ptr(),
            0x50200000,
            320,
            120,
            210,
            230,
            root,
            43,
            inst,
            0,
        );
        assert!(list != 0);
        for i in 0..65 {
            let line = wide(&format!("Item {i:02} {}", "W".repeat(i % 8)));
            assert!(SendMessageW(list, 0x0180, 0, line.as_ptr() as isize) >= 0);
        }
        assert!(SetTimer(root, 1, 60, 0) != 0);
        let mut msg = [0u64; 8];
        while GetMessageW(msg.as_mut_ptr(), 0, 0, 0) > 0 {
            DispatchMessageW(msg.as_ptr());
        }
    }
}
