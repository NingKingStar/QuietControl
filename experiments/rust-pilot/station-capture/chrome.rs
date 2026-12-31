// One pinned Chrome for Testing build, a private profile and a fixed local
// page. No user URLs, remote debugging ports or existing browser sessions.
#[link(name = "kernel32")]
extern "system" {
    fn ResumeThread(thread: H) -> u32;
    fn TerminateProcess(process: H, exit: u32) -> i32;
}
#[link(name = "bcrypt")]
extern "system" {
    fn BCryptOpenAlgorithmProvider(out: *mut H, alg: *const u16, provider: H, flags: u32) -> i32;
    fn BCryptHash(
        alg: H,
        secret: H,
        len: u32,
        input: *const u8,
        size: u32,
        out: *mut u8,
        n: u32,
    ) -> i32;
    fn BCryptCloseAlgorithmProvider(alg: H, flags: u32) -> i32;
}
unsafe fn lock_binary(exe: &std::path::Path, max: u64, digest: &str) -> std::fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    assert!(exe.is_absolute() && !exe.starts_with(r"\\"));
    let mut lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(exe)
        .unwrap();
    assert!(lock.metadata().unwrap().len() <= max);
    let mut bytes = Vec::new();
    lock.read_to_end(&mut bytes).unwrap();
    let mut alg = 0;
    let mut hash = [0u8; 32];
    assert_eq!(
        BCryptOpenAlgorithmProvider(&mut alg, wide("SHA256").as_ptr(), 0, 0),
        0
    );
    let result = BCryptHash(
        alg,
        0,
        0,
        bytes.as_ptr(),
        bytes.len() as u32,
        hash.as_mut_ptr(),
        32,
    );
    BCryptCloseAlgorithmProvider(alg, 0);
    assert_eq!(result, 0);
    assert_eq!(
        hash.iter().map(|b| format!("{b:02X}")).collect::<String>(),
        digest
    );
    lock
}
const CHROME_DIGEST: &str = "DAFAF388C1194EB610FC5706BA986EB38E5EBEDB1FAE44F39569E20940A3BAE2";
fn chrome_path() -> std::path::PathBuf {
    std::path::PathBuf::from(env::var_os("LOCALAPPDATA").unwrap())
        .join(r"ms-playwright\chromium-1254\chrome-win64\chrome.exe")
}
unsafe fn chrome_test(station: &str, reversed: bool) {
    let exe = chrome_path();
    let _lock = lock_binary(&exe, 16_000_000, CHROME_DIGEST);
    let d = guid();
    bind(station, &d);
    let job = handle(CreateJobObjectW(0, 0));
    let mut limits = [0u64; 18];
    limits[2] = 0x2008;
    limits[5] = 32;
    check(SetInformationJobObject(job, 9, limits.as_ptr().cast(), 144));
    let name = if station == "desktop" {
        check(SetInformationJobObject(
            job,
            4,
            223u32.to_le_bytes().as_ptr(),
            4,
        ));
        assert_eq!(job_ui(job), 223);
        "WinSta0".to_owned()
    } else {
        verify_station(GetProcessWindowStation());
        format!("QCProbe-{station}")
    };
    let desktop = wide(&format!("{name}\\QuietControl-{d}"));
    let dir = env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .join(format!("web-{d}"));
    std::fs::create_dir(&dir).unwrap();
    let profile = dir.join("profile");
    let image = dir.join("proof.png");
    let html = r#"<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>html{height:100%;background:linear-gradient(to right,#dc4820 50%,#2468d0 50%)}</style>"#;
    let html = if reversed {
        html.replace("to right", "to left")
    } else {
        html.to_owned()
    };
    let url = html
        .bytes()
        .map(|b| format!("%{b:02X}"))
        .collect::<String>();
    let path = wide(exe.to_str().unwrap());
    let mut args = wide(&format!(
        r#""{}" --headless --no-first-run --no-default-browser-check --disable-background-networking --disable-sync --disable-extensions --disable-component-update --disable-breakpad --disable-crash-reporter --disable-default-apps --disable-domain-reliability --no-proxy-server --host-resolver-rules="MAP * ~NOTFOUND" --window-size=512,480 --force-device-scale-factor=1 --user-data-dir="{}" --screenshot="{}" data:text/html,{}"#,
        exe.display(),
        profile.display(),
        image.display(),
        url
    ));
    let mut start: Startup = std::mem::zeroed();
    start.size = size_of::<Startup>() as u32;
    start.desktop = desktop.as_ptr();
    let mut child = Child::default();
    let outcome = (|| -> io::Result<_> {
        let cwd = wide(dir.to_str().unwrap());
        if CreateProcessW(
            path.as_ptr(),
            args.as_mut_ptr(),
            0,
            0,
            0,
            0x08000004,
            0,
            cwd.as_ptr(),
            &start,
            &mut child,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let mut member = 0;
        if AssignProcessToJobObject(job, child.process) == 0
            || IsProcessInJob(child.process, job, &mut member) == 0
            || member != 1
            || ResumeThread(child.thread) != 1
        {
            TerminateProcess(child.process, 1);
            return Err(io::Error::other("isolated launch failed"));
        }
        println!("chrome={} desktop={d}", child.pid);
        let mut code = 0;
        if WaitForSingleObject(child.process, 15000) != 0
            || GetExitCodeProcess(child.process, &mut code) == 0
            || code != 0
        {
            return Err(io::Error::other(format!("browser timeout or exit {code}")));
        }
        if !profile.is_dir()
            || std::fs::symlink_metadata(&image)?.file_type().is_symlink()
            || std::fs::metadata(&image)?.len() > 1_000_000
        {
            return Err(io::Error::other("invalid proof"));
        }
        std::fs::read(image)
    })();
    if child.thread != 0 {
        check(CloseHandle(child.thread));
    }
    if child.process != 0 {
        check(CloseHandle(child.process));
    }
    cleanup(job, true, &d);
    // At 320px the browser's minimum layout width clipped the blue half.
    // Require a 512px viewport and both colors in their expected positions.
    let png = outcome.expect("Chrome for Testing render");
    assert_eq!(
        png.get(16..24),
        Some([0u8, 0, 2, 0, 0, 0, 1, 224].as_slice())
    );
    crate::web::verify(&png, usize::from(reversed));
    println!("chrome verified reversed={reversed}");
    println!("result=chrome-verified");
}
