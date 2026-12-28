// Standalone Windows x64 experiment. Only launches this executable, never a user app.
// No browser, desktop switch, installation or changes to the controller.
use std::{env, io, os::windows::{ffi::OsStrExt, process::CommandExt}, process::Command, ptr::null};

type H = isize;
const NO_WINDOW: u32 = 0x08000000;
const EXTENDED: u32 = 0x80000;
const JOB_LIST: usize = 0x2000d;
#[repr(C)]
struct StartupEx {
    cb: u32,
    rest: [u32; 25], // remaining 100 bytes of zeroed x64 STARTUPINFOW
    attributes: *mut usize,
}
#[repr(C)]
#[derive(Default)]
struct Child { process: H, thread: H, pid: u32, tid: u32 }

#[link(name="kernel32")]
extern "system" {
    fn CreateJobObjectW(sa: H, name: *const u16) -> H;
    fn SetInformationJobObject(job: H, kind: u32, data: *const u32, bytes: u32) -> i32;
    fn AssignProcessToJobObject(job: H, process: H) -> i32;
    fn GetCurrentProcess() -> H;
    fn InitializeProcThreadAttributeList(list: *mut usize, count: u32, flags: u32, size: &mut usize) -> i32;
    fn UpdateProcThreadAttribute(list: *mut usize, flags: u32, key: usize, value: *const H,
        bytes: usize, previous: H, size: H) -> i32;
    fn DeleteProcThreadAttributeList(list: *mut usize);
    fn CreateProcessW(file: *const u16, cmd: *mut u16, sa: H, ta: H, inherit: i32, flags: u32,
        env: H, dir: *const u16, start: &StartupEx, info: &mut Child) -> i32;
    fn WaitForSingleObject(handle: H, ms: u32) -> u32;
    fn GetExitCodeProcess(handle: H, code: &mut u32) -> i32;
    fn CloseHandle(handle: H) -> i32;
}

fn check(ok: i32) {
    assert_ne!(ok, 0, "{}", io::Error::last_os_error());
}

struct Job(H);
impl Drop for Job {
    fn drop(&mut self) { unsafe { CloseHandle(self.0); } }
}
fn job(ui: u32) -> Job {
    unsafe {
        let j = Job(CreateJobObjectW(0, null()));
        assert_ne!(j.0, 0);
        if ui != 0 { check(SetInformationJobObject(j.0, 4, &ui, 4)); }
        j
    }
}

fn nested(inner: u32) -> i32 {
    let j = job(inner);
    let file: Vec<u16> = env::current_exe().unwrap().as_os_str().encode_wide().chain([0]).collect();
    let mut cmd: Vec<u16> = "job-probe --leaf\0".encode_utf16().collect();
    unsafe {
        let mut bytes = 0;
        InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut bytes);
        assert!(bytes > 0);
        let mut buffer = vec![0usize; bytes.div_ceil(8)];
        let list = buffer.as_mut_ptr();
        check(InitializeProcThreadAttributeList(list, 1, 0, &mut bytes));
        check(UpdateProcThreadAttribute(list, 0, JOB_LIST, &j.0, 8, 0, 0));
        let start = StartupEx { cb: 112, rest: [0; 25], attributes: list };
        let mut child = Child::default();
        let ok = CreateProcessW(file.as_ptr(), cmd.as_mut_ptr(), 0, 0, 0,
            EXTENDED | NO_WINDOW, 0, null(), &start, &mut child);
        let error = io::Error::last_os_error();
        DeleteProcThreadAttributeList(list);
        if ok == 0 { return error.raw_os_error().unwrap(); }
        CloseHandle(child.thread);
        assert_eq!(WaitForSingleObject(child.process, 5000), 0);
        let mut code = 0;
        check(GetExitCodeProcess(child.process, &mut code));
        CloseHandle(child.process);
        assert_eq!(code, 0);
        0
    }
}
fn run(arg: &str) {
    assert!(Command::new(env::current_exe().unwrap()).arg(arg)
        .creation_flags(NO_WINDOW).status().unwrap().success());
}
fn main() {
    assert_eq!(size_of::<H>(), 8);
    match env::args().nth(1).as_deref() {
        Some("--leaf") => (),
        Some(arg) => {
            let ui = arg.parse::<u32>().unwrap();
            let outer = job(ui);
            // Match the project controller's x64 extended limits in both cases.
            let mut limits = [0u64; 18];
            limits[2] = 0x2008; // kill on close + active process limit
            limits[5] = 32;
            unsafe {
                check(SetInformationJobObject(outer.0, 9, limits.as_ptr().cast(), 144));
                check(AssignProcessToJobObject(outer.0, GetCurrentProcess()));
            }
            run("--leaf");
            println!("outer={ui} plain=ok nested_no_ui={} nested_ui={}", nested(0), nested(223));
            // This worker is a member. Let process teardown close its kill-on-close job.
            std::mem::forget(outer);
        }
        None => {
            for ui in [0, 223] { run(&ui.to_string()); }
        }
    }
}
