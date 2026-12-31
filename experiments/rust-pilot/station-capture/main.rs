// Fixed native fixture and local-only WebView2, each in its own process.
// Reuse the standalone probe's Win32 wrappers and capture methods.
#[allow(dead_code)]
mod probe {
    include!("../station-probe.rs");
    include!("run.rs");
    include!("session.rs");
    include!("chrome.rs");
    mod offline {
        use super::*;
        include!("offline.rs");
    }
}
mod web;
fn main() {
    unsafe { probe::run() }
}
mod graphics;
