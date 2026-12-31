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
unsafe fn bind_station(station: &str) -> io::Result<()> {
    assert!(valid(station));
    let name = wide(&format!("QCProbe-{station}"));
    let h = OpenWindowStationW(name.as_ptr(), 0, 0x2033f);
    if h == 0 {
        return Err(io::Error::last_os_error());
    }
    verify_station(h);
    if SetProcessWindowStation(h) == 0 {
        let error = io::Error::last_os_error();
        CloseWindowStation(h);
        return Err(error);
    }
    assert_eq!(GetProcessWindowStation(), h);
    verify_station(h);
    Ok(())
}

// Only CreateDesktopW results enter these slots. The thread's original desktop
// is borrowed and must never be closed. Windows owns final teardown of the
// still-bound handle when the MCP process exits.
#[derive(Default)]
struct TaskDesktops {
    bound: H,
    pending: H,
}
impl TaskDesktops {
    unsafe fn release_pending(&mut self) -> io::Result<()> {
        if self.pending != 0 {
            if CloseDesktop(self.pending) == 0 {
                return Err(io::Error::last_os_error());
            }
            self.pending = 0;
        }
        Ok(())
    }

    unsafe fn bind_next(&mut self, desktop: &str) -> io::Result<()> {
        // Retry a failed close before allocating anything else.
        self.release_pending()?;
        if !valid(desktop) {
            return Err(io::Error::other("invalid desktop"));
        }
        self.pending = create_task_desktop(desktop)?;
        if SetThreadDesktop(self.pending) == 0 {
            let error = io::Error::last_os_error();
            self.release_pending()?;
            return Err(error);
        }
        std::mem::swap(&mut self.bound, &mut self.pending);
        self.release_pending()?;
        if GetThreadDesktop(GetCurrentThreadId()) != self.bound {
            return Err(io::Error::other("desktop binding changed"));
        }
        let (mut input, mut used) = (1, 0);
        if GetUserObjectInformationW(self.bound, 6, &mut input, 4, &mut used) == 0 {
            return Err(io::Error::last_os_error());
        }
        if (input, used) != (0, 4) {
            return Err(io::Error::other("expected a non-input desktop"));
        }
        Ok(())
    }
}
impl Drop for TaskDesktops {
    fn drop(&mut self) {
        // The last desktop can only be closed once its worker thread exits.
        unsafe {
            let _ = self.release_pending();
            if self.bound != 0 && GetThreadDesktop(GetCurrentThreadId()) != self.bound {
                CloseDesktop(self.bound);
            }
        }
    }
}

unsafe fn create_task_desktop(desktop: &str) -> io::Result<H> {
    let name = wide(&format!("QuietControl-{desktop}"));
    let sid = token_info().1;
    let acl = wide(&format!("D:P(A;;GA;;;SY)(A;;GA;;;{sid})"));
    let mut descriptor = 0;
    if ConvertStringSecurityDescriptorToSecurityDescriptorW(acl.as_ptr(), 1, &mut descriptor, 0)
        == 0
    {
        return Err(io::Error::last_os_error());
    }
    let sa = Security {
        size: 24,
        descriptor,
        inherit: 0,
    };
    let d = CreateDesktopW(name.as_ptr(), 0, 0, 0, 0xc7, &sa as *const Security as H);
    let result = if d == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(d)
    };
    LocalFree(descriptor);
    result
}
