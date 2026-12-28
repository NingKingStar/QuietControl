#[repr(C)]
struct Startup {
    size: u32,
    reserved: H,
    desktop: *const u16,
    title: H,
    fields: [u32; 8],
    show: u16,
    length: u16,
    extra: H,
    streams: [H; 3],
}
#[repr(C)]
#[derive(Default)]
struct Child {
    process: H,
    thread: H,
    pid: u32,
    tid: u32,
}
#[link(name = "kernel32")]
extern "system" {
    fn CreatePipe(read: &mut H, write: &mut H, sa: H, bytes: u32) -> i32;
    fn SetHandleInformation(h: H, mask: u32, flags: u32) -> i32;
    fn CreateProcessW(
        file: *const u16,
        cmd: *mut u16,
        sa: H,
        ta: H,
        inherit: i32,
        flags: u32,
        env: H,
        dir: *const u16,
        start: &Startup,
        info: &mut Child,
    ) -> i32;
    fn WaitForSingleObject(h: H, ms: u32) -> u32;
    fn GetExitCodeProcess(h: H, code: &mut u32) -> i32;
    fn GetStdHandle(k: i32) -> H;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> H;
}

#[link(name = "kernel32")]
extern "system" {
    fn TerminateJobObject(job: H, code: u32) -> i32;
    fn CreateJobObjectW(sa: H, name: H) -> H;
    fn SetInformationJobObject(job: H, kind: u32, buf: *const u8, len: u32) -> i32;
    fn AssignProcessToJobObject(job: H, process: H) -> i32;
    fn IsProcessInJob(process: H, job: H, result: &mut i32) -> i32;
    fn ResumeThread(thread: H) -> u32;
    fn TerminateProcess(process: H, code: u32) -> i32;
    fn GetFileType(file: H) -> u32;
    fn QueryInformationJobObject(job: H, kind: u32, data: *mut u8, len: u32, used: &mut u32)
        -> i32;
}
fn guid() -> String {
    let mut id = 0u128;
    unsafe {
        assert_eq!(CoCreateGuid(&mut id), 0);
    }
    format!("{id:032x}")
}
fn valid(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}
unsafe fn verify_name(h: H, expected: &str) {
    let mut buf = [0u32; 128];
    let mut bytes = 0;
    check(GetUserObjectInformationW(
        h,
        2,
        buf.as_mut_ptr(),
        512,
        &mut bytes,
    ));
    let chars = std::slice::from_raw_parts(buf.as_ptr().cast::<u16>(), bytes as usize / 2);
    assert_eq!(chars, wide(expected));
}
unsafe fn bind(station: &str, desktop: &str) {
    assert!(valid(station));
    {
        assert!(valid(station));
        let name = wide(&format!("QCProbe-{station}"));
        let h = handle(OpenWindowStationW(name.as_ptr(), 0, 0x2033f));
        verify_station(h);
        check(SetProcessWindowStation(h));
        assert_eq!(GetProcessWindowStation(), h);
        verify_station(h);
    }
    bind_desktop(desktop);
}

unsafe fn bind_desktop(desktop: &str) {
    assert!(valid(desktop));

    let name = wide(&format!("QuietControl-{desktop}"));
    let sid = token_info().1;
    let acl = wide(&format!("D:P(A;;GA;;;SY)(A;;GA;;;{sid})"));
    let mut descriptor = 0;
    check(ConvertStringSecurityDescriptorToSecurityDescriptorW(
        acl.as_ptr(),
        1,
        &mut descriptor,
        0,
    ));
    let sa = Security {
        size: 24,
        descriptor,
        inherit: 0,
    };
    let d = handle(CreateDesktopW(
        name.as_ptr(),
        0,
        0,
        0,
        0xc7,
        &sa as *const Security as H,
    ));
    LocalFree(descriptor);
    check(SetThreadDesktop(d));
    assert_eq!(GetThreadDesktop(GetCurrentThreadId()), d);
    let (mut input, mut used) = (1, 0);
    check(GetUserObjectInformationW(d, 6, &mut input, 4, &mut used));
    assert_eq!((input, used), (0, 4));
    // Bound handles stay alive for this short-lived process.
}
