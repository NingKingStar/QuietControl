//! Keep UIA references for at most one additional project application in a
//! separate process. The workspace retains the job, grants and all input
//! decisions. A stopped app cannot leave COM connections on the main worker.
//! No socket, desktop name lookup, arbitrary process selection or MCP endpoint.
use super::*;
use std::cell::RefCell;

pub(crate) const ARG: &str = "--project-uia";
const INVALID: &str = "追加应用的控件连接无法核实";
const BROKEN: &str = "控件连接超时或中断，操作结果未确认。请停止实例，勿重发。";
const WAIT_TIMEOUT: u32 = 258;

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentProcess() -> H;
    fn GetProcessId(process: H) -> u32;
    fn GetNamedPipeServerProcessId(pipe: H, id: *mut u32) -> i32;
    fn DuplicateHandle(
        source: H,
        handle: H,
        target: H,
        out: *mut H,
        access: u32,
        inherit: i32,
        options: u32,
    ) -> i32;
    fn WaitForMultipleObjects(n: u32, handles: *const H, all: i32, timeout: u32) -> u32;
}

fn alive(h: H) -> bool {
    h > 0 && unsafe { WaitForSingleObject(h, 0) } == WAIT_TIMEOUT
}

// This transport is internal to two copies of the same executable.
// Preserve the native handles and identities required by uia::perform.
fn encode(i: &Item) -> V {
    json!([i.id, i.name, i.kind, i.state, i.xy, i.handle, i.action, i.label])
}
fn decode(v: V) -> Reply<Item> {
    let (id, name, kind, state, xy, handle, action, label) =
        serde_json::from_value(v).map_err(|_| INVALID)?;
    Ok(Item {
        id,
        name,
        kind,
        state,
        xy,
        handle,
        action,
        label,
    })
}
fn items(v: V) -> Reply<Vec<Item>> {
    let V::Array(rows) = v else {
        return Err(INVALID.into());
    };
    need(rows.len() <= 10000, INVALID)?;
    rows.into_iter().map(decode).collect()
}
fn pack(rows: &[Item]) -> V {
    V::Array(rows.iter().map(encode).collect())
}

struct Peer {
    pid: u32,
    target: ProcHandle,
    channel: SessionProcess,
}
impl Peer {
    fn open(s: &Session, pid: u32) -> Reply<Self> {
        s.check()?;
        let (project, allowed) = s.helpers.as_ref().ok_or(INVALID)?;
        let target = job_process(s.job, pid)?.ok_or(INVALID)?;
        need(pid != s.child.pid && allowed(project, target.0), INVALID)?;
        let channel = SessionProcess::spawn(ARG)?;
        let mut peer = Self {
            pid,
            target,
            channel,
        };
        let receiver = peer.channel.process.as_raw_handle() as H;
        let own = unsafe { GetCurrentProcess() };
        // Duplicate only into our newly created process. Process handles have
        // SYNCHRONIZE and QUERY_LIMITED_INFORMATION. Do not duplicate the job:
        // its last handle must still close with the workspace, even on a crash.
        let copy = |h: H, rights: u32| -> Reply<H> {
            let mut to = 0;
            need(
                unsafe { DuplicateHandle(own, h, receiver, &mut to, rights, 0, 0) } != 0 && to > 0,
                INVALID,
            )?;
            Ok(to)
        };
        let binding = json!({
            "parent":copy(own,0x101000)?, "target":copy(peer.target.0,0x101000)?,
            "primary":copy(s.child.process,0x101000)?, "desk":copy(s.desk,0x41)?,
            "project":project, "pid":pid
        });
        let response = peer.request("bind", &binding)?;
        need(response == pid && alive(peer.target.0), INVALID)?;
        s.check()?;
        Ok(peer)
    }
    fn request(&mut self, op: &str, args: &V) -> Reply<V> {
        match self
            .channel
            .call_with_limit(op, args, Duration::from_secs(8))
        {
            Ok(Output::Text(v)) => Ok(v),
            Err(e) if e != LOST => Err(e),
            _ => Err(BROKEN.into()),
        }
    }
}

#[derive(Default)]
pub(crate) struct Automation(RefCell<Option<Peer>>);
impl Automation {
    pub(crate) fn retire(&mut self) -> Reply<()> {
        let slot = self.0.get_mut();
        if let Some(peer) = slot {
            let gone = !alive(peer.target.0);
            let dead =
                peer.channel.sender.is_none() || !alive(peer.channel.process.as_raw_handle() as H);
            if gone || dead {
                slot.take().unwrap().channel.close()?;
                need(gone, BROKEN)?;
            }
        }
        Ok(())
    }
    fn request(&self, s: &Session, root: H, pid: u32, op: &str, payload: V) -> Reply<V> {
        s.check()?;
        need(s.owner(root)? == pid && pid != s.child.pid, INVALID)?;
        let mut slot = self.0.try_borrow_mut().map_err(|_| INVALID)?;
        // Only explicit discovery may start a new connection. A lost binding
        // or changed selection can never be retried by an input request.
        if op == "page" && slot.as_ref().map(|p| p.pid) != Some(pid) {
            if let Some(mut prior) = slot.take() {
                prior.channel.close()?;
            }
            *slot = Some(Peer::open(s, pid)?);
        }
        let peer = slot.as_mut().ok_or(INVALID)?;
        need(peer.pid == pid && alive(peer.target.0), INVALID)?;
        peer.request(op, &json!([root, payload]))
    }
    pub(crate) fn page(
        &self,
        s: &Session,
        root: H,
        pid: u32,
        ids: &[String],
        offset: usize,
    ) -> Reply<(Vec<Item>, Option<usize>)> {
        if pid == s.child.pid {
            return uia::page(root, pid, ids, offset);
        }
        let result = self.request(s, root, pid, "page", json!([ids, offset]))?;
        let (rows, next): (V, Option<usize>) =
            serde_json::from_value(result).map_err(|_| INVALID)?;
        Ok((items(rows)?, next))
    }
    pub(crate) fn known(&self, s: &Session, root: H, pid: u32) -> Option<Vec<Item>> {
        if pid == s.child.pid {
            return uia::known(root, pid);
        }
        items(self.request(s, root, pid, "known", V::Null).ok()?).ok()
    }
    pub(crate) fn refresh(
        &self,
        s: &Session,
        root: H,
        pid: u32,
        wanted: &[Item],
    ) -> Reply<Vec<Item>> {
        if pid == s.child.pid {
            return uia::refresh(root, pid, wanted);
        }
        items(self.request(s, root, pid, "refresh", pack(wanted))?)
    }
    pub(crate) fn scan(&self, s: &Session, root: H, pid: u32) -> Reply<Vec<Item>> {
        if pid == s.child.pid {
            return uia::scan(root, pid);
        }
        items(self.request(s, root, pid, "scan", V::Null)?)
    }
    pub(crate) fn act(
        &self,
        s: &Session,
        root: H,
        pid: u32,
        item: &Item,
        text: Option<&str>,
        attempted: &mut bool,
    ) -> Reply<()> {
        if pid == s.child.pid {
            return uia::act_isolated(root, pid, item, text, attempted);
        }
        let reply = self.request(s, root, pid, "act", json!([encode(item), text]));
        match reply {
            Err(e) => {
                *attempted = e == BROKEN;
                Err(e)
            }
            Ok(v) => {
                *attempted = true; // lost or malformed acknowledgement is uncertain
                let (sent, error): (bool, Option<String>) =
                    serde_json::from_value(v).map_err(|_| BROKEN)?;
                need(sent || error.is_some(), BROKEN)?;
                *attempted = sent;
                match error {
                    Some(e) => Err(e),
                    None => Ok(()),
                }
            }
        }
    }
}

// Dispatch only on handles handed off by the verified local controller.
// A stand-alone invocation cannot supply a desktop name, window, or process.
struct Bound {
    parent: H,
    primary: H,
    target: H,
    desk: H,
    project: String,
    pid: u32,
}
impl Bound {
    fn bind(v: V) -> Reply<Self> {
        keys(
            &v,
            &["parent", "primary", "target", "desk", "project", "pid"],
        )?;
        let handle = |key: &str| {
            v[key]
                .as_i64()
                .filter(|&h| h > 0)
                .map(|h| h as H)
                .ok_or(INVALID)
        };
        let b = Self {
            parent: handle("parent")?,
            primary: handle("primary")?,
            target: handle("target")?,
            desk: handle("desk")?,
            project: str_arg(&v, "project")?.to_owned(),
            pid: serde_json::from_value(v["pid"].clone()).map_err(|_| INVALID)?,
        };
        let parent = unsafe { GetProcessId(b.parent) };
        need(
            parent != 0 && alive(b.parent) && parent != std::process::id(),
            INVALID,
        )?;
        for n in [-10, -11] {
            let mut server = 0;
            need(
                unsafe { GetNamedPipeServerProcessId(GetStdHandle(n), &mut server) } != 0
                    && server == parent,
                "无法核对控件管道来源",
            )?;
        }
        let executable = env::current_exe().map_err(|_| INVALID)?;
        let raw = executable.to_str().ok_or(INVALID)?;
        policy::verify_existing(b.parent, raw.strip_prefix(r"\\?\").unwrap_or(raw))?;
        need(
            b.pid != 0 && b.pid != unsafe { GetProcessId(b.primary) } && b.pid != parent,
            INVALID,
        )?;
        need(
            is_input(b.desk, 0) && unsafe { SetThreadDesktop(b.desk) } != 0,
            "无法绑定项目桌面",
        )?;
        b.verify()?;
        // No child may keep the job alive. EOF normally closes the helper.
        // A lost parent or a target that has exited ends even a blocked read.
        let handles = [b.parent, b.primary, b.target];
        thread::Builder::new()
            .name("project-lifetime".into())
            .spawn(move || {
                let stopped = unsafe { WaitForMultipleObjects(3, handles.as_ptr(), 0, u32::MAX) };
                std::process::exit(if stopped <= 2 { 0 } else { 1 });
            })
            .map_err(|_| INVALID)?;
        Ok(b)
    }
    fn verify(&self) -> Reply<()> {
        need(
            alive(self.parent)
                && alive(self.primary)
                && alive(self.target)
                && unsafe { GetProcessId(self.target) } == self.pid
                && is_input(self.desk, 0)
                && policy::project_helper(&self.project, self.primary)
                && policy::project_helper(&self.project, self.target),
            INVALID,
        )?;
        Ok(())
    }
    fn handle(&self, tag: &str, v: V) -> Reply<V> {
        self.verify()?;
        let (root, data): (H, V) = serde_json::from_value(v).map_err(|_| INVALID)?;
        let pid = self.pid;
        need(owned(root, pid), INVALID)?;
        // All entry points independently check the private non-input desktop,
        // top-level window, process identity, protected fields and UIA cache.
        match tag {
            "page" => {
                let (ids, offset): (Vec<String>, usize) =
                    serde_json::from_value(data).map_err(|_| INVALID)?;
                let (rows, next) = uia::page(root, pid, &ids, offset)?;
                Ok(json!([pack(&rows), next]))
            }
            "known" if data.is_null() => {
                Ok(uia::known(root, pid).map_or(V::Null, |rows| pack(&rows)))
            }
            "scan" if data.is_null() => Ok(pack(&uia::scan(root, pid)?)),
            "refresh" => Ok(pack(&uia::refresh(root, pid, &items(data)?)?)),
            "act" => {
                let (row, text): (V, Option<String>) =
                    serde_json::from_value(data).map_err(|_| INVALID)?;
                let item = decode(row)?;
                let mut sent = false;
                let result = uia::act_isolated(root, pid, &item, text.as_deref(), &mut sent);
                Ok(json!([sent, result.err()]))
            }
            _ => Err(INVALID.into()),
        }
    }
}

pub(crate) fn serve() -> Reply<()> {
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    let (op, data) = read_frame(&mut input, REQUEST_LIMIT)?.ok_or(INVALID)?;
    need(op == "bind", INVALID)?;
    let target = match Bound::bind(data) {
        Ok(b) => b,
        Err(e) => return respond(&mut out, Err(e)),
    };
    send(&mut out, "text", &json!(target.pid))?;
    while let Some((name, v)) = read_frame(&mut input, RESPONSE_LIMIT)? {
        respond(&mut out, target.handle(&name, v).map(Output::Text))?;
    }
    uia::close();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wire_roundtrip() {
        let row = Item {
            id: "id".into(),
            name: "名字".into(),
            kind: "edit".into(),
            state: "草稿".into(),
            xy: Some([3, 5]),
            handle: 0x12345,
            action: "写入".into(),
            label: false,
        };
        assert_eq!(decode(encode(&row)).unwrap(), row);
        assert!(decode(json!({"handle":1})).is_err());
        assert!(items(json!([[], [], []])).is_err());
    }
    #[test]
    fn rejects_untrusted_bindings() {
        for value in [
            V::Null,
            json!({"pid":1}),
            json!({"desk":"WinSta0\\Default","project":"x"}),
            json!({"pid":1,"parent":-1,"primary":1,"target":1,"project":"p","desk":1}),
        ] {
            assert!(Bound::bind(value).is_err());
        }
    }
}
