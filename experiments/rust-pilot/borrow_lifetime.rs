//! Only loaded inside the isolated borrowed-window test binary.
use super::*;
use std::io::Write;

#[repr(C)]
#[derive(Default)]
struct ProcessMemory {
    size: u32,
    faults: u32,
    // Peak and current working set, paged pool, nonpaged pool and pagefile.
    counters: [usize; 8],
    private_usage: usize,
}

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentProcess() -> H;
    fn GetProcessHandleCount(process: H, handles: *mut u32) -> i32;
    fn K32GetProcessMemoryInfo(process: H, counters: *mut ProcessMemory, size: u32) -> i32;
}

fn resources() -> (u32, usize) {
    let mut handles = 0;
    let mut memory = ProcessMemory::default();
    let size = std::mem::size_of::<ProcessMemory>() as u32;
    assert_eq!(size, 80);
    memory.size = size;
    unsafe {
        let process = GetCurrentProcess();
        assert_ne!(GetProcessHandleCount(process, &mut handles), 0);
        assert_ne!(K32GetProcessMemoryInfo(process, &mut memory, size), 0);
    }
    assert!(handles > 0 && memory.private_usage > 0);
    (handles, memory.private_usage)
}

fn check_entry(p: &V, expected: &str) {
    let mut matches = p["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["id"] == "entry");
    let field = matches.next().unwrap();
    assert!(matches.next().is_none() && field["state"] == expected);
}

pub(super) fn repeat(client: &mut Service, bind: &V, pid: u32) {
    let Some(rounds) = env::var_os("QC_REVIEW_CYCLES") else {
        return;
    };
    let rounds: u32 = rounds.to_str().unwrap().parse().unwrap();
    assert!((12..=480).contains(&rounds));
    let mut log = std::fs::File::create_new("detach.jsonl").unwrap();
    let mut last: Option<V> = None;
    let mut expected = String::new();
    let started = Instant::now();
    for n in 1..=rounds {
        let state = call(client, "desktop_start", bind.clone());
        assert!(
            state["pid"] == pid && state["path"] == bind["path"] && state["mode"] == "existing"
        );
        assert!(state["ready"] == true && state["paused"] == false && state["isolated"] == false);
        let rows = call(client, "list_windows", json!({}));
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert!(rows[0]["pid"] == pid && rows[0]["enabled"] == true);
        assert_eq!(rows[0]["title"], format!("ProjectForm {pid}"));
        let window = rows[0]["window"].as_str().unwrap();
        let mut p = page(client, window);
        assert!(p["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["id"] == "image" && i["name"] == bind["path"]));
        check_entry(&p, &expected);
        if let Some(mut old) = last {
            // Refuse old window, old view with the new window, and finally
            // an old item token on an otherwise valid new window and view.
            assert_ne!(old["window"], window);
            assert_ne!(old["view"], p["view"]);
            assert!(client.tool("desktop_plan", &old).is_err());
            old["window"] = json!(window);
            assert!(client.tool("desktop_plan", &old).is_err());
            p = page(client, window);
            old["view"] = p["view"].clone();
            assert!(client.tool("desktop_plan", &old).is_err());
            p = page(client, window);
            check_entry(&p, &expected);
        }
        let mut write = step(&p, "entry");
        expected = format!("独立关联 {n:04}");
        write["text"] = json!(expected);
        let change = json!({"window":window,"view":p["view"],"steps":[write]});
        let r = call(client, "desktop_plan", change);
        assert!(r["ok"] == true && r["completed"] == 1 && r["attempted"] == 1);
        let p = page(client, window);
        check_entry(&p, &expected);
        let mut stale = step(&p, "entry");
        stale["text"] = json!("REJECT");
        last = Some(json!({"window":window,"view":p["view"],"steps":[stale]}));
        // Simulate foreground only for this private desktop and this thread.
        existing::signal(pid, pid);
        assert!(client.tool("list_windows", &json!({})).is_err());
        existing::signal(pid, std::process::id());
        assert_eq!(call(client, "desktop_status", json!({}))["paused"], true);
        assert_eq!(call(client, "desktop_stop", json!({}))["detached"], true);
        assert_eq!(call(client, "desktop_status", json!({}))["mode"], "idle");
        let (handles, commit) = resources();
        let row = json!({"round":n,"pid":pid,"handles":handles,"commitBytes":commit,
            "elapsedMs":started.elapsed().as_millis(),"staleRefusals":if n>1 {3} else {0}});
        writeln!(log, "{row}").unwrap();
    }
    log.sync_all().unwrap();
    println!("PASS {rounds} detach cycles on one owner, verified writes, stale tokens and simulated foreground");
}
