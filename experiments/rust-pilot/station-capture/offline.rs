// External driver for two pinned offline fixtures. Never attach to an existing process.
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    os::windows::io::FromRawHandle,
    path::Path,
};

include!("../chromium-pipe.rs");
#[link(name = "crypt32")]
extern "system" {
    fn CryptStringToBinaryA(
        input: *const u8,
        n: u32,
        flags: u32,
        out: *mut u8,
        bytes: &mut u32,
        skip: H,
        kind: H,
    ) -> i32;
}

struct Owned(H);
impl Drop for Owned {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

unsafe fn pipe(read_child: bool) -> (Owned, File) {
    let (mut a, mut b) = (0, 0);
    check(CreatePipe(&mut a, &mut b, 0, 65536));
    let (child, parent) = if read_child { (a, b) } else { (b, a) };
    let pair = (Owned(child), File::from_raw_handle(parent as _));
    check(SetHandleInformation(child, 1, 1));
    pair
}

unsafe fn start(
    job: H,
    desktop: &str,
    exe: &Path,
    dir: &Path,
    url: &str,
    electron: bool,
) -> (Owned, u32, Driver) {
    let (rx, tx_parent) = pipe(true);
    let (tx, rx_parent) = pipe(false);
    let desk = wide(desktop);
    let mut startup: Startup = std::mem::zeroed();
    startup.desktop = desk.as_ptr();
    let extra = if electron {
        String::new()
    } else {
        format!(" --headless --window-size=512,400 {url}")
    };
    let mut args = wide(&format!(
        r#""{}" --remote-debugging-pipe --user-data-dir="{}\userData" --force-device-scale-factor=1 --no-first-run --no-default-browser-check --disable-background-networking --disable-sync --disable-extensions --disable-component-update --disable-breakpad --disable-crash-reporter --disable-default-apps --no-proxy-server --host-resolver-rules="MAP * ~NOTFOUND"{}"#,
        exe.display(),
        dir.display(),
        extra
    ));
    let mut child = Child::default();
    let (ok, error) = with_chromium_pipes(startup, rx.0, tx.0, |si| {
        let ok = CreateProcessW(
            wide(exe.to_str().unwrap()).as_ptr(),
            args.as_mut_ptr(),
            0,
            0,
            1,
            0x08080004,
            0,
            wide(dir.to_str().unwrap()).as_ptr(),
            si,
            &mut child,
        );
        (ok, io::Error::last_os_error())
    })
    .unwrap();
    assert_ne!(ok, 0, "launch: {error}");
    let proc = Owned(child.process);
    let _thread = Owned(child.thread);
    let mut member = 0;
    if AssignProcessToJobObject(job, child.process) == 0
        || IsProcessInJob(child.process, job, &mut member) == 0
        || member != 1
        || ResumeThread(child.thread) != 1
    {
        let error = io::Error::last_os_error();
        TerminateProcess(child.process, 1);
        panic!("isolated launch failed: {error}");
    }
    println!("browser={} assigned", child.pid);
    (proc, child.pid, Driver::new(rx_parent, tx_parent))
}

struct Driver {
    input: mpsc::Receiver<Value>,
    out: File,
    id: u32,
    session: Option<String>,
}
impl Driver {
    fn new(input: File, out: File) -> Self {
        let (tx, rx) = mpsc::sync_channel(16);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(input);
            loop {
                let mut buf = Vec::new();
                if reader
                    .by_ref()
                    .take(2_000_000)
                    .read_until(0, &mut buf)
                    .is_err()
                    || buf.pop() != Some(0)
                {
                    break;
                }
                let Ok(v) = serde_json::from_slice(&buf) else {
                    break;
                };
                if tx.send(v).is_err() {
                    break;
                }
            }
        });
        Self {
            input: rx,
            out,
            id: 0,
            session: None,
        }
    }
    fn call(&mut self, method: &str, params: Value) -> Value {
        self.id += 1;
        let mut req = json!({"id":self.id,"method":method,"params":params});
        if let Some(s) = &self.session {
            req["sessionId"] = json!(s);
        }
        let mut buf = serde_json::to_vec(&req).unwrap();
        buf.push(0);
        self.out.write_all(&buf).expect("pipe write");
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            let reply = self
                .input
                .recv_timeout(until.saturating_duration_since(Instant::now()))
                .unwrap_or_else(|e| panic!("no {method} response: {e}"));
            if reply.get("id").is_none() {
                assert!(!matches!(
                    reply["method"].as_str(),
                    Some(
                        "Inspector.detached"
                            | "Target.detachedFromTarget"
                            | "Inspector.targetCrashed"
                    )
                ));
                continue;
            }
            assert_eq!(reply["id"], self.id);
            assert_eq!(reply["sessionId"].as_str(), self.session.as_deref());
            assert!(reply.get("error").is_none(), "{method}: {}", reply["error"]);
            return reply["result"].clone();
        }
    }

    fn attach(&mut self, url: &str) {
        let start = Instant::now();
        loop {
            let targets = self.call("Target.getTargets", json!({}));
            let pages: Vec<_> = targets["targetInfos"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|x| x["type"] == "page")
                .collect();
            assert!(pages.len() <= 1, "ambiguous target");
            if let [p] = pages.as_slice() {
                if p["url"] == url {
                    assert_eq!(p["attached"], false);
                    let result = self.call(
                        "Target.attachToTarget",
                        json!({"targetId":p["targetId"],"flatten":true}),
                    );
                    self.session = Some(result["sessionId"].as_str().unwrap().into());
                    return;
                }
            }
            assert!(
                start.elapsed() < Duration::from_secs(7),
                "offline page missing, pages={}",
                pages.len()
            );
            sleep(Duration::from_millis(60));
        }
    }
    fn frame(&mut self, url: &str, initial: bool) -> String {
        // A target may advertise its pending URL before the renderer commits it.
        // Never wait through navigation once the initial document is bound.
        let until = Instant::now() + Duration::from_secs(4);
        loop {
            let tree = self.call("Page.getFrameTree", json!({}));
            let frame = &tree["frameTree"];
            assert!(frame.get("childFrames").is_none());
            let current = frame["frame"]["url"].as_str().unwrap();
            if initial && matches!(current, "" | "about:blank") && Instant::now() < until {
                sleep(Duration::from_millis(35));
                continue;
            }
            assert!(
                current == url,
                "unexpected navigation (initial={initial}, length={}, errorPage={})",
                current.len(),
                current.starts_with("chrome-error:")
            );
            let loader = frame["frame"]["loaderId"].as_str().unwrap();
            assert!(!loader.is_empty());
            return loader.to_owned();
        }
    }
    fn read(&mut self) -> Value {
        let query = r#"(()=>{
          const field=document.querySelector('input'), button=document.querySelector('button');
          if(!field || !button || document.readyState!=='complete')return null;
          const center=e=>{const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
            return document.elementFromPoint(x,y)===e?[x,y]:null;};
          return {field:center(field),button:center(button),focused:document.activeElement===field,
            value:field.value,receipt:document.querySelector('output').textContent};
        })()"#;
        let v = self.call(
            "Runtime.evaluate",
            json!({"expression":query,"returnByValue":true}),
        );
        assert!(v.get("exceptionDetails").is_none(), "failed reading form");
        v["result"]["value"].clone()
    }
    fn click(&mut self, point: &Value) {
        let p = point.as_array().expect("obscured control");
        assert!(p.len() == 2 && p.iter().all(Value::is_number));
        for kind in ["mousePressed", "mouseReleased"] {
            self.call(
                "Input.dispatchMouseEvent",
                json!({"type":kind,"x":p[0],"y":p[1],"button":"left","clickCount":1}),
            );
        }
    }
    fn capture(&mut self, i: usize) {
        let frame = self.call(
            "Page.captureScreenshot",
            json!({"format":"png","fromSurface":true}),
        );
        let s = frame["data"].as_str().unwrap();
        let mut buf = vec![0u8; s.len()];
        let mut len = buf.len() as u32;
        unsafe {
            check(CryptStringToBinaryA(
                s.as_ptr(),
                len,
                1,
                buf.as_mut_ptr(),
                &mut len,
                0,
                0,
            ));
        }
        buf.truncate(len as usize);
        crate::web::verify(&buf, i);
    }
    fn exercise(&mut self, url: &str, text: &str) {
        self.attach(url);
        let loader = self.frame(url, true);
        let mut first = self.read();
        for _ in 0..40 {
            if !first.is_null() {
                break;
            }
            sleep(Duration::from_millis(50));
            first = self.read();
        }
        assert_eq!(first["value"], "");
        assert_eq!(first["receipt"], "");
        self.capture(0);
        assert_eq!(self.frame(url, false), loader);
        self.click(&first["field"]);
        assert_eq!(self.read()["focused"], true);
        assert_eq!(self.frame(url, false), loader);
        self.call("Input.insertText", json!({"text":text}));
        let filled = self.read();
        assert_eq!(filled["value"], text);
        assert_eq!(filled["receipt"], "");
        println!("unicode readback verified");
        assert_eq!(self.frame(url, false), loader);
        self.click(&filled["button"]);
        let saved = self.read();
        assert_eq!(saved["receipt"], format!("1 {text}"));
        assert_eq!(self.frame(url, false), loader);
        self.capture(1);
        assert_eq!(self.read(), saved);
        println!("one trusted click receipt verified");
    }
}

fn fixture_html(id: &str) -> String {
    include_str!("offline-form.html").replace("TESTKEY", id)
}
fn fixture_url(id: &str) -> String {
    let html = fixture_html(id);
    let body: String = html.bytes().map(|b| format!("%{b:02X}")).collect();
    format!("data:text/html,{body}")
}

pub(super) unsafe fn run_form(station: &str, engine: &str, key: &str) {
    assert!(valid(station) && valid(key));
    let base = env::current_exe().unwrap().parent().unwrap().to_owned();
    let electron = engine == "electron";
    let exe = if electron {
        base.join(format!("electron-{key}")).join("electron.exe")
    } else {
        chrome_path()
    };
    let _lock = if electron {
        lock_binary(
            &exe,
            220_000_000,
            "62C62D170A95AA4A3EB3DF05F0D56A3654AB4344F7452E21DEA1334AFED7100F",
        )
    } else {
        lock_binary(&exe, 16_000_000, CHROME_DIGEST)
    };
    let d = guid();
    bind(station, &d);
    verify_station(GetProcessWindowStation());
    verify_name(GetProcessWindowStation(), &format!("QCProbe-{station}"));
    if electron {
        let app = exe.parent().unwrap().join("resources/app");
        fs::create_dir(&app).unwrap();
        fs::write(
            app.join("package.json"),
            br#"{"name":"qc-offline","version":"1.0.0","main":"main.cjs"}"#,
        )
        .unwrap();
        fs::write(app.join("main.cjs"), include_bytes!("offline-electron.cjs")).unwrap();
    }
    let job = handle(CreateJobObjectW(0, 0));
    let mut limits = [0u64; 18];
    limits[2] = 0x2008;
    limits[5] = 32;
    check(SetInformationJobObject(job, 9, limits.as_ptr().cast(), 144));
    let dir = base.join(format!("web-{d}"));
    fs::create_dir(&dir).unwrap();
    let result = std::panic::catch_unwind(|| {
        let url = if electron {
            fs::write(dir.join("fixture.html"), fixture_html(&d)).unwrap();
            format!("qc-form://web-{d}/index.html")
        } else {
            fixture_url(&d)
        };
        let desktop = format!("QCProbe-{station}\\QuietControl-{d}");
        let (proc, pid, mut driver) = start(job, &desktop, &exe, &dir, &url, electron);
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            if electron {
                let until = Instant::now() + Duration::from_secs(8);
                while fs::read_to_string(dir.join("loaded")).ok().as_deref()
                    != Some(&pid.to_string())
                {
                    assert_eq!(
                        WaitForSingleObject(proc.0, 35),
                        258,
                        "app exited before load"
                    );
                    assert!(Instant::now() < until, "load timeout");
                }
                println!("electron document committed");
            }
            driver.exercise(&url, &format!("测试-{}", &d[..8]));
            assert_eq!(WaitForSingleObject(proc.0, 0), 258);
            let (mut data, mut used) = ([0u32; 12], 0);
            check(QueryInformationJobObject(
                job,
                1,
                data.as_mut_ptr().cast(),
                48,
                &mut used,
            ));
            assert!(data[10] >= 2, "no renderer process");
            println!("active job members={}", data[10]);
        }));
        if result.is_err() {
            let mut code = 0;
            GetExitCodeProcess(proc.0, &mut code);
            eprintln!("browser status=0x{code:08x}");
        }
        drop(driver);
        if let Err(e) = result {
            std::panic::resume_unwind(e);
        }
    });
    cleanup(job, true, &d);
    if let Err(e) = result {
        std::panic::resume_unwind(e);
    }
    println!("verified={engine}");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scripted(reply: Value) -> Driver {
        let (tx, rx) = mpsc::channel();
        tx.send(reply).unwrap();
        Driver {
            input: rx,
            out: File::create("NUL").unwrap(),
            id: 0,
            session: None,
        }
    }
    #[test]
    #[should_panic(expected = "ambiguous target")]
    fn reject_extra_page() {
        let p = json!({"type":"page","url":"fixture"});
        scripted(json!({"id":1,"result":{"targetInfos":[p,p]}})).attach("fixture");
    }
    #[test]
    fn wait_only_for_first_commit() {
        let (tx, rx) = mpsc::channel();
        for (id, url) in [(1, ""), (2, "about:blank"), (3, "fixture")] {
            tx.send(
                json!({"id":id,"result":{"frameTree":{"frame":{"url":url,"loaderId":"loaded"}}}}),
            )
            .unwrap();
        }
        let mut d = Driver {
            input: rx,
            out: File::create("NUL").unwrap(),
            id: 0,
            session: None,
        };
        assert_eq!(d.frame("fixture", true), "loaded");
        assert_eq!(d.id, 3);
    }
    #[test]
    #[should_panic(expected = "unexpected navigation")]
    fn reject_blank_after_commit() {
        scripted(
            json!({"id":1,"result":{"frameTree":{"frame":{"url":"about:blank","loaderId":"2"}}}}),
        )
        .frame("fixture", false);
    }
    #[test]
    #[should_panic(expected = "unexpected navigation")]
    fn reject_changed_target() {
        scripted(json!({"id":1,"result":{"frameTree":{"frame":{"url":"other","loaderId":"1"}}}}))
            .frame("fixture", true);
    }
    #[test]
    #[should_panic(expected = "obscured control")]
    fn reject_obscured_control() {
        scripted(Value::Null).click(&Value::Null);
    }
    #[test]
    fn disconnected_click_is_never_retried() {
        let mut d = scripted(json!({"id":1,"result":{}}));
        let result =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| d.click(&json!([100, 20]))));
        assert!(result.is_err());
        assert_eq!(d.id, 2);
    }
    #[test]
    fn descriptor_layout() {
        let d = descriptors(123, 456);
        assert_eq!(&d[..9], &[5, 0, 0, 0, 0, 0, 0, 9, 9]);
        assert_eq!(&d[9..33], &[255; 24]);
        assert_eq!(&d[33..41], &123isize.to_le_bytes());
        assert_eq!(&d[41..], &456isize.to_le_bytes());
    }
    #[test]
    fn bounded_unique_form() {
        let a = fixture_url(&"a".repeat(32));
        assert!(a.starts_with("data:text/html,") && a.len() < 12000);
        assert_ne!(a, fixture_url(&"b".repeat(32)));
        assert!(!a.contains(' '));
    }
}
