//! Optional browser MCP server. Only a browser started by us on our private
//! station is controllable. No debug port, existing tabs or shared profile.
#![windows_subsystem = "windows"]
#[path = "web-scope.rs"]
mod web_scope;
#[allow(dead_code)]
mod host {
    include!("station-probe.rs");
    include!("web-win.rs");
    use serde_json::{json, Value as V};
    use std::{
        fs::{File, OpenOptions},
        io::{BufRead, BufReader, Read, Write},
        os::windows::{fs::OpenOptionsExt, io::FromRawHandle, process::CommandExt},
        path::PathBuf,
        sync::mpsc,
        thread,
    };
    type R<T> = Result<T, String>;
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            h: H,
            op: *const u16,
            exe: *const u16,
            args: *const u16,
            dir: *const u16,
            show: i32,
        ) -> H;
    }
    struct Handle(H);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
    fn ensure(ok: bool, error: &str) -> R<()> {
        if ok {
            Ok(())
        } else {
            Err(error.into())
        }
    }
    fn err(e: io::Error) -> String {
        format!("Windows: {e}")
    }
    fn browser() -> R<PathBuf> {
        let path = env::current_exe()
            .map_err(err)?
            .with_file_name("quiet-view.exe");
        ensure(
            path.with_file_name("WebView2Loader.dll").is_file(),
            "缺少 WebView2Loader.dll",
        )?;
        ensure(path.is_file(), "缺少网页运行组件")?;
        Ok(path)
    }
    unsafe fn authorize(id: &str) -> R<()> {
        ensure(valid(id), "invalid session")?;
        let exe = env::current_exe().map_err(err)?;
        // The ShellExecute broker exits before the server binds to a station.
        let result = std::process::Command::new(exe)
            .args(["--request", id])
            .creation_flags(0x08000000)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(err)?;
        ensure(result.success(), "未同意或无法创建独立窗口站，未启动浏览器")?;
        for _ in 0..100 {
            let h = OpenWindowStationW(
                wide(&format!("QCProbe-{id}")).as_ptr(),
                0,
                WINSTA_READATTRIBUTES,
            );
            if h != 0 {
                verify_station(h);
                verify_name(h, &format!("QCProbe-{id}"));
                // This handle is held for the lifetime of this short-lived process.
                return Ok(());
            }
            sleep(Duration::from_millis(40));
        }
        Err("未获得临时窗口站，检查 UAC 所用账户".into())
    }
    unsafe fn pipe(child_reads: bool) -> R<(Handle, File)> {
        let (mut r, mut w) = (0, 0);
        ensure(CreatePipe(&mut r, &mut w, 0, 0) != 0, "pipe")?;
        let (kid, parent) = if child_reads { (r, w) } else { (w, r) };
        let pair = (Handle(kid), File::from_raw_handle(parent as _));
        ensure(SetHandleInformation(kid, 1, 1) != 0, "pipe inheritance")?;
        Ok(pair)
    }
    struct Job {
        h: Arc<Handle>,
        dir: PathBuf,
    }
    impl Job {
        unsafe fn new() -> R<Self> {
            let h = Handle(CreateJobObjectW(0, 0));
            let mut limits = [0u64; 18];
            limits[2] = 0x2008;
            limits[5] = 48;
            ensure(
                h.0 != 0 && SetInformationJobObject(h.0, 9, limits.as_ptr().cast(), 144) != 0,
                "job limits",
            )?;
            let root = env::temp_dir().canonicalize().map_err(err)?;
            ensure(
                root.to_string_lossy().starts_with(r"\\?\")
                    && !root.to_string_lossy().starts_with(r"\\?\UNC\"),
                "需要本机临时目录",
            )?;
            let dir = root.join(format!("QuietWeb-{}", guid()));
            std::fs::create_dir(&dir).map_err(err)?;
            Ok(Self {
                h: Arc::new(h),
                dir,
            })
        }
        fn close(&self) -> bool {
            unsafe {
                TerminateJobObject(self.h.0, 0);
                for _ in 0..100 {
                    let (mut data, mut used) = ([0u32; 12], 0);
                    if QueryInformationJobObject(
                        self.h.0,
                        1,
                        data.as_mut_ptr().cast(),
                        48,
                        &mut used,
                    ) != 0
                        && data[10] == 0
                    {
                        if !self.dir.try_exists().unwrap_or(true) {
                            return true;
                        }
                        if self.dir.canonicalize().ok().as_ref() != Some(&self.dir) {
                            return false;
                        }
                        if std::fs::remove_dir_all(&self.dir).is_ok() {
                            return true;
                        }
                    }
                    sleep(Duration::from_millis(20));
                }
                false
            }
        }
    }
    impl Drop for Job {
        fn drop(&mut self) {
            self.close();
        }
    }
    include!("web-chromium.rs");
    struct Browser {
        engine: Engine,
        session: Option<String>,
        target: Option<String>,
        gate: Arc<Gate>,
        job: Job,
        pid: u32,

        id: u64,
        send: Sender,
        rx: mpsc::Receiver<V>,
        stale: bool,
        scope: Option<Scope>,
        view: Option<WebView>,
    }
    impl Browser {
        unsafe fn launch(
            station: &str,
            desktop: &str,
            engine: Engine,
            exe: PathBuf,
            demo: bool,
            draft: Option<&Draft>,
        ) -> R<Self> {
            ensure(valid(station) && valid(desktop), "invalid desktop")?;
            verify_station(GetProcessWindowStation());
            verify_name(GetProcessWindowStation(), &format!("QCProbe-{station}"));
            verify_name(
                GetThreadDesktop(GetCurrentThreadId()),
                &format!("QuietControl-{desktop}"),
            );
            let _lock = OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(&exe)
                .map_err(err)?;
            let job = Job::new()?;
            if engine == Engine::Editor {
                verify_editor_copy(&_lock)?;
            }
            let exe = exe.to_str().ok_or("browser path")?;
            let native = engine != Engine::WebView;
            let dir = job
                .dir
                .to_str()
                .ok_or("profile path")?
                .trim_start_matches(r"\\?\");
            let mut private_env = Vec::new();
            let mut args = if engine == Engine::Editor {
                let draft = draft.ok_or("expected private draft")?;
                private_env = editor_env(dir)?;
                wide(&editor_command(exe, dir, draft)?)
            } else if native {
                wide(&browser_command(engine, exe, dir, demo))
            } else {
                wide(&format!("view {station} {desktop}"))
            };
            let (w, send) = pipe(true)?;
            let (r, recv) = pipe(false)?;

            let name = wide(&format!("QCProbe-{station}\\QuietControl-{desktop}"));
            let mut si: Startup = std::mem::zeroed();
            si.size = size_of::<Startup>() as u32;
            si.desktop = name.as_ptr();
            let mut child = Child::default();
            let cwd = wide(dir);
            let mut spawn = |startup: &Startup| {
                let flags = 0x08000004
                    | if native { 0x80000 } else { 0 }
                    | if private_env.is_empty() { 0 } else { 0x400 };
                ensure(
                    CreateProcessW(
                        wide(exe).as_ptr(),
                        args.as_mut_ptr(),
                        0,
                        0,
                        1,
                        flags,
                        if private_env.is_empty() {
                            0
                        } else {
                            private_env.as_ptr() as H
                        },
                        cwd.as_ptr(),
                        startup,
                        &mut child,
                    ) != 0,
                    "浏览器启动失败",
                )
            };
            if native {
                with_chromium_pipes(si, w.0, r.0, spawn).map_err(err)??;
            } else {
                si.fields[7] = 0x100;
                si.streams = [w.0, r.0, 0];
                spawn(&si)?;
            }
            let (p, t) = (Handle(child.process), Handle(child.thread));
            drop((w, r));
            let mut member = 0;
            if AssignProcessToJobObject(job.h.0, p.0) == 0
                || IsProcessInJob(p.0, job.h.0, &mut member) == 0
                || member != 1
                || ResumeThread(t.0) != 1
            {
                TerminateProcess(p.0, 1);
                return Err("浏览器隔离失败".into());
            }
            Ok(Self::connect(job, child.pid, engine, send, recv))
        }
        fn connect(job: Job, pid: u32, engine: Engine, send: File, recv: File) -> Self {
            let native = engine != Engine::WebView;
            let (tx, rx) = mpsc::sync_channel(8);
            let gate = Arc::new(Gate::default());
            let guard = gate.clone();
            let send = Arc::new(Mutex::new(send));
            let writer = Arc::downgrade(&send);
            let owner = job.h.clone();
            thread::spawn(move || {
                let mut input = BufReader::new(recv);
                loop {
                    let mut data = Vec::new();
                    if (&mut input)
                        .take(12000000)
                        .read_until(0, &mut data)
                        .is_err()
                        || data.pop() != Some(0)
                    {
                        break;
                    }
                    let Ok(value) = serde_json::from_slice::<V>(&data) else {
                        break;
                    };
                    if native {
                        let action = if value["id"] == FETCH_ID {
                            if value["error"].is_null() {
                                continue;
                            }
                            Err(BLOCKED.into())
                        } else {
                            guard.event(&value)
                        };
                        if action
                            .and_then(|a| match a {
                                Some(m) => write_cdp(&writer.upgrade().ok_or(BLOCKED)?, &m),
                                None => Ok(()),
                            })
                            .is_err()
                        {
                            guard.blocked.store(true, Ordering::Release);
                            unsafe {
                                TerminateJobObject(owner.0, 1);
                            }
                            break;
                        }
                    }
                    if value["id"].is_number() && tx.send(value).is_err() {
                        break;
                    }
                }
            });
            Self {
                engine,
                gate,
                session: None,
                target: None,
                job,
                pid,
                id: 0,
                send,
                rx,
                stale: false,
                scope: None,
                view: None,
            }
        }
        fn cdp(&mut self, method: &str, params: V) -> R<V> {
            self.command(method, params, false)
        }
        fn command(&mut self, method: &str, params: V, browser_level: bool) -> R<V> {
            ensure(!self.gate.blocked.load(Ordering::Acquire), BLOCKED)?;
            ensure(!self.stale, "连接已失效，请停止任务")?;
            self.id += 1;
            ensure(self.id < FETCH_ID, "请求上限")?;
            let mut msg = json!({"id":self.id,"method":method,"params":params});
            if !browser_level {
                if let Some(s) = &self.session {
                    msg["sessionId"] = json!(s);
                }
            }
            self.stale = true;
            write_cdp(&self.send, &msg)?;
            let reply = self.rx.recv_timeout(Duration::from_secs(12));
            ensure(!self.gate.blocked.load(Ordering::Acquire), BLOCKED)?;
            let response = reply.map_err(|_| {
                format!(
                    "{} {method} 无响应，停止任务并核对结果，勿重发",
                    self.engine.name()
                )
            })?;
            ensure(
                response["id"] == self.id && response.get("sessionId") == msg.get("sessionId"),
                "浏览器响应不匹配",
            )?;
            ensure(response["blocked"] != true, BLOCKED)?;
            self.stale = false;
            ensure(
                response["error"].is_null(),
                &format!("{method} 失败，请核对状态"),
            )?;
            Ok(response["result"].clone())
        }
        fn eval(&mut self, expr: &str) -> R<V> {
            let r = self.cdp(
                "Runtime.evaluate",
                json!({"expression":expr,"returnByValue":true,"timeout":3000}),
            )?;
            ensure(r["exceptionDetails"].is_null(), "页面已更改，请重新读取")?;
            Ok(r["result"]["value"].clone())
        }
    }
    include!("web-tools.rs");
    include!("editor.rs");

    #[cfg(test)]
    mod tests {
        use super::*;

        #[link(name = "user32")]
        extern "system" {
            fn OpenDesktopW(name: *const u16, flags: u32, inherit: i32, access: u32) -> H;
        }

        unsafe fn assert_released(id: &str) {
            let name = wide(&format!("QuietControl-{id}"));
            for _ in 0..50 {
                let h = OpenDesktopW(name.as_ptr(), 0, 0, 1);
                if h == 0 {
                    assert_eq!(io::Error::last_os_error().raw_os_error(), Some(2));
                    return;
                }
                check(CloseDesktop(h));
                sleep(Duration::from_millis(10));
            }
            panic!("private desktop still exists");
        }

        // Exercise the production ordering without starting a broker or a browser.
        #[test]
        fn failed_approval_is_not_retried_after_stop() {
            let mut server = Server::default();
            let args = json!({"url":"demo"});
            let never = |_: &str| -> R<()> { panic!("unexpected approval request") };
            let no_check = || -> R<()> { panic!("unexpected browser check") };
            assert!(server
                .prepare_start(&json!({"url":"http://fixture.invalid"}), no_check, never)
                .is_err());
            assert!(server
                .prepare_start(&args, || Err("missing".into()), never)
                .is_err());
            assert!(!server.requested && server.station.is_none());
            let denied = server.prepare_start(
                &args,
                || Ok(()),
                |id| {
                    assert!(valid(id));
                    Err("denied".into())
                },
            );
            assert_eq!(denied.unwrap_err(), "denied");
            for _ in 0..2 {
                assert_eq!(
                    server.call("web_stop", &json!({})).unwrap()["stopped"],
                    true
                );
                let status = server.call("web_status", &json!({})).unwrap();
                assert_eq!(status["approvalFailed"], true);
                assert_eq!(status["privateStation"], false);
                assert_eq!(status["active"], false);
                assert!(status["pid"].is_null());
                assert!(server.prepare_start(&args, no_check, never).is_err());
            }
        }

        #[test]
        fn one_approval_covers_later_starts_in_same_service() {
            let mut server = Server::default();
            let args = json!({"url":"demo"});
            let mut calls = 0;
            for _ in 0..3 {
                let page = server
                    .prepare_start(
                        &args,
                        || Ok(()),
                        |id| {
                            calls += 1;
                            assert!(valid(id));
                            Ok(())
                        },
                    )
                    .unwrap();
                assert_eq!(page, demo_address());
            }
            assert_eq!(calls, 1);
            assert_eq!(
                server.call("web_status", &json!({})).unwrap()["approvalFailed"],
                false
            );
        }

        #[test]
        fn refuses_ambiguous_urls_before_any_station_request() {
            for url in [
                "",
                "file:///C:/",
                "https://:80/",
                "http://fixture.invalid",
                "https://user@host",
                "https://example.org:99999/",
                "https://example.org\\@other",
                "https://a b",
            ] {
                assert!(address(url).is_err());
            }
            assert!(address("https://example.org/test?q=demo#test").is_ok());
            assert!(address("demo").is_ok());
        }
        #[test]
        fn reject_cross_origin_and_replaced_documents() {
            let allowed = Scope::new("https://example.org/").unwrap();
            let mut f = json!({"url":"https://example.org/stage?marker=fake","id":"frame","loaderId":"first","securityOrigin":"https://example.org"});
            let first = Document::read(&f, &allowed).unwrap();
            f["loaderId"] = json!("next");
            assert!(Document::read(&f, &allowed).unwrap() != first);
            f["loaderId"] = json!("first");
            f["urlFragment"] = json!("#changed");
            assert!(Document::read(&f, &allowed).unwrap() != first);
            f["securityOrigin"] = json!("https://other.invalid");
            assert!(Document::read(&f, &allowed).is_err());
            f["securityOrigin"] = json!("https://example.org");
            f["url"] = json!("https://other.invalid/?fake");
            assert!(Document::read(&f, &allowed).is_err());
            f["url"] = json!("https://example.org/");
            f["unreachableUrl"] = json!("https://example.org/unavailable");
            assert!(Document::read(&f, &allowed).is_err());
        }
        #[test]
        fn task_desktops_retire_on_rotation_and_failed_bind() {
            let (desktops, last, borrowed, initial) = thread::spawn(|| unsafe {
                assert!(!token_info().0);
                let initial = guid();
                let borrowed = create_task_desktop(&initial).unwrap();
                check(SetThreadDesktop(borrowed));
                let mut desktops = TaskDesktops::default();
                let mut last = guid();
                desktops.bind_next(&last).unwrap();
                for _ in 0..64 {
                    let next = guid();
                    desktops.bind_next(&next).unwrap();
                    assert_released(&last);
                    verify_name(desktops.bound, &format!("QuietControl-{next}"));
                    last = next;
                }
                verify_name(borrowed, &format!("QuietControl-{initial}"));
                // A thread owning a window may not rebind. This must leave
                // the live desktop intact and close only the unused candidate.
                let window = handle(CreateWindowExW(
                    0,
                    wide("STATIC").as_ptr(),
                    wide("").as_ptr(),
                    0,
                    0,
                    0,
                    16,
                    16,
                    0,
                    0,
                    0,
                    0,
                ));
                let rejected = guid();
                let failed = desktops.bind_next(&rejected);
                check(DestroyWindow(window));
                assert!(failed.is_err());
                assert_released(&rejected);
                assert_eq!(desktops.bound, GetThreadDesktop(GetCurrentThreadId()));
                verify_name(desktops.bound, &format!("QuietControl-{last}"));
                let next = guid();
                desktops.bind_next(&next).unwrap();
                assert_released(&last);
                (desktops, next, borrowed, initial)
            })
            .join()
            .unwrap();
            unsafe {
                drop(desktops);
                assert_released(&last);
                check(CloseDesktop(borrowed));
                assert_released(&initial);
            }
        }
    }
}
fn main() {
    unsafe { host::entry() }
}
