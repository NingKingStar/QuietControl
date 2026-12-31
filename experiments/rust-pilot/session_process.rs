//! UI Automation can retain an ALPC connection for each inspected process
//! even after COM teardown. Give one isolated workspace its own lifetime.
//! Consent, the client transport and existing-window attachments stay local.
use super::*;
use std::{
    io::BufReader,
    os::windows::{io::AsRawHandle, process::CommandExt},
    process::{Child as Process, Command, Stdio},
};

#[path = "project_uia.rs"]
pub(crate) mod project_uia;

pub(super) const ARG: &str = "--project-session";
const LOST: &str = "隔离任务通信中断，操作结果未确认。请检查状态并停止，勿重发。";
const BAD: &str = "隔离任务消息无效";
const REQUEST_LIMIT: u64 = 512 * 1024;
// capture.rs caps PNG at 5 MiB before base64 encoding.
const RESPONSE_LIMIT: u64 = 8 * 1024 * 1024;

#[link(name = "kernel32")]
extern "system" {
    fn SetHandleInformation(handle: H, mask: u32, flags: u32) -> i32;
}

pub(super) enum Task {
    Local(Worker),
    Remote(SessionProcess),
}

impl Task {
    pub(super) fn open(workflow: bool, monitor: Monitor, app: Option<String>) -> Reply<Self> {
        if let (Some(path), None) = (&app, &monitor) {
            return SessionProcess::start(path).map(Self::Remote);
        }
        // Pinned fixtures and the optional in-process viewer own local handles.
        Worker::open(workflow, monitor, app).map(Self::Local)
    }
    pub(super) fn invoke(&mut self, name: &str, args: &V) -> Answer {
        match self {
            Self::Local(worker) => worker.invoke(name, args),
            Self::Remote(child) => child.invoke(name, args),
        }
    }
    pub(super) fn stop(mut self) -> Reply<()> {
        if let Self::Remote(child) = &mut self {
            child.close()?;
        }
        Ok(())
    }
}

fn read_frame(reader: &mut impl BufRead, limit: u64) -> Reply<Option<(String, V)>> {
    let mut data = Vec::new();
    let n = reader
        .take(limit + 1)
        .read_until(b'\n', &mut data)
        .map_err(|_| LOST)?;
    if n == 0 {
        return Ok(None);
    }
    need(n as u64 <= limit && data.last() == Some(&b'\n'), BAD)?;
    serde_json::from_slice(&data)
        .map(Some)
        .map_err(|_| BAD.into())
}

fn send(out: &mut impl Write, tag: &str, value: &V) -> Reply<()> {
    serde_json::to_writer(&mut *out, &(tag, value)).map_err(|_| LOST)?;
    out.write_all(b"\n")
        .and_then(|_| out.flush())
        .map_err(|_| LOST.into())
}

fn respond(out: &mut impl Write, result: Answer) -> Reply<()> {
    match result {
        Ok(Output::Text(v)) => send(out, "text", &v),
        Ok(Output::Image(s)) => send(out, "image", &V::String(s)),
        Ok(Output::Invalid(s)) | Err(s) => send(out, "error", &V::String(s)),
    }
}

fn start_worker(name: &str, args: &V) -> Reply<Worker> {
    keys(args, &["mode", "path"])?;
    need(name == "desktop_start" && args["mode"] == "app", BAD)?;
    let path = policy::candidate(str_arg(args, "path")?)?;
    // policy::launch reopens the grant and checks the image and peer set.
    Worker::open(false, None, Some(path))
}

pub(super) fn serve() -> Reply<()> {
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    let (name, args) = read_frame(&mut input, REQUEST_LIMIT)?.ok_or(BAD)?;
    let worker = match start_worker(&name, &args) {
        Ok(worker) => worker,
        Err(e) => return respond(&mut out, Err(e)),
    };
    send(&mut out, "text", &V::Null)?;
    // EOF also ends the workspace if the client or the parent disappears.
    while let Some((name, args)) = read_frame(&mut input, REQUEST_LIMIT)? {
        respond(&mut out, worker.invoke(&name, &args))?;
    }
    Ok(())
}

pub(super) struct SessionProcess {
    process: Process,
    sender: Option<mpsc::Sender<Request>>,
    bridge: Option<thread::JoinHandle<()>>,
}

impl SessionProcess {
    fn start(path: &str) -> Reply<Self> {
        let mut child = Self::spawn(ARG)?;
        child.invoke("desktop_start", &json!({"mode":"app","path":path}))?;
        Ok(child)
    }

    fn spawn(role: &str) -> Reply<Self> {
        need(matches!(role, ARG | project_uia::ARG), BAD)?;
        // Never pass the MCP client's pipes through to the task process.
        for id in [-10, -11, -12] {
            let h = unsafe { GetStdHandle(id) };
            if h != 0 && h != -1 {
                need(
                    unsafe { SetHandleInformation(h, 1, 0) } != 0,
                    "隔离管道初始化失败",
                )?;
            }
        }
        let exe = env::current_exe().map_err(|_| "控制器路径不可用")?;
        let _lock = policy::lock_controller(&exe)?;
        let mut process = Command::new(exe)
            .arg(role)
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "无法启动隔离任务")?;
        let (tx, rx) = mpsc::channel::<Request>();
        let mut input = BufReader::new(process.stdout.take().unwrap());
        let mut out = process.stdin.take().unwrap();
        let mut child = Self {
            process,
            sender: Some(tx),
            bridge: None,
        };
        child.bridge = Some(
            thread::Builder::new()
                .name("quiet-session".into())
                .spawn(move || {
                    while let Ok(req) = rx.recv() {
                        if send(&mut out, &req.name, &req.args).is_err() {
                            break;
                        }
                        let Ok(Some((kind, value))) = read_frame(&mut input, RESPONSE_LIMIT) else {
                            break;
                        };
                        let reply = match (kind.as_str(), value) {
                            ("text", v) => Ok(Output::Text(v)),
                            ("image", V::String(s)) => Ok(Output::Image(s)),
                            ("error", V::String(s)) => Err(s),
                            _ => break,
                        };
                        if req.answer.send(reply).is_err() {
                            break;
                        }
                    }
                })
                .map_err(|_| "隔离任务通信初始化失败")?,
        );
        Ok(child)
    }

    fn invoke(&mut self, name: &str, args: &V) -> Answer {
        self.call_with_limit(name, args, Duration::from_secs(20))
    }

    fn call_with_limit(&mut self, name: &str, args: &V, timeout: Duration) -> Answer {
        if self.sender.is_none() {
            return Err(LOST.into());
        }
        let (answer, rx) = mpsc::sync_channel(1);
        let req = Request {
            name: name.into(),
            args: args.clone(),
            answer,
        };
        let sent = self.sender.as_ref().is_some_and(|tx| tx.send(req).is_ok());
        if sent {
            if let Ok(result) = rx.recv_timeout(timeout) {
                return result;
            }
        }
        // No replay after an uncertain input. Reap only our own process.
        let _ = self.process.kill();
        let _ = self.close();
        Err(LOST.into())
    }

    fn close(&mut self) -> Reply<()> {
        let handle = self.process.as_raw_handle() as H;
        if self.sender.take().is_none() && unsafe { WaitForSingleObject(handle, 0) } == 0 {
            return Ok(());
        }
        let graceful = unsafe { WaitForSingleObject(handle, 5000) } == 0;
        if !graceful {
            let _ = self.process.kill();
            need(
                unsafe { WaitForSingleObject(handle, 2000) } == 0,
                "无法确认隔离任务已退出",
            )?;
        }
        if let Some(join) = self.bridge.take() {
            need(
                worker_finished(&join, 1000) && join.join().is_ok(),
                "隔离任务管道未释放",
            )?;
        }
        need(
            graceful && self.process.wait().is_ok_and(|status| status.success()),
            "隔离任务异常退出，请核实结果，勿重发",
        )?;
        Ok(())
    }
}
impl Drop for SessionProcess {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_granted_app_only() {
        for (name, args) in [
            ("desktop_start", json!({"mode":"demo"})),
            (
                "desktop_start",
                json!({"mode":"existing","path":"C:\\app.exe","pid":7}),
            ),
            (
                "desktop_start",
                json!({"mode":"app","path":"C:\\app.exe","workspace":"1234"}),
            ),
            ("desktop_start", json!({"mode":"app","path":"relative.exe"})),
            ("desktop_click", json!({"mode":"app","path":"C:\\app.exe"})),
        ] {
            assert!(start_worker(name, &args).is_err());
        }
    }
    #[test]
    fn frames_preserve_unicode_and_reject_truncation_and_overflow() {
        let v = json!({"text":"一\n二\"\\三"});
        let mut wire = Vec::new();
        send(&mut wire, "test", &v).unwrap();
        let n = wire.len();
        assert!(read_frame(&mut &wire[..n - 1], REQUEST_LIMIT).is_err());
        assert!(read_frame(&mut &wire[..], (n - 1) as u64).is_err());
        let mut cursor = &wire[..];
        assert_eq!(
            read_frame(&mut cursor, n as u64).unwrap(),
            Some(("test".to_owned(), v))
        );
        assert!(read_frame(&mut cursor, REQUEST_LIMIT).unwrap().is_none());
    }
}
