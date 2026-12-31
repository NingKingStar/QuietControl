//! Test launcher. Only a generated sample in a disposable project can be opened.
//! The actual WPS UI is owned by the signed WPS child, never by this launcher.
#![windows_subsystem = "windows"]
#![allow(dead_code, unused_imports)]
include!("isolation.rs");
fn release_desktop(h: H) {
    unsafe {
        CloseDesktop(h);
    }
}

#[link(name = "kernel32")]
extern "system" {
    fn GetExitCodeProcess(h: H, out: *mut u32) -> i32;
}

fn run() -> Option<()> {
    let here = env::current_exe().ok()?;
    let dir = here.parent()?;
    let test = dir.parent()?.file_name()?.to_str()?;
    if !test.starts_with("wpsprobe-") || dir.file_name()? != "project" {
        return None;
    }
    let desk = current();
    let mut name = [0u16; 80];
    let (mut bytes, mut restrictions) = (0, 0u32);
    if !is_input(desk, 0)
        || unsafe { QueryInformationJobObject(0, 4, &mut restrictions, 4, &mut bytes) } == 0
        || restrictions != 223
        || unsafe { GetUserObjectInformationW(desk, 2, name.as_mut_ptr().cast(), 160, &mut bytes) }
            == 0
        || !(4..=160).contains(&bytes)
    {
        return None;
    }
    let id = String::from_utf16(&name[..bytes as usize / 2 - 1]).ok()?;
    let suffix = id.strip_prefix("QuietControl-")?;
    if suffix.len() != 32 || !suffix.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let mode = std::fs::read_to_string(dir.join("sample.mode")).ok()?;
    let (exe, ext) = match mode.as_str() {
        "writer" => ("wps.exe", "rtf"),
        "sheet" => ("wps.exe", "xlsx"),
        _ => return None,
    };
    let image = dir.join("office6").join(exe);
    let doc = dir.join(format!("QC-{test}.{ext}"));
    if !doc.is_file() || !image.is_file() {
        return None;
    }
    let _pin = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&image)
        .ok()?;
    let desktop = wide(&format!("WinSta0\\{id}"));
    let mut startup: Start = unsafe { std::mem::zeroed() };
    startup.size = std::mem::size_of::<Start>() as u32;
    startup.desktop = desktop.as_ptr();
    let mut child = Child::default();
    let mut args = wide(&format!("\"{}\" \"{}\"", image.display(), doc.display()));
    let report = dir.join(format!("{mode}.pid"));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(report)
        .ok()?;
    unsafe {
        if CreateProcessW(
            wide(image.to_str()?).as_ptr(),
            args.as_mut_ptr(),
            0,
            0,
            0,
            0,
            0,
            wide(image.parent()?.to_str()?).as_ptr(),
            &startup,
            &mut child,
        ) == 0
        {
            return None;
        }
        CloseHandle(child.thread);
        writeln!(file, "{}", child.pid).ok()?;
        if WaitForSingleObject(child.process, 35000) == 0 {
            let mut exit = 0;
            GetExitCodeProcess(child.process, &mut exit);
            writeln!(file, "exit={exit}").ok()?;
        }
        CloseHandle(child.process);
    }
    // A multi-process application can hand off to its own project child.
    // Never follow an external process. The parent MCP job bounds all children.
    thread::sleep(Duration::from_secs(35));
    Some(())
}
fn main() {
    if run().is_none() {
        std::process::exit(2);
    }
}
