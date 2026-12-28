//! Optional browser MCP server. Only a browser started by us on our private
//! station is controllable. No debug port, existing tabs or shared profile.
#![windows_subsystem = "windows"]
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
        h: Handle,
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
            Ok(Self { h, dir })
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
    struct Browser {
        job: Job,
        pid: u32,

        id: u64,
        send: File,
        rx: mpsc::Receiver<V>,
        stale: bool,
        view: String,
    }
    impl Browser {
        unsafe fn launch(station: &str, desktop: &str) -> R<Self> {
            ensure(valid(station) && valid(desktop), "invalid desktop")?;
            verify_station(GetProcessWindowStation());
            verify_name(GetProcessWindowStation(), &format!("QCProbe-{station}"));
            verify_name(
                GetThreadDesktop(GetCurrentThreadId()),
                &format!("QuietControl-{desktop}"),
            );
            let exe = browser()?;
            let _lock = OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(&exe)
                .map_err(err)?;
            let job = Job::new()?;
            let exe = exe.to_str().ok_or("browser path")?;
            let mut args = wide(&format!("view {station} {desktop}"));
            let (w, send) = pipe(true)?;
            let (r, recv) = pipe(false)?;

            let name = wide(&format!("QCProbe-{station}\\QuietControl-{desktop}"));
            let mut si: Startup = std::mem::zeroed();
            si.size = size_of::<Startup>() as u32;
            si.desktop = name.as_ptr();
            si.fields[7] = 0x100;
            si.streams = [w.0, r.0, 0];
            let mut child = Child::default();
            let cwd = wide(job.dir.to_str().unwrap().trim_start_matches(r"\\?\"));
            ensure(
                CreateProcessW(
                    wide(exe).as_ptr(),
                    args.as_mut_ptr(),
                    0,
                    0,
                    1,
                    0x08000004,
                    0,
                    cwd.as_ptr(),
                    &si,
                    &mut child,
                ) != 0,
                "浏览器启动失败",
            )?;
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
            let (tx, rx) = mpsc::sync_channel(8);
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
                    if value["id"].is_number() && tx.send(value).is_err() {
                        break;
                    }
                }
            });
            Ok(Self {
                job,
                pid: child.pid,

                id: 0,
                send,
                rx,
                stale: false,
                view: String::new(),
            })
        }
        fn cdp(&mut self, method: &str, params: V) -> R<V> {
            ensure(!self.stale, "连接已失效，请停止任务")?;
            self.id += 1;
            let msg = json!({"id":self.id,"method":method,"params":params});
            self.stale = true;
            let mut data = msg.to_string().into_bytes();
            data.push(0);
            self.send.write_all(&data).map_err(err)?;
            let response = self.rx.recv_timeout(Duration::from_secs(12)).map_err(|_| {
                format!("{method} 无响应，请检查 Edge WebView2 运行时，停止任务并核对结果，勿重发")
            })?;
            ensure(
                response["id"] == self.id && response.get("sessionId") == msg.get("sessionId"),
                "浏览器响应不匹配",
            )?;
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
}
fn main() {
    unsafe { host::entry() }
}
