// A bounded, ordinary-user lease. The owner never switches its own
// window station. Each command gets a disposable, isolated worker process.
unsafe fn session(station: &str) {
    use std::{
        os::windows::process::CommandExt,
        process::{Command, Stdio},
    };
    let private = station != "desktop";
    let name = format!("QCProbe-{station}");
    let lease = if private {
        let h = handle(OpenWindowStationW(
            wide(&name).as_ptr(),
            0,
            WINSTA_READATTRIBUTES,
        ));
        verify_station(h);
        verify_name(h, &name);
        h
    } else {
        assert!(visible(GetProcessWindowStation()));
        0
    };
    let start = Instant::now();
    let (send, recv) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        loop {
            let mut line = String::new();
            if !matches!((&mut input).take(32).read_line(&mut line), Ok(1..=31))
                || !line.ends_with('\n')
                || send.send(line).is_err()
            {
                break;
            }
        }
    });
    println!("ready private={private}");
    let mut count = 0;
    let mut web_route = None;
    let mut reverse = false;
    let reason = loop {
        let remaining = Duration::from_secs(150).saturating_sub(start.elapsed());
        if remaining.is_zero() {
            break "expired";
        }
        let line = match recv.recv_timeout(remaining.min(Duration::from_secs(30))) {
            Ok(line) => line,
            Err(mpsc::RecvTimeoutError::Timeout) => break "idle",
            Err(mpsc::RecvTimeoutError::Disconnected) => break "eof",
        };
        let op = line.trim_end();
        if op == "stop" {
            break "stop";
        }
        if count >= 8 {
            break "limit";
        }
        if private {
            verify_station(lease);
            verify_name(lease, &name);
        }
        let mut cmd = Command::new(env::current_exe().unwrap());
        match op {
            "native" => {
                cmd.args(["--native", station]);
            }
            "web" => match web_route {
                None => {
                    cmd.args(["--auto-web", station]);
                }
                Some(mask) => {
                    cmd.args(["--probe-web", station, mask]);
                }
            },
            "chrome" => {
                cmd.args([
                    if reverse {
                        "--chrome-reversed"
                    } else {
                        "--chrome-test"
                    },
                    station,
                ]);
                reverse = !reverse;
            }
            _ => break "invalid",
        }
        let child = cmd
            .creation_flags(0x08000000)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        count += 1;
        println!("worker={} task={count} op={op}", child.id());
        let output = child.wait_with_output().unwrap();
        let log = String::from_utf8(output.stdout).unwrap();
        print!("{log}");
        eprint!("{}", String::from_utf8_lossy(&output.stderr));
        if !output.status.success() {
            if op == "web"
                && !private
                && output.status.code() == Some(2)
                && log.lines().any(|l| l == "route=private-station-required")
            {
                println!("blocked {count}");
                continue;
            }
            break "failed";
        }
        if op == "web" && web_route.is_none() {
            web_route = if log.lines().any(|l| l == "route=full-limits") {
                Some("223")
            } else if private && log.lines().any(|l| l == "route=private-station") {
                Some("0")
            } else {
                break "failed";
            };
        }
        println!("complete {count}");
    };
    if private {
        check(CloseWindowStation(lease));
    }
    println!("released reason={reason} tasks={count}");
    if matches!(reason, "failed" | "invalid" | "limit") {
        std::process::exit(3);
    }
}
