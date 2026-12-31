use std::{
    io::{BufRead, BufReader, Read, Write},
    sync::mpsc,
    time::Instant,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
};
#[link(name = "user32")]
extern "system" {

    fn SetProcessDpiAwarenessContext(dpi: H) -> i32;
    fn GetWindowThreadProcessId(w: H, pid: &mut u32) -> u32;
}
#[link(name = "kernel32")]
extern "system" {
    fn QueryInformationJobObject(job: H, kind: u32, data: *mut u8, len: u32, used: &mut u32)
        -> i32;
    fn TerminateJobObject(job: H, code: u32) -> i32;
    fn CreateJobObjectW(sa: H, name: H) -> H;
    fn SetInformationJobObject(job: H, kind: u32, buf: *const u8, len: u32) -> i32;
    fn AssignProcessToJobObject(job: H, process: H) -> i32;
    fn IsProcessInJob(process: H, job: H, result: &mut i32) -> i32;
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
unsafe fn bind(station: &str, desktop: &str) {
    if station != "desktop" {
        assert!(valid(station));
        let name = wide(&format!("QCProbe-{station}"));
        let h = handle(OpenWindowStationW(name.as_ptr(), 0, 0x2033f));
        verify_station(h);
        check(SetProcessWindowStation(h));
        assert_eq!(GetProcessWindowStation(), h);
        verify_station(h);
    } else {
        assert!(visible(GetProcessWindowStation()));
    }
    bind_desktop(desktop);
}

unsafe fn bind_desktop(desktop: &str) {
    assert!(valid(desktop));
    println!("task-desktop={desktop}");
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
pub(crate) unsafe fn pump() {
    let mut msg = MSG::default();
    while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
        let _ = TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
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
unsafe fn fixture(station: &str, desktop: &str, web: bool) {
    let mut gate = String::new();
    io::stdin().read_line(&mut gate).unwrap();
    assert_eq!(gate.trim(), "start");
    let mut member = 0;
    check(IsProcessInJob(-1, 0, &mut member));
    assert_ne!(member, 0);
    assert!(valid(desktop));
    let mut v = 1;
    let mut used = 0;
    check(GetUserObjectInformationW(
        GetThreadDesktop(GetCurrentThreadId()),
        6,
        &mut v,
        4,
        &mut used,
    ));
    assert_eq!((v, used), (0, 4));
    verify_name(
        GetThreadDesktop(GetCurrentThreadId()),
        &format!("QuietControl-{desktop}"),
    );
    if station != "desktop" {
        assert!(valid(station));
        verify_name(GetProcessWindowStation(), &format!("QCProbe-{station}"));
        verify_station(GetProcessWindowStation());
    }
    if station == "desktop" {
        assert!(visible(GetProcessWindowStation()));
        assert_eq!(job_ui(0), 223);
    }
    let w = handle(CreateWindowExW(
        0,
        wide("STATIC").as_ptr(),
        wide("").as_ptr(),
        0x90000000,
        10,
        10,
        if web { 640 } else { 128 },
        if web { 360 } else { 32 },
        0,
        0,
        0,
        0,
    ));
    println!("{w}");
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            if tx.send(line.unwrap()).is_err() {
                break;
            }
        }
    });
    let browser = if web {
        Some(crate::web::Browser::new(w))
    } else {
        None
    };
    for index in 0..3 {
        loop {
            pump();
            match rx.try_recv() {
                Ok(s) => {
                    assert_eq!(s, index.to_string());
                    break;
                }
                Err(mpsc::TryRecvError::Empty) => sleep(Duration::from_millis(5)),
                Err(_) => panic!("controller gone"),
            }
        }
        let bytes = if let Some(b) = &browser {
            b.frame(index)
        } else {
            check(SetWindowTextW(
                w,
                wide(if index == 1 { "QuietControl" } else { "" }).as_ptr(),
            ));
            capture(w, "WM_PRINTCLIENT")
                .unwrap()
                .into_iter()
                .flat_map(u32::to_le_bytes)
                .collect()
        };
        let mut out = io::stdout().lock();
        if index == 0 {
            writeln!(out, "{}", browser.as_ref().map_or(0, |b| b.pid)).unwrap();
        }
        writeln!(out, "{}", bytes.len()).unwrap();
        out.write_all(&bytes).unwrap();
        out.flush().unwrap();
    }
    loop {
        pump();
        match rx.recv_timeout(Duration::from_millis(4)) {
            Ok(msg) => {
                assert_eq!(msg, "stop");
                break;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => panic!("controller gone"),
        }
    }
    drop(browser);
    if web {
        crate::web::finish();
    }
    check(DestroyWindow(w));
}
fn number(r: &mut impl BufRead) -> usize {
    let mut s = String::new();
    assert_ne!(r.read_line(&mut s).unwrap(), 0, "fixture terminated");
    s.trim().parse().unwrap()
}
unsafe fn parent(station: &str, web: bool) {
    let desktop = guid();
    bind(station, &desktop);
    let job = handle(CreateJobObjectW(0, 0));
    let mut limits = [0u64; 18];
    limits[2] = 0x2008;
    limits[5] = 32;
    check(SetInformationJobObject(job, 9, limits.as_ptr().cast(), 144));
    if station == "desktop" {
        check(SetInformationJobObject(
            job,
            4,
            223u32.to_le_bytes().as_ptr(),
            4,
        ));
    }
    let (child, mut input, read) = launch(station, &desktop, web, job);
    let mut output = BufReader::new(read);
    writeln!(input, "start").unwrap();
    if output.fill_buf().unwrap().is_empty() {
        let mut code = 0;
        GetExitCodeProcess(child.process, &mut code);
        panic!("startup {code:x}");
    }
    let w = handle(number(&mut output) as H);
    sleep(Duration::from_millis(450));
    let mut frames: [Vec<Vec<u32>>; 8] = Default::default();
    let methods = [
        "PrintWindow",
        "WM_PRINTCLIENT",
        "WM_PRINT",
        "PrintWindowFull",
        "PrintWhole",
        "PrintWholeFull",
        "window DC",
        "WGC",
    ];
    let mut browser = 0;
    let mut subframes = std::collections::BTreeMap::new();
    let mut local = Vec::new();
    println!(
        "station={} web={web} host={} observer={}",
        station != "desktop",
        child.pid,
        std::process::id()
    );
    for index in 0..3 {
        writeln!(input, "{index}").unwrap();
        if index == 0 {
            let pid = number(&mut output) as u32;
            if web {
                let h = handle(OpenProcess(0x1000, 0, pid));
                let mut member = 0;
                check(IsProcessInJob(h, job, &mut member));
                check(CloseHandle(h));
                assert_eq!(member, 1);
                browser = pid;
                println!("browser verified inside job");
            } else {
                assert_eq!(pid, 0);
            }
        }
        let len = number(&mut output);
        assert!(len <= 1_000_000);
        let mut bytes = vec![0; len];
        output.read_exact(&mut bytes).unwrap();
        if web {
            crate::web::verify(&bytes, index);
            let mut subs: Vec<H> = Vec::new();
            EnumChildWindows(w, collect_child, &mut subs as *mut _ as H);
            for sub in subs {
                let mut owner = 0;
                if GetWindowThreadProcessId(sub, &mut owner) == 0 || owner != browser {
                    continue;
                }
                for method in &methods[..6] {
                    let history = subframes.entry((sub, *method)).or_insert_with(Vec::new);
                    if history.len() == index {
                        if let Ok(px) = capture(sub, method) {
                            history.push(px);
                        }
                    }
                }
            }
        } else {
            assert_eq!(len, 128 * 32 * 4);
            local.push(bytes);
        }
        for (slot, method) in frames.iter_mut().zip(methods) {
            let mut owner = 0;
            assert_ne!(GetWindowThreadProcessId(w, &mut owner), 0);
            assert_eq!(owner, child.pid);
            if slot.len() != index {
                continue;
            }
            let result = if method == "WGC" {
                if index == 0 {
                    let dst = handle(CreateWindowExW(
                        0,
                        wide("STATIC").as_ptr(),
                        wide("").as_ptr(),
                        0x80000000,
                        0,
                        0,
                        128,
                        32,
                        0,
                        0,
                        0,
                        0,
                    ));
                    println!(
                        "DWM thumbnail registration {:?}",
                        crate::graphics::thumbnail(dst, w)
                    );
                    check(DestroyWindow(dst));
                }
                crate::graphics::grab(w, web).map_err(|e| io::Error::other(e.to_string()))
            } else if method == "window DC" {
                let dc = handle(GetDC(w));
                let px: Vec<_> = (0..4096).map(|k| GetPixel(dc, k % 128, k / 128)).collect();
                check(ReleaseDC(w, dc));
                if px.contains(&u32::MAX) {
                    Err(io::Error::other("unreadable window"))
                } else {
                    Ok(px)
                }
            } else {
                capture(w, method)
            };
            match result {
                Ok(px) => slot.push(px),
                Err(err) => println!("{method} failed: {err}"),
            }
        }
    }
    writeln!(input, "stop").unwrap();
    assert_eq!(WaitForSingleObject(child.process, 5000), 0);
    let mut code = 0;
    check(GetExitCodeProcess(child.process, &mut code));
    check(CloseHandle(child.process));
    assert_eq!(code, 0);
    cleanup(job, web, &desktop);
    let mut ok = false;
    for ((_, method), history) in subframes {
        let verified = history.len() == 3 && crate::web::matches_web(&history);
        println!(
            "browser child {method} frames={} verified={verified}",
            history.len()
        );
        ok |= verified;
    }
    for (f, name) in frames.iter().zip(methods) {
        if f.len() != 3 {
            continue;
        }
        let changed = f[0].iter().zip(&f[1]).filter(|(a, b)| a != b).count();
        let pass = if web {
            crate::web::matches_web(f)
        } else {
            changed > 20 && changed < 4096 && f[0] == f[2]
        };
        println!(
            "{name} changed={changed} restored={} verified={pass}",
            f[0] == f[2]
        );
        ok |= pass;
    }
    if web {
        println!("PASS cooperative browser preview; generic_capture={ok}");
    } else {
        let changed = local[0]
            .chunks_exact(4)
            .zip(local[1].chunks_exact(4))
            .filter(|(a, b)| a != b)
            .count();
        assert!(changed > 20 && changed < 4096 && local[0] == local[2]);
        println!("PASS native cross-process preview changed={changed}; generic_capture={ok}");
    }
}
unsafe fn cleanup(job: H, web: bool, desktop: &str) {
    let mut info = [0u32; 12];
    let mut used = 0;
    let mut active = || {
        check(QueryInformationJobObject(
            job,
            1,
            info.as_mut_ptr().cast(),
            48,
            &mut used,
        ));
        info[10]
    };
    if active() != 0 {
        check(TerminateJobObject(job, 0));
    }
    for _ in 0..200 {
        if active() == 0 {
            break;
        }
        sleep(Duration::from_millis(10));
    }
    assert_eq!(active(), 0);
    println!("job empty");
    check(CloseHandle(job));
    if web {
        // launch() created this unique child directory before starting the fixture.
        let exe = env::current_exe().unwrap();
        let base = exe.parent().unwrap().canonicalize().unwrap();
        let dir = base.join(format!("web-{desktop}"));
        assert_eq!(dir.canonicalize().unwrap(), dir);
        for _ in 0..10 {
            if std::fs::remove_dir_all(&dir).is_ok() {
                break;
            }
            sleep(Duration::from_millis(100));
        }
        assert!(!dir.try_exists().unwrap(), "profile cleanup failed");
        println!("profile removed");
    }
}

unsafe fn job_ui(job: H) -> u32 {
    let (mut flags, mut used) = (0u32, 0);
    check(QueryInformationJobObject(
        job,
        4,
        (&mut flags as *mut u32).cast(),
        4,
        &mut used,
    ));
    assert_eq!(used, 4);
    flags
}

// Only a fixed offline fixture. WinSta0 must always retain full UI limits.
unsafe fn probe_web(station: &str, flags: u32) -> bool {
    assert!(matches!(flags, 0 | 1 | 6 | 217 | 222 | 223));
    assert!(valid(station) || (station == "desktop" && flags == 223));
    let desktop = guid();
    if station == "desktop" || visible(GetProcessWindowStation()) {
        bind(station, &desktop);
    } else {
        // A fresh desktop on the verified private station for each probe.
        verify_name(GetProcessWindowStation(), &format!("QCProbe-{station}"));
        verify_station(GetProcessWindowStation());
        bind_desktop(&desktop);
    }
    let job = handle(CreateJobObjectW(0, 0));
    let mut limits = [0u64; 18];
    limits[2] = 0x2008;
    limits[5] = 32;
    check(SetInformationJobObject(job, 9, limits.as_ptr().cast(), 144));
    if flags != 0 {
        check(SetInformationJobObject(
            job,
            4,
            flags.to_le_bytes().as_ptr(),
            4,
        ));
    }
    assert_eq!(job_ui(job), flags);
    let (child, mut input, read) = launch(station, &desktop, true, job);
    println!("host={} limits={flags}", child.pid);
    let mut output = BufReader::new(read);
    writeln!(input, "start").unwrap();
    let w = number(&mut output) as H;
    let mut owner = 0;
    assert_ne!(GetWindowThreadProcessId(w, &mut owner), 0);
    assert_eq!(owner, child.pid);
    let mut count = 0;
    for i in 0..3 {
        if writeln!(input, "{i}").is_err() || output.fill_buf().unwrap().is_empty() {
            break;
        }
        if i == 0 {
            let pid = u32::try_from(number(&mut output)).unwrap();
            let h = handle(OpenProcess(0x1000, 0, pid));
            let mut member = 0;
            check(IsProcessInJob(h, job, &mut member));
            check(CloseHandle(h));
            assert_eq!(member, 1);
            println!("browser verified inside job");
        }
        let len = number(&mut output);
        assert!((1..=1_000_000).contains(&len));
        let mut bytes = vec![0; len];
        output.read_exact(&mut bytes).unwrap();
        crate::web::verify(&bytes, i);
        count += 1;
    }
    if count == 3 {
        writeln!(input, "stop").unwrap();
    }
    drop(input);
    let wait = WaitForSingleObject(child.process, 5000);
    let mut code = 0;
    check(GetExitCodeProcess(child.process, &mut code));
    check(CloseHandle(child.process));
    cleanup(job, true, &desktop);
    assert_eq!(wait, 0);
    match (code, count) {
        (0, 3) => {
            println!("result=verified");
            true
        }
        (42, 0) => {
            println!("result=renderer-launch-failed-18");
            false
        }
        _ => panic!("inconclusive exit={code} frames={count}"),
    }
}

pub unsafe fn run() {
    assert_eq!(size_of::<H>(), 8);
    assert!(!token_info().0);
    check(SetProcessDpiAwarenessContext(-4));
    assert!(!env::vars_os().any(|(k, _)| k
        .to_string_lossy()
        .to_ascii_uppercase()
        .starts_with("WEBVIEW2_")));
    let args: Vec<String> = env::args().skip(1).collect();
    if let [mode, station] = args.as_slice() {
        if mode == "--session" && (valid(station) || station == "desktop") {
            session(station);
            return;
        }
    }
    let start = Instant::now();
    if let [mode, id] = args.as_slice() {
        if matches!(mode.as_str(), "--retain" | "--hold-form") && valid(id) {
            let seconds = if mode == "--hold-form" { 145 } else { 240 };
            let name = wide(&format!("QCProbe-{id}"));
            let station = handle(OpenWindowStationW(name.as_ptr(), 0, WINSTA_READATTRIBUTES));
            verify_station(station);
            let stop = env::current_exe()
                .unwrap()
                .parent()
                .unwrap()
                .join(format!("release-{id}"));
            println!("holding existing noninteractive station as unprivileged user");
            while start.elapsed() < Duration::from_secs(seconds) && !stop.exists() {
                sleep(Duration::from_millis(200));
            }
            check(CloseWindowStation(station));
            return;
        }
    }
    std::thread::spawn(move || {
        sleep(Duration::from_secs(30));
        eprintln!("capture timeout: {:?}", start.elapsed());
        std::process::exit(124);
    });
    match args.as_slice() {
        [mode, station, engine, key]
            if mode == "--offline-form"
                && valid(station)
                && valid(key)
                && matches!(engine.as_str(), "electron" | "chrome") =>
        {
            offline::run_form(station, engine, key)
        }
        [mode, station]
            if matches!(mode.as_str(), "--chrome-test" | "--chrome-reversed")
                && (valid(station) || station == "desktop") =>
        {
            chrome_test(station, mode == "--chrome-reversed")
        }
        [mode, station, mask] if mode == "--probe-web" => {
            probe_web(station, mask.parse().unwrap());
        }
        [mode, station] if mode == "--auto-web" && (station == "desktop" || valid(station)) => {
            // This is a fixed offline preflight, never replay a user action.
            // Only a diagnosed launch failure before frame 0 permits another probe.
            if probe_web(station, 223) {
                println!("route=full-limits");
            } else if station == "desktop" {
                println!("route=private-station-required");
                std::process::exit(2);
            } else if probe_web(station, 0) {
                println!("route=private-station");
            } else {
                println!("route=unavailable");
                std::process::exit(2);
            }
        }
        [mode, station] if mode == "--native" => parent(station, false),
        [mode, station] if mode == "--web" && valid(station) => parent(station, true),
        [mode, station, d, kind] if mode == "--fixture" => fixture(station, d, kind == "web"),
        _ => panic!("usage: --native desktop | --native <station id> | --web <station id>"),
    }
}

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
unsafe fn launch(
    station: &str,
    d: &str,
    web: bool,
    job: H,
) -> (Child, std::fs::File, std::fs::File) {
    use std::os::windows::io::FromRawHandle;
    let exe = env::current_exe().unwrap();
    let path = wide(exe.to_str().unwrap());
    let dir = exe.parent().unwrap().join(format!("web-{d}"));
    if web {
        std::fs::create_dir(&dir).unwrap();
    }
    let cwd = wide(dir.to_str().unwrap());

    let station_name = if station == "desktop" {
        "WinSta0".to_owned()
    } else {
        format!("QCProbe-{station}")
    };
    let desktop = wide(&format!("{station_name}\\QuietControl-{d}"));
    let mut cmd = wide(&format!(
        "capture --fixture {station} {d} {}",
        if web { "web" } else { "native" }
    ));
    let (mut read, mut write, mut input, mut output) = (0, 0, 0, 0);
    check(CreatePipe(&mut read, &mut output, 0, 0));
    check(CreatePipe(&mut input, &mut write, 0, 0));
    for h in [input, output] {
        check(SetHandleInformation(h, 1, 1));
    }
    let mut start: Startup = std::mem::zeroed();
    start.size = size_of::<Startup>() as u32;
    start.desktop = desktop.as_ptr();

    start.fields[7] = 0x100;
    let err = GetStdHandle(-12);
    check(SetHandleInformation(err, 1, 1));
    start.streams = [input, output, err];
    let mut c = Child::default();
    check(CreateProcessW(
        path.as_ptr(),
        cmd.as_mut_ptr(),
        0,
        0,
        1,
        0x08000000,
        0,
        if web { cwd.as_ptr() } else { std::ptr::null() },
        &start,
        &mut c,
    ));
    check(CloseHandle(input));
    check(CloseHandle(output));
    check(CloseHandle(c.thread));
    check(AssignProcessToJobObject(job, c.process));
    let mut member = 0;
    check(IsProcessInJob(c.process, job, &mut member));
    assert_ne!(member, 0);
    (
        c,
        std::fs::File::from_raw_handle(write as _),
        std::fs::File::from_raw_handle(read as _),
    )
}

#[link(name = "user32")]
extern "system" {
    fn EnumChildWindows(w: H, cb: unsafe extern "system" fn(H, H) -> i32, ctx: H) -> i32;
}
unsafe extern "system" fn collect_child(w: H, ctx: H) -> i32 {
    let subs = &mut *(ctx as *mut Vec<H>);
    subs.push(w);
    (subs.len() < 32) as i32
}
