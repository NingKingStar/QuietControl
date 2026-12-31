// Experimental opt-in MCP endpoint for a local, disposable VS Code copy.
// No paths, scripts, URLs, key combinations or existing processes from the client.
use std::{fs, time::Instant};
const CODE_SHA: &str = "5CA701A1FACB91FEC1AC6BBAE11FC837821A1DA34DDEBB91A0BAD7E87AB88144";
const CODE_BASE: &str = "6d62b1d5da";
const EDITOR_CHANGED: &str = "编辑器、文档或焦点已变化，停止操作并核实结果，勿重发";

const WORKBENCH: &str = "resources/app/out/vs/code/electron-browser/workbench/workbench.html";
fn editor_path() -> R<PathBuf> {
    let root = env::current_exe().map_err(err)?.with_file_name("code-copy");
    let exe = root.join("Code.exe");
    ensure(
        exe.is_file()
            && root.join(CODE_BASE).join(WORKBENCH).is_file()
            && !root.join("data").try_exists().map_err(err)?,
        "缺少指定版本的独立 VS Code 副本，或副本包含已有数据",
    )?;
    ensure(
        exe.canonicalize().map_err(err)? == PathBuf::from(format!(r"\\?\{}", exe.display())),
        "不接受链接目录",
    )?;
    let page = root.join(CODE_BASE).join(WORKBENCH.replace('/', r"\"));
    ensure(
        page.canonicalize().map_err(err)? == PathBuf::from(format!(r"\\?\{}", page.display())),
        "工作台路径无效",
    )?;
    Ok(exe)
}

#[link(name = "bcrypt")]
extern "system" {
    fn BCryptOpenAlgorithmProvider(h: &mut H, name: *const u16, provider: H, flags: u32) -> i32;
    fn BCryptCloseAlgorithmProvider(h: H, flags: u32) -> i32;
    fn BCryptCreateHash(h: H, hash: &mut H, obj: H, n: u32, secret: H, sz: u32, flags: u32) -> i32;
    fn BCryptHashData(hash: H, data: *const u8, n: u32, flags: u32) -> i32;
    fn BCryptFinishHash(hash: H, buf: *mut u8, n: u32, flags: u32) -> i32;
    fn BCryptDestroyHash(hash: H) -> i32;
}
fn verify_editor_copy(mut file: &File) -> R<()> {
    let mut buf = vec![0u8; 128 * 1024];
    let mut digest = [0u8; 32];
    let (mut alg, mut hash) = (0, 0);
    unsafe {
        ensure(
            BCryptOpenAlgorithmProvider(&mut alg, wide("SHA256").as_ptr(), 0, 0) == 0,
            "hash provider",
        )?;
        let status = BCryptCreateHash(alg, &mut hash, 0, 0, 0, 0, 0);
        if status != 0 {
            BCryptCloseAlgorithmProvider(alg, 0);
            return Err("hash init".into());
        }
        let result = (|| -> R<()> {
            loop {
                let n = file.read(&mut buf).map_err(err)?;
                if n == 0 {
                    break;
                }
                ensure(
                    BCryptHashData(hash, buf.as_ptr(), n as u32, 0) == 0,
                    "hash read",
                )?;
            }
            ensure(
                BCryptFinishHash(hash, digest.as_mut_ptr(), 32, 0) == 0,
                "hash finish",
            )
        })();
        BCryptDestroyHash(hash);
        BCryptCloseAlgorithmProvider(alg, 0);
        result?;
    }
    ensure(
        digest
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<String>()
            == CODE_SHA,
        "VS Code 副本版本未核实",
    )
}
fn editor_env(dir: &str) -> R<Vec<u16>> {
    let mut envs = std::collections::BTreeMap::new();
    for name in [
        "SYSTEMROOT",
        "WINDIR",
        "SYSTEMDRIVE",
        "PROGRAMFILES",
        "PROGRAMFILES(X86)",
        "PROGRAMW6432",
        "COMMONPROGRAMFILES",
        "COMMONPROGRAMFILES(X86)",
        "OS",
        "COMSPEC",
        "NUMBER_OF_PROCESSORS",
        "PROCESSOR_ARCHITECTURE",
    ] {
        if let Ok(value) = env::var(name) {
            envs.insert(name, value);
        }
    }
    envs.insert(
        "PATH",
        format!(
            "{}\\System32",
            env::var("SystemRoot").map_err(|_| "SystemRoot")?
        ),
    );
    for (key, sub) in [
        ("USERPROFILE", "home"),
        ("HOME", "home"),
        ("APPDATA", r"home\AppData\Roaming"),
        ("LOCALAPPDATA", r"home\AppData\Local"),
        ("TMP", "tmp"),
        ("TEMP", "tmp"),
    ] {
        let path = format!(r"{dir}\{sub}");
        fs::create_dir_all(&path).map_err(err)?;
        envs.insert(key, path);
    }
    let mut out = vec![];
    for (k, v) in envs {
        out.extend(wide(&format!("{k}={v}")));
    }
    out.push(0);
    Ok(out)
}

fn editor_command(exe: &str, dir: &str, d: &Draft) -> R<String> {
    let file = d
        .path
        .to_str()
        .ok_or("draft path")?
        .trim_start_matches(r"\\?\");
    let prefs = PathBuf::from(dir).join("profile/User");
    fs::create_dir_all(&prefs).map_err(err)?;
    let settings = json!({
        "telemetry.telemetryLevel":"off","update.mode":"none","extensions.autoUpdate":false,
        "extensions.autoCheckUpdates":false,"workbench.startupEditor":"none","workbench.tips.enabled":false,
        "workbench.welcomePage.walkthroughs.openOnInstall":false,"workbench.editor.enablePreview":false,
        "window.restoreWindows":"none","files.hotExit":"off","files.autoSave":"off","files.encoding":"utf8",
        "editor.hover.enabled":false,"editor.minimap.enabled":false,"editor.wordWrap":"off","editor.renderWhitespace":"none",
        "editor.accessibilitySupport":"on","chat.disableAIFeatures":true,"workbench.editor.enablePreviewFromQuickOpen":false
    });
    fs::write(prefs.join("settings.json"), settings.to_string()).map_err(err)?;
    Ok(format!(
        r#""{exe}" --new-window --remote-debugging-pipe --user-data-dir="{dir}\profile" --extensions-dir="{dir}\extensions" --disable-extensions --disable-updates --skip-welcome --skip-release-notes --disable-telemetry --disable-background-networking --no-proxy-server --host-resolver-rules="MAP * ~NOTFOUND" --force-device-scale-factor=1 "{file}""#
    ))
}

struct Draft {
    path: PathBuf,
    value: String,
    view: Option<String>,
    loader: String,
    url: String,
    saved: bool,
    paused: bool,
}
impl Draft {
    fn new() -> R<Self> {
        let base = env::temp_dir().canonicalize().map_err(err)?;
        ensure(
            !base.to_string_lossy().starts_with(r"\\?\UNC\"),
            "需要本机临时目录",
        )?;
        let path = base.join(format!("QC-{}.txt", guid()));
        OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&path)
            .map_err(err)?;
        Ok(Self {
            path,
            value: String::new(),
            view: None,
            loader: String::new(),
            url: String::new(),
            saved: false,
            paused: false,
        })
    }
    fn name(&self) -> &str {
        self.path.file_name().unwrap().to_str().unwrap()
    }
    fn original_empty(&self) -> bool {
        self.matches_bytes(&[])
    }
    fn disk_matches(&self) -> bool {
        self.matches_bytes(self.value.as_bytes())
    }
    fn matches_bytes(&self, expected: &[u8]) -> bool {
        self.path.canonicalize().ok().as_ref() == Some(&self.path)
            && fs::metadata(&self.path).is_ok_and(|m| m.len() == expected.len() as u64)
            && fs::read(&self.path).is_ok_and(|v| v == expected)
    }
    fn cleanup(&self) -> bool {
        if !self.path.try_exists().unwrap_or(true) {
            return true;
        }
        (self.disk_matches() || self.original_empty()) && fs::remove_file(&self.path).is_ok()
    }
    fn take_view(&mut self, a: &V) -> R<()> {
        ensure(
            self.view.as_ref().is_some_and(|v| a["view"] == *v),
            "视图已过期",
        )?;
        self.view = None;
        Ok(())
    }
}
impl Drop for Draft {
    fn drop(&mut self) {
        self.cleanup();
    }
}

fn editor_schemas() -> V {
    let mut tools = Vec::new();
    for (name, desc, view, text) in [
        ("editor_status", "查看临时编辑器状态", false, false),
        (
            "editor_start",
            "在独立 VS Code 副本中打开一个新建的临时文本。首次需 UAC。",
            false,
            false,
        ),
        (
            "editor_inspect",
            "核对临时文件、编辑器和可见文本，取得一次性 view",
            false,
            false,
        ),
        (
            "editor_type",
            "向空白临时文档写入一行非敏感文本，最长 40 字符",
            true,
            true,
        ),
        (
            "editor_save",
            "让 VS Code 保存临时文本，核对磁盘内容",
            true,
            false,
        ),
        (
            "editor_reopen",
            "仅在保存后用新进程重开临时文本并核对内容",
            true,
            false,
        ),
        ("editor_screenshot", "取得当前编辑器画面", false, false),
        (
            "editor_stop",
            "关闭独立副本并删除本次的临时文本和配置",
            false,
            false,
        ),
    ] {
        let mut fields = json!({});
        let mut required = Vec::new();
        if view {
            fields["view"] = json!({"type":"string"});
            required.push("view");
        }
        if text {
            fields["text"] = json!({"type":"string","minLength":1,"maxLength":40});
            required.push("text");
        }
        tools.push(json!({"name":name,"description":desc,"inputSchema":{"type":"object","properties":fields,"required":required,"additionalProperties":false}}));
    }
    json!({"tools":tools})
}

fn workbench(url: &str, root: &str) -> bool {
    let Some(path) = url
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .strip_prefix("vscode-file://vscode-app/")
    else {
        return false;
    };
    let mut bytes = path.bytes();
    let mut decoded = Vec::new();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let mut get_hex = || bytes.next().and_then(|c| char::from(c).to_digit(16));
            let (Some(h), Some(l)) = (get_hex(), get_hex()) else {
                return false;
            };
            decoded.push((h * 16 + l) as u8);
        } else {
            decoded.push(b);
        }
    }
    let expected = format!("{root}/{CODE_BASE}/{WORKBENCH}");
    decoded.eq_ignore_ascii_case(expected.as_bytes())
}

// Observe the renderer, never the Windows desktop. The only substitution is
// a generated basename. Neither the payload nor any caller JS is evaluated.
const EDITOR_READ: &str = r#"(()=>{
 const visible=e=>e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0;
 const editors=[...document.querySelectorAll('.monaco-workbench .monaco-editor')].filter(e=>visible(e)&&e.querySelector('.view-lines .view-line'));
 const e=editors[0], name=EXPECTED;
 const tab=[...document.querySelectorAll('.tab.active .label-name')].filter(visible);
 const identity=tab.length===1 && tab[0].textContent===name;
 const modal=[...document.querySelectorAll('.monaco-dialog-box,.quick-input-widget,[aria-modal=true]')].some(visible);
 const status={identity,modal,editors:editors.length,tabs:tab.length};
 if(!identity||modal||editors.length!==1)return status;
 const lines=e.querySelectorAll('.view-lines .view-line');
 if(lines.length!==1)return status;
 const line=lines[0],r=line.getBoundingClientRect(),x=Math.round(r.left+3),y=Math.round(r.top+r.height/2);
 const hit=document.elementFromPoint(x,y);
 return {...status,x,y,hit:!!hit&&e.contains(hit),focused:e.contains(document.activeElement),
 text:line.textContent.replace(/\u00a0/g,' ')};
})()"#;

impl Browser {
    fn attach_editor(&mut self, d: &mut Draft) -> R<()> {
        let begin = Instant::now();
        let root = editor_path()?
            .parent()
            .ok_or(EDITOR_CHANGED)?
            .to_str()
            .ok_or(EDITOR_CHANGED)?
            .replace(char::from(92), "/");
        let (id, url) = loop {
            let data = self.cdp("Target.getTargets", json!({}))?;
            let pages = data["targetInfos"].as_array().ok_or(EDITOR_CHANGED)?;
            let mut targets = pages.iter().filter(|v| {
                v["type"] == "page" && v["url"].as_str().is_some_and(|u| workbench(u, &root))
            });
            if let Some(t) = targets.next() {
                ensure(
                    targets.next().is_none() && t["attached"] == false,
                    "工作台目标不唯一或已被占用",
                )?;
                break (
                    t["targetId"].as_str().ok_or(EDITOR_CHANGED)?.to_owned(),
                    t["url"].as_str().unwrap().to_owned(),
                );
            }
            if begin.elapsed() > Duration::from_secs(15) {
                let kinds: Vec<_> = pages
                    .iter()
                    .filter(|p| p["type"] == "page")
                    .map(|p| {
                        p["url"]
                            .as_str()
                            .unwrap_or("")
                            .split(['?', '#'])
                            .next()
                            .unwrap_or("")
                            .rsplit('/')
                            .next()
                            .unwrap_or("")
                            .chars()
                            .take(40)
                            .collect::<String>()
                    })
                    .collect();
                return Err(format!("找不到独立工作台 {kinds:?}"));
            }
            sleep(Duration::from_millis(100));
        };
        let reply = self.cdp(
            "Target.attachToTarget",
            json!({"targetId":id,"flatten":true}),
        )?;
        self.target = Some(id);
        self.session = Some(
            reply["sessionId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or(EDITOR_CHANGED)?
                .to_owned(),
        );
        self.cdp("Page.enable", json!({}))?;
        self.cdp(
            "Emulation.setFocusEmulationEnabled",
            json!({"enabled":true}),
        )?;
        // A target can advertise the pending URL before the renderer has
        // committed its first navigation. Never send input while it is blank.
        let started = Instant::now();
        loop {
            let tree = self.cdp("Page.getFrameTree", json!({}))?;
            let frame = &tree["frameTree"]["frame"];
            let current = frame["url"].as_str().unwrap_or_default();
            let loader = frame["loaderId"].as_str().unwrap_or_default();
            if workbench(current, &root) && !loader.is_empty() {
                d.url = current.to_owned();
                d.loader = loader.to_owned();
                break;
            }
            ensure(
                matches!(current, "" | "about:blank") || current == url,
                &format!(
                    "启动时工作台地址不匹配 {:?} {:?}",
                    current.split(':').next(),
                    current
                        .split(['?', '#'])
                        .next()
                        .unwrap_or("")
                        .rsplit('/')
                        .next()
                        .unwrap_or("")
                        .chars()
                        .take(40)
                        .collect::<String>()
                ),
            )?;
            ensure(
                started.elapsed() < Duration::from_secs(5),
                "等待工作台首个文档超时",
            )?;
            sleep(Duration::from_millis(60));
        }
        self.editor_ready(d, 15)?;
        // VS Code may still be restoring pane geometry on its first paint.
        sleep(Duration::from_millis(300));
        self.editor_ready(d, 2)?;
        Ok(())
    }
    fn editor_read(&mut self, d: &Draft) -> R<V> {
        let tree = self.cdp("Page.getFrameTree", json!({}))?;
        let f = &tree["frameTree"]["frame"];
        ensure(
            f["url"] == d.url && f["loaderId"] == d.loader,
            "工作台文档已切换，停止操作",
        )?;
        let ctx = self.cdp(
            "Page.createIsolatedWorld",
            json!({"frameId":f["id"],"worldName":"qc-editor"}),
        )?;
        self.world(
            ctx["executionContextId"].as_u64().ok_or(EDITOR_CHANGED)?,
            &EDITOR_READ.replace("EXPECTED", &json!(d.name()).to_string()),
        )
    }
    fn editor_ready(&mut self, d: &Draft, secs: u64) -> R<V> {
        let begin = Instant::now();
        loop {
            let v = self.editor_read(d)?;
            // Only the mouse press needs a hit test. A tooltip over the
            // first glyph must not invalidate a verified keyboard save.
            if v["text"] == d.value && (!d.value.is_empty() || v["hit"] == true) {
                return Ok(v);
            }
            if begin.elapsed() >= Duration::from_secs(secs) {
                return Err(format!(
                    "{EDITOR_CHANGED} tab={} identity={} editors={} modal={} hit={} length={:?}",
                    v["tabs"],
                    v["identity"],
                    v["editors"],
                    v["modal"],
                    v["hit"],
                    v["text"].as_str().map(str::len)
                ));
            }
            sleep(Duration::from_millis(100));
        }
    }
    fn editor_action(&mut self, d: &mut Draft, name: &str, a: &V) -> R<V> {
        let v = self.editor_ready(d, 2)?;
        match name {
            "editor_inspect" => {
                d.view = Some(guid());
                Ok(
                    json!({"view":d.view,"file":d.name(),"text":d.value,"focused":v["focused"],"saved":d.saved,"diskMatches":d.disk_matches()}),
                )
            }
            "editor_screenshot" => {
                let img = self.cdp(
                    "Page.captureScreenshot",
                    json!({"format":"png","captureBeyondViewport":false}),
                )?;
                self.editor_ready(d, 2)?;
                Ok(json!(img["data"]
                    .as_str()
                    .filter(|s| s.starts_with("iVBORw0KGgo"))
                    .ok_or("截图失败")?))
            }
            "editor_type" => {
                ensure(
                    v["hit"] == true && d.value.is_empty() && d.disk_matches(),
                    EDITOR_CHANGED,
                )?;
                for kind in ["mousePressed", "mouseReleased"] {
                    self.cdp(
                        "Input.dispatchMouseEvent",
                        json!({"type":kind,"button":"left","clickCount":1,"x":v["x"],"y":v["y"]}),
                    )?;
                }
                ensure(self.editor_ready(d, 2)?["focused"] == true, EDITOR_CHANGED)?;
                self.cdp("Input.insertText", json!({"text":a["text"]}))?;
                d.value = a["text"].as_str().ok_or("text")?.to_owned();
                self.editor_ready(d, 4)?;
                Ok(json!({"verified":true}))
            }
            "editor_save" => {
                ensure(
                    v["focused"] == true && !d.value.is_empty() && !d.saved && d.original_empty(),
                    EDITOR_CHANGED,
                )?;
                for (kind, key, code, vk, modifiers) in [
                    ("rawKeyDown", "Control", "ControlLeft", 17, 2),
                    ("rawKeyDown", "s", "KeyS", 83, 2),
                    ("keyUp", "s", "KeyS", 83, 2),
                    ("keyUp", "Control", "ControlLeft", 17, 0),
                ] {
                    self.cdp("Input.dispatchKeyEvent",json!({"type":kind,"modifiers":modifiers,"key":key,"code":code,"windowsVirtualKeyCode":vk}))?;
                }
                for _ in 0..60 {
                    if d.disk_matches() {
                        self.editor_ready(d, 2)?;
                        d.saved = true;
                        return Ok(json!({"saved":true,"bytes":d.value.len()}));
                    }
                    sleep(Duration::from_millis(100));
                }
                Err("未确认磁盘内容，勿重发".into())
            }
            _ => Err("未知操作".into()),
        }
    }
}

impl Server {
    fn launch_editor(&mut self, d: &mut Draft) -> R<V> {
        let station = self.station.as_ref().ok_or("station")?;
        let desktop = guid();
        ensure(d.disk_matches(), "启动前文件内容不匹配")?;
        let mut b = unsafe {
            if !self.station_bound {
                bind_station(station).map_err(err)?;
                self.station_bound = true;
            }
            self.desktops.bind_next(&desktop).map_err(err)?;
            Browser::launch(
                station,
                &desktop,
                Engine::Editor,
                editor_path()?,
                true,
                Some(d),
            )?
        };
        b.attach_editor(d)
            .map_err(|e| format!("工作台进程 {} {e}", b.pid))?;
        let response = json!({"pid":b.pid,"file":d.name(),"verified":true});
        self.b = Some(b);
        Ok(response)
    }
    fn editor_call(&mut self, name: &str, a: &V) -> R<V> {
        match name {
            "editor_status" => {
                return Ok(
                    json!({"active":self.b.is_some(),"privateStation":self.station_bound,
            "paused":self.draft.as_ref().is_some_and(|d|d.paused)||self.b.as_ref().is_some_and(|b|b.stale||b.gate.blocked.load(Ordering::Acquire)),
            "pid":self.b.as_ref().map(|b|b.pid),"copyPresent":editor_path().is_ok()}),
                )
            }
            "editor_start" => {
                self.prepare_station(
                    || verify_editor_copy(&File::open(editor_path()?).map_err(err)?),
                    |id| unsafe { authorize(id) },
                )?;
                let mut d = Draft::new()?;
                let result = self.launch_editor(&mut d)?;
                self.draft = Some(d);
                return Ok(result);
            }
            "editor_stop" => {
                if let Some(b) = self.b.as_ref() {
                    ensure(b.job.close(), "未确认进程或配置清理")?;
                }
                self.b = None;
                if let Some(d) = self.draft.as_ref() {
                    ensure(d.cleanup(), "未确认临时文档清理")?;
                }
                self.draft = None;
                return Ok(json!({"stopped":true}));
            }
            "editor_type" => ensure(
                a["text"].as_str().is_some_and(valid_line),
                "仅支持一行 1–40 字符的非空文本",
            )?,
            _ => (),
        }
        let d = self.draft.as_mut().ok_or("无临时文档")?;
        ensure(!d.paused, "已暂停，请停止任务")?;
        if matches!(name, "editor_type" | "editor_save" | "editor_reopen") {
            d.take_view(a)?;
        }
        let b = self.b.as_mut().ok_or("无独立副本")?;
        if name == "editor_reopen" {
            ensure(d.saved && d.disk_matches(), "需先确认保存")?;
            d.paused = true;
            b.editor_ready(d, 2)?;
            ensure(b.job.close(), "未确认上次进程关闭")?;
            self.b = None;
            let mut draft = self.draft.take().unwrap();
            let result = self.launch_editor(&mut draft)?;
            draft.paused = false;
            self.draft = Some(draft);
            return Ok(result);
        }
        let result = b.editor_action(d, name, a);
        if result.is_err() {
            d.paused = true;
            d.view = None;
        }
        result
    }
}
fn valid_line(text: &str) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= 40
        && !text
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}
#[cfg(test)]
mod editor_tests {
    use super::*;
    #[test]
    fn no_cross_mode_or_path() {
        let mut normal = Server::default();
        assert!(normal.call("editor_start", &json!({})).is_err());
        assert!(Engine::parse(&json!({"engine":"vscode"})).is_err());
        let mut e = Server {
            editor_mode: true,
            ..Default::default()
        };
        assert!(e.call("web_start", &json!({"url":"demo"})).is_err());
        assert!(e.call("editor_start", &json!({"path":"x.txt"})).is_err());
        assert!(!e.requested);
    }
    #[test]
    fn reject_wrong_target_and_multiline() {
        let path=format!("vscode-file://vscode-app/c:/code-copy/{CODE_BASE}/resources/app/out/vs/code/electron-browser/workbench/workbench.html");
        let root = "C:/code-copy";
        assert!(workbench(&path, root));
        assert!(workbench(&path.replace("c:", "c%3A"), root));
        assert!(!workbench(&path, "C:/another/code-copy"));
        assert!(!workbench(&path.replace("vscode-app", "other"), root));
        assert!(!workbench(&path.replace("code-copy", "other"), root));
        assert!(valid_line("测试123"));
        for s in ["", " ", "a\nb", "x\u{2028}y", &"a".repeat(41)] {
            assert!(!valid_line(s));
        }
    }
    #[test]
    fn wrong_binary_and_unexpected_file_contents_are_rejected() {
        let d = Draft::new().unwrap();
        {
            let file = File::open(&d.path).unwrap();
            assert!(verify_editor_copy(&file).is_err());
        }
        fs::write(&d.path, b"changed").unwrap();
        assert!(!d.disk_matches());
        assert!(!d.cleanup());
        assert_eq!(fs::read(&d.path).unwrap(), b"changed");
        fs::remove_file(&d.path).unwrap();
    }
    #[test]
    fn draft_requires_fresh_view() {
        let mut d = Draft::new().unwrap();
        d.view = Some(guid());
        let args = json!({"view":d.view});
        assert!(d.take_view(&json!({})).is_err());
        d.take_view(&args).unwrap();
        assert!(d.take_view(&args).is_err());
        assert!(d.disk_matches() && d.cleanup());
    }
}
