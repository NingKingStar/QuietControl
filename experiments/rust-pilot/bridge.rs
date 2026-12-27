//! Local experiment. Only the bundled isolated demo can be started.
//! Never register this process as an MCP server or as an installed skill.
#![windows_subsystem = "windows"]

use serde_json::{json, Value};
use std::env;
use std::fs::OpenOptions;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::windows::{fs::OpenOptionsExt, process::CommandExt};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const IMAGE: &[u8] = include_bytes!("../../skills/quiet-desktop/scripts/QuietDesktop.exe");
const TOOLS: &[&str] = &["desktop_status", "desktop_start", "list_windows", "inspect_window",
    "desktop_click", "desktop_type", "desktop_drag", "desktop_plan", "desktop_stop"];

fn line(reader: &mut impl BufRead, limit: u64) -> Result<Option<String>> {
    let mut text = String::new();
    let count = reader.take(limit + 1).read_line(&mut text)?;
    if count == 0 { return Ok(None); }
    if count as u64 > limit || !text.ends_with('\n') { return Err("invalid frame length".into()); }
    Ok(Some(text))
}

fn send(out: &mut impl Write, value: &Value) -> Result<()> {
    serde_json::to_writer(&mut *out, value)?;
    out.write_all(b"\n")?;
    Ok(out.flush()?)
}

struct Server {
    child: Child,
    reader: BufReader<ChildStdout>,
    seq: u64,
}

impl Server {
    fn start() -> Result<Self> {
        let run = env::var("QUIETCONTROL_WATCH_TEST")?;
        if run.len() != 32 || !run.bytes().all(|c| c.is_ascii_hexdigit()) ||
           run.bytes().all(|c| c == b'0') {
            return Err("isolated test namespace required".into());
        }
        let root = env::current_exe()?.parent().ok_or("missing parent")?.to_owned();
        let image = root.join("QuietDesktop.exe");
        let mut file = OpenOptions::new().read(true).share_mode(1).open(&image)?;
        if file.metadata()?.len() != IMAGE.len() as u64 { return Err("unexpected runtime size".into()); }
        let mut contents = vec![0; IMAGE.len()];
        file.read_exact(&mut contents)?;
        if contents != IMAGE { return Err("unexpected runtime bytes".into()); }
        let mut child = Command::new(image)
            .current_dir(&root)
            .args(["--mcp-desktop", "--interactive"])
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .env("LOCALAPPDATA", root.join("profile"))
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
        let reader = BufReader::new(child.stdout.take().ok_or("no pipe")?);
        Ok(Self { child, reader, seq: 0 })
    }

    fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.seq += 1;
        send(self.child.stdin.as_mut().ok_or("closed")?,
             &json!({"jsonrpc":"2.0", "id":self.seq, "method":method, "params":params}))?;
        let raw = line(&mut self.reader, 1 << 20)?.ok_or("server exited")?;
        let mut reply: Value = serde_json::from_str(&raw)?;
        if reply["jsonrpc"] != "2.0" || reply["id"] != self.seq || reply.get("error").is_some() ||
           !reply["result"].is_object() { return Err("invalid server response".into()); }
        Ok(reply["result"].take())
    }

    fn call(&mut self, name: &str, args: Value) -> Result<Value> {
        let result = self.rpc("tools/call", json!({"name":name, "arguments":args}))?;
        let item = &result["content"][0];
        let text = item["text"].as_str().ok_or("missing result text")?;
        if result["isError"] != false { return Err(text.to_owned().into()); }
        if item["type"] != "text" { return Err("only text data is expected".into()); }
        Ok(serde_json::from_str(text)?)
    }

    fn handshake(&mut self) -> Result<Value> {
        let info = self.rpc("initialize", json!({"protocolVersion":"2025-06-18",
            "capabilities":{}, "clientInfo":{"name":"qc-local-pilot","version":"1"}}))?;
        if info["serverInfo"]["name"] != "quiet-desktop" || info["serverInfo"]["version"] != "0.10.0-preview" {
            return Err("unsupported server".into());
        }
        send(self.child.stdin.as_mut().ok_or("closed")?,
             &json!({"jsonrpc":"2.0","method":"notifications/initialized"}))?;
        let list = self.rpc("tools/list", json!({}))?;
        let names = list["tools"].as_array().ok_or("no tool list")?;
        if !TOOLS.iter().all(|name| names.iter().any(|t| t["name"] == *name)) {
            return Err("missing tools".into());
        }
        let state = self.call("desktop_status", json!({}))?;
        if state["mode"] != "idle" || state["pid"] != 0 || state["autoLaunch"]["enabled"] != false {
            return Err("not a clean idle instance".into());
        }
        Ok(json!({"ok":true, "tools":TOOLS, "server":info["serverInfo"], "state":state,
                  "pilot":"demo-only","servicePid":self.child.id()}))
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        // EOF is the normal shutdown signal. Only this process's own child is
        // ever eligible for timeout cleanup. The child owns its application job.
        drop(self.child.stdin.take());
        let end = Instant::now() + Duration::from_secs(5);
        while Instant::now() < end {
            if let Ok(Some(_)) = self.child.try_wait() { return; }
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn validate(req: &Value) -> Result<(&str, Value)> {
    let obj = req.as_object().ok_or("object expected")?;
    if obj.keys().any(|key| key != "tool" && key != "args") { return Err("unexpected field".into()); }
    let name = req["tool"].as_str().ok_or("tool expected")?;
    let args = obj.get("args").cloned().unwrap_or_else(|| json!({}));
    if !TOOLS.contains(&name) || !args.is_object() { return Err("unsupported operation".into()); }
    if name == "desktop_start" && args != json!({"mode":"demo"}) { return Err("demo only".into()); }
    Ok((name, args))
}

fn main() -> Result<()> {
    if env::args_os().len() != 1 { return Err("no arguments expected".into()); }
    let mut server = Server::start()?;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    send(&mut output, &server.handshake()?)?;
    while let Some(msg) = line(&mut input, 65536)? {
        if msg.trim_end() == "exit" { break; }
        let req = serde_json::from_str::<Value>(&msg)?;
        let (name,args) = match validate(&req) {
            Ok(v) => v,
            Err(e) => { send(&mut output, &json!({"ok":false,"error":e.to_string()}))?; continue; }
        };
        match server.call(name,args) {
            Ok(value) => send(&mut output, &json!({"ok":true,"result":value}))?,
            Err(err) => {
                send(&mut output, &json!({"ok":false,"error":err.to_string()}))?;
                return Err(err);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn demo_only() {
        assert!(validate(&json!({"tool":"desktop_start","args":{"mode":"demo"}})).is_ok());
        for mode in ["app","pick","existing","charmap"] {
            assert!(validate(&json!({"tool":"desktop_start","args":{"mode":mode}})).is_err());
        }
        assert!(validate(&json!({"tool":"desktop_start","args":{"mode":"demo","path":"x"}})).is_err());
        assert!(validate(&json!({"tool":"desktop_start","args":{"mode":"demo"},"approve":true})).is_err());
        assert!(validate(&json!({"tool":"--allow-project"})).is_err());
    }
    #[test]
    fn strict_framing() {
        assert!(line(&mut &b"no newline"[..], 64).is_err());
        assert!(line(&mut &b"123\n"[..], 3).is_err());
        assert_eq!(line(&mut &b"{}\n"[..], 3).unwrap().unwrap(),"{}\n");
    }
}
