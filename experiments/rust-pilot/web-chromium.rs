// System browsers are opt-in. The caller never supplies process paths,
// command-line switches, a profile, a debugger address or a CDP message.
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, OnceLock,
};
include!("chromium-pipe.rs");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Engine {
    WebView,
    Edge,
    Chrome,
    Editor,
}

#[link(name = "shell32")]
extern "system" {
    fn SHGetFolderPathW(hwnd: H, folder: i32, user: H, flags: u32, path: *mut u16) -> i32;
}

impl Engine {
    fn parse(a: &V) -> R<Self> {
        match a.get("engine") {
            None => Ok(Self::WebView),
            Some(v) if v == "webview2" => Ok(Self::WebView),
            Some(v) if v == "edge" => Ok(Self::Edge),
            Some(v) if v == "chrome" => Ok(Self::Chrome),
            _ => Err("engine 仅支持 webview2、edge、chrome".into()),
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::WebView => "webview2",
            Self::Edge => "edge",
            Self::Chrome => "chrome",
            Self::Editor => "vscode",
        }
    }
    fn path(self) -> R<PathBuf> {
        let relative = match self {
            Self::WebView => return browser(),
            Self::Editor => return editor_path(),
            Self::Edge => r"Microsoft\Edge\Application\msedge.exe",
            Self::Chrome => r"Google\Chrome\Application\chrome.exe",
        };
        // Only machine installations in the OS-resolved Program Files folders.
        for folder in [0x26, 0x2a] {
            let mut buf = [0u16; 260];
            if unsafe { SHGetFolderPathW(0, folder, 0, 0, buf.as_mut_ptr()) } != 0 {
                continue;
            }
            let Some(len) = buf.iter().position(|v| *v == 0) else {
                continue;
            };
            let Ok(root) = String::from_utf16(&buf[..len]) else {
                continue;
            };
            let path = PathBuf::from(root).join(relative);
            if !path.is_absolute() || path.starts_with(r"\\") || !path.is_file() {
                continue;
            }
            if let Ok(actual) = path.canonicalize() {
                if actual == PathBuf::from(format!(r"\\?\{}", path.display())) {
                    return Ok(path);
                }
            }
        }
        Err(format!(
            "未找到系统安装的 {}，未启动其他浏览器",
            self.name()
        ))
    }
}

fn browser_command(engine: Engine, exe: &str, dir: &str, demo: bool) -> String {
    if engine == Engine::WebView {
        unreachable!()
    }
    let offline = if demo {
        r#" --host-resolver-rules="MAP * ~NOTFOUND" --no-proxy-server"#
    } else {
        ""
    };
    format!(
        r#""{exe}" --headless --remote-debugging-pipe --user-data-dir="{dir}\profile" --no-first-run --no-default-browser-check --disable-background-networking --disable-sync --disable-extensions --disable-component-update --disable-default-apps --disable-breakpad --disable-crash-reporter --disable-notifications --disable-domain-reliability --window-size=1024,768 --force-device-scale-factor=1{offline} about:blank"#
    )
}

type Sender = Arc<Mutex<File>>;
fn write_cdp(send: &Sender, msg: &V) -> R<()> {
    let mut bytes = msg.to_string().into_bytes();
    bytes.push(0);
    send.lock()
        .map_err(|_| "pipe")?
        .write_all(&bytes)
        .map_err(err)
}

struct PageBinding {
    session: String,
    target: String,
    scope: Scope,
}
#[derive(Default)]
struct Gate {
    page: OnceLock<PageBinding>,
    blocked: AtomicBool,
}
const FETCH_ID: u64 = 2_000_000_000;
impl Gate {
    // The reader also runs between tool calls. Never leave a navigation
    // interception waiting for the next request from the MCP client.
    fn event(&self, v: &V) -> R<Option<V>> {
        let Some(method) = v["method"].as_str() else {
            return Ok(None);
        };
        let p = &v["params"];
        if matches!(
            method,
            "Inspector.detached"
                | "Inspector.targetCrashed"
                | "Target.detachedFromTarget"
                | "Page.windowOpen"
                | "Page.javascriptDialogOpening"
                | "Browser.downloadWillBegin"
                | "Page.downloadWillBegin"
                | "Page.fileChooserOpened"
        ) {
            return Err(BLOCKED.into());
        }
        let Some(binding) = self.page.get() else {
            return Ok(None);
        };
        let scope = &binding.scope;
        match method {
            "Target.targetCreated" | "Target.targetInfoChanged" => {
                let t = &p["targetInfo"];
                ensure(
                    t["type"] != "page" || t["targetId"] == binding.target,
                    BLOCKED,
                )?;
            }
            "Target.targetDestroyed" | "Target.targetCrashed" => {
                ensure(p["targetId"] != binding.target, BLOCKED)?
            }
            "Page.frameNavigated" if p["frame"].get("parentId").is_none() => {
                ensure(
                    p["frame"]["url"].as_str().is_some_and(|s| scope.allows(s)),
                    BLOCKED,
                )?;
            }
            "Fetch.requestPaused" => {
                ensure(
                    v["sessionId"] == binding.session
                        && p["resourceType"] == "Document"
                        && p["request"]["url"]
                            .as_str()
                            .is_some_and(|s| scope.allows(s))
                        && p["requestId"].is_string(),
                    BLOCKED,
                )?;
                return Ok(Some(
                    json!({"id":FETCH_ID,"sessionId":binding.session,"method":"Fetch.continueRequest","params":{"requestId":p["requestId"]}}),
                ));
            }
            _ => {}
        }
        Ok(None)
    }
}

impl Browser {
    fn attach_browser(&mut self) -> R<()> {
        let mut target = None;
        for _ in 0..60 {
            let data = self.cdp("Target.getTargets", json!({}))?;
            let pages: Vec<_> = data["targetInfos"]
                .as_array()
                .ok_or(BLOCKED)?
                .iter()
                .filter(|p| p["type"] == "page")
                .collect();
            ensure(pages.len() <= 1, BLOCKED)?;
            if let [page] = pages.as_slice() {
                if page["url"] == "about:blank" && page["attached"] == false {
                    target = Some(page["targetId"].as_str().ok_or(BLOCKED)?.to_owned());
                    break;
                }
            }
            sleep(Duration::from_millis(50));
        }
        let id = target.ok_or("未发现唯一的独立空白页")?;
        self.cdp(
            "Browser.setDownloadBehavior",
            json!({"behavior":"deny","eventsEnabled":true}),
        )?;
        let reply = self.cdp(
            "Target.attachToTarget",
            json!({"targetId":id,"flatten":true}),
        )?;
        let session = reply["sessionId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(BLOCKED)?;
        self.target = Some(id);
        self.session = Some(session.to_owned());
        Ok(())
    }
    fn guard_page(&mut self) -> R<()> {
        let Some(session) = &self.session else {
            return Ok(());
        };
        let scope = self.scope()?.clone();
        let page = PageBinding {
            target: self.target.clone().ok_or(BLOCKED)?,
            session: session.clone(),
            scope,
        };
        self.gate.page.set(page).map_err(|_| BLOCKED)?;
        self.command("Target.setDiscoverTargets", json!({"discover":true}), true)?;
        self.cdp(
            "Page.setInterceptFileChooserDialog",
            json!({"enabled":true}),
        )?;
        self.cdp("Network.setBypassServiceWorker", json!({"bypass":true}))?;
        self.cdp("Fetch.enable",json!({"patterns":[{"urlPattern":"*","resourceType":"Document","requestStage":"Request"}]}))?;
        Ok(())
    }
}

#[cfg(test)]
mod chromium_tests {
    use super::*;
    // Protocol smoke test only. Node supplies the ordinary test browser's fd 3/4.
    // The production launcher always requires a private station. No test entry
    // point, path override or fallback is compiled into the shipped executable.
    #[test]
    #[ignore = "requires local Chrome and Edge, runs only an isolated offline form"]
    fn headless_form_transport() {
        use std::{
            os::windows::io::OwnedHandle,
            process::{Command, Stdio},
        };
        const HARNESS: &str = r#"
          const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
          const profile=fs.mkdtempSync(path.join(os.tmpdir(),'qc-pipe-form-'));
          const p=spawn(process.argv[1],['--headless','--remote-debugging-pipe','--user-data-dir='+profile,
            '--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run',
            '--no-default-browser-check','--disable-extensions','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND',
            'about:blank'],{windowsHide:true,stdio:['ignore','ignore','ignore','pipe','pipe']});
          const timer=setTimeout(()=>p.kill(),18000);
          process.stdin.pipe(p.stdio[3]);
          p.stdio[3].on('error',()=>{});
          process.stdout.on('error',e=>{
            if(e.code!=='EPIPE')throw e;
            p.stdio[4].unpipe(process.stdout);
            p.stdio[4].resume();
          });
          p.stdio[4].pipe(process.stdout);
          p.on('close',code=>{
            clearTimeout(timer);
            process.stdin.destroy();
            fs.rmSync(profile,{recursive:true,maxRetries:15,retryDelay:100});
            process.exitCode=code===0?0:1;
          });
        "#;
        for engine in [Engine::Chrome, Engine::Edge] {
            let job = unsafe { Job::new().unwrap() };
            let mut process = Command::new("node.exe")
                .args(["-e", HARNESS])
                .arg(engine.path().unwrap())
                .creation_flags(0x08000000)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let send = File::from(OwnedHandle::from(process.stdin.take().unwrap()));
            let recv = File::from(OwnedHandle::from(process.stdout.take().unwrap()));
            let mut b = Browser::connect(job, process.id(), engine, send, recv);
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                b.attach_browser().unwrap();
                b.navigate(demo_address()).unwrap();
                let picture = b.screenshot().unwrap();
                let page = b.inspect(0).unwrap();
                let fields = &page["items"];
                assert_eq!(fields[0]["name"], "备注");
                let edit = json!({"view":page["view"],"index":0,"text":"浏览器短测"});
                assert_eq!(b.act(&edit, true).unwrap()["valueVerified"], true);
                assert!(b.act(&edit, true).is_err());
                let page = b.inspect(0).unwrap();
                assert_eq!(page["items"][1]["name"], "确认");
                let click = json!({"view":page["view"],"index":1});
                assert_eq!(b.act(&click, false).unwrap()["dispatched"], true);
                assert!(b.act(&click, false).is_err());
                let result = b.inspect(0).unwrap();
                assert!(result["text"]
                    .as_str()
                    .unwrap()
                    .contains("已确认 1 次 浏览器短测"));
                assert_ne!(picture, b.screenshot().unwrap());
                eprintln!(
                    "{}: verified input, stale views, single receipt, two PNGs",
                    engine.name()
                );
            }));
            let _ = b.command("Browser.close", json!({}), true);
            drop(b);
            let status = process.wait().unwrap();
            if let Err(e) = outcome {
                std::panic::resume_unwind(e);
            }
            assert!(status.success());
        }
    }
    #[test]
    fn reject_browser_override_before_request() {
        let mut server = Server::default();
        for args in [
            json!({"url":"demo","engine":"external.exe"}),
            json!({"url":"demo","engine":null}),
            json!({"url":"demo","engine":"edge","endpoint":"local"}),
            json!({"url":"demo","engine":"chrome","profile":"user"}),
            json!({"url":"http://fixture.invalid","engine":"chrome"}),
        ] {
            assert!(server.call("web_start", &args).is_err());
            assert!(!server.requested);
        }
        assert_eq!(Engine::parse(&json!({})).unwrap(), Engine::WebView);
        for e in [Engine::WebView, Engine::Chrome, Engine::Edge] {
            assert_eq!(Engine::parse(&json!({"engine":e.name()})).unwrap(), e);
        }
    }
    #[test]
    fn browser_switches_are_private() {
        let cmd = browser_command(Engine::Chrome, "chrome.exe", "trial", true);
        for required in [
            "--headless",
            "--remote-debugging-pipe",
            "--user-data-dir=",
            "--host-resolver-rules",
            "about:blank",
        ] {
            assert!(cmd.contains(required));
        }
        for forbidden in [
            "--remote-debugging-port",
            "--no-sandbox",
            "--disable-web-security",
        ] {
            assert!(!cmd.contains(forbidden));
        }
    }
    fn bound() -> Gate {
        let gate = Gate::default();
        assert!(gate
            .page
            .set(PageBinding {
                target: "one".into(),
                session: "private".into(),
                scope: Scope::new("https://example.org/").unwrap()
            })
            .is_ok());
        gate
    }
    #[test]
    fn only_authorized_documents_can_continue() {
        let gate = bound();
        let req = |session: &str, url: &str| json!({"method":"Fetch.requestPaused","sessionId":session,"params":{"requestId":"a","resourceType":"Document","request":{"url":url}}});
        let ok = gate
            .event(&req("private", "https://example.org/a"))
            .unwrap()
            .unwrap();
        assert_eq!(ok["method"], "Fetch.continueRequest");
        assert_eq!(ok["sessionId"], "private");
        assert_eq!(ok["params"], json!({"requestId":"a"}));
        assert!(gate.event(&req("other", "https://example.org")).is_err());
        for url in [
            "file:///foo",
            "https://example.org.fake/",
            "https://external.invalid/",
            "data:text/html,hello",
        ] {
            assert!(gate.event(&req("private", url)).is_err());
        }
    }
    #[test]
    fn unexpected_pages_and_downloads_stop_task() {
        let gate = bound();
        for method in [
            "Page.fileChooserOpened",
            "Browser.downloadWillBegin",
            "Page.windowOpen",
            "Page.javascriptDialogOpening",
            "Inspector.detached",
        ] {
            assert!(gate.event(&json!({"method":method})).is_err());
        }
        let created = |id: &str| json!({"method":"Target.targetCreated","params":{"targetInfo":{"targetId":id,"type":"page"}}});
        assert!(gate.event(&created("one")).is_ok());
        assert!(gate.event(&created("two")).is_err());
        assert!(gate.event(&json!({"method":"Page.frameNavigated","params":{"frame":{"url":"https://other.invalid"}}})).is_err());
    }
}
