//! Fixed workload only. This process never connects to an existing window.
//! The native input path here has no dependency on the C# control service.
#![windows_subsystem="windows"]
include!("isolation.rs");
const IMAGE: &[u8] = include_bytes!("../../skills/quiet-desktop/scripts/QuietDesktop.exe");
#[derive(Clone, Copy, Default, PartialEq)]
struct Page { root:H, edit:H, button:H, label:H }


fn release_desktop(h:H) { unsafe { CloseDesktop(h); } }
impl Session {
    fn send(&self,root:H,w:H,msg:u32,wp:usize,lp:isize)->Result<usize>{
        self.check_control(root,w)?;
        unsafe {
            if msg!=13 { need(self.windows(0)?==[root],"unexpected popup")?; }
            let mut answer=0;
            need(SendMessageTimeoutW(w,msg,wp,lp,0x23,1200,&mut answer)!=0,"message timeout")?;
            Ok(answer)
        }
    }
    fn read(&self,root:H,h:H)->Result<String>{
        let mut data=[0u16;160];
        let n=self.send(root,h,13,data.len(),data.as_mut_ptr() as isize)?;
        need(n<data.len()-1,"text too long")?;
        String::from_utf16(&data[..n]).map_err(|_|"text")
    }
    fn inspect(&self,n:u32)->Result<Page>{
        let roots=self.windows(0)?;
        need(roots.len()==1,"expected one root")?;
        let root=roots[0];
        need(self.read(root,root)?=="QuietControl · 子会话实测","title")?;
        let mut p=Page{root,..Page::default()};
        for h in self.windows(root)? {
            self.check_control(root,h)?;
            let kind=class(h)?;
            if kind.starts_with("WindowsForms10.EDIT.") {
                need(p.edit==0 && unsafe{GetWindowLongW(h,-16)}&0x20==0,"ambiguous or password edit")?;
                p.edit=h;
            } else if kind.starts_with("WindowsForms10.BUTTON.") && self.read(root,h)?=="计数加一" {
                need(p.button==0,"ambiguous button")?;
                p.button=h;
            } else if kind.starts_with("WindowsForms10.STATIC.") {
                let s=self.read(root,h)?;
                if s.starts_with("已点击 ") {
                    let expected=if n==0 {"已点击 0 次，请点击一次".into()} else {format!("已点击 {n} 次")};
                    need(p.label==0 && s==expected,"counter value")?;
                    p.label=h;
                }
            }
        }
        need(p.edit!=0 && p.button!=0 && p.label!=0,"controls")?;
        need(self.read(root,p.edit)?==value(n),"input value")?;
        Ok(p)
    }
    fn step(&self,old:Page,n:u32)->Result<()> {
        let p=self.inspect(n)?;
        need(p==old,"view changed")?;
        let next=wide(&value(n+1));
        need(self.send(p.root,p.edit,12,0,next.as_ptr() as isize)?!=0,"set text")?;
        need(self.read(p.root,p.edit)?==value(n+1) && self.read(p.root,p.button)?=="计数加一","verify write")?;
        self.send(p.root,p.button,0xf5,0,0)?;
        need(self.inspect(n+1)?==p,"verify click")
    }
}
fn value(n:u32)->String {if n==0 {String::new()} else {format!("QC-{n}")}}
fn report(pid:u32,n:u32)->Result<()> {
    let active=pid!=0;
    let mode=if active {"demo"} else {"idle"};
    let mut out=io::stdout().lock();
    writeln!(out,r#"{{"ok":true,"mode":"{mode}","pid":{pid},"ready":{active},"isolated":{active},"paused":false,"count":{n},"text":"{}"}}"#,value(n)).map_err(|_|"stdout")?;
    out.flush().map_err(|_|"flush")
}
fn run()->Result<()> {
    let key=env::var("QUIETCONTROL_WATCH_TEST").map_err(|_|"test only")?;
    need(key.len()==32 && key.bytes().all(|b|b.is_ascii_hexdigit()) && key.bytes().any(|b|b!=b'0') &&
        env::args_os().len()==1 && unsafe{GetFileType(GetStdHandle(-10))==3 &&
        GetFileType(GetStdHandle(-11))==3},"test pipes only")?;
    unsafe {SetErrorMode(0x8003);SetProcessDpiAwarenessContext(-4);}
    report(0,0)?;
    let mut input=io::stdin().lock().lines();
    need(input.next().and_then(|r|r.ok()).as_deref()==Some("start"),"start required")?;
    let mut s=Session::launch_image("QuietDesktop.exe", |bytes|bytes==IMAGE)?;
    let until=Instant::now()+Duration::from_secs(5);
    loop {
        s.check()?;
        // No window may exist during process initialization. Never proceed
        // without the successful single-root inspection below.
        if let Ok(roots)=s.windows(0) {if !roots.is_empty() {break;}}
        need(Instant::now()<until,"startup timeout")?;
        thread::sleep(Duration::from_millis(10));
    }
    s.inspect(0)?;
    let (mut page,mut n)=(None,0);
    report(s.child.pid,n)?;
    for line in input {
        match line.map_err(|_|"stdin")?.as_str() {
            "inspect"=>page=Some(s.inspect(n)?),
            "step" if n<1000=>{
                s.step(page.take().ok_or("inspect first")?,n)?;
                n+=1;
            }
            "stop"=>{
                let process=s.child.process;
                need(unsafe{CloseHandle(s.job)}!=0,"close job")?;
                s.job=0;
                need(unsafe{WaitForSingleObject(process,2000)}==0,"stop timeout")?;
                drop(s);
                return report(0,0);
            }
            _=>return Err("invalid command")
        }
        s.check()?;
        report(s.child.pid,n)?;
    }
    Ok(())
}
fn main(){
    if let Err(e)=run(){
        eprintln!("core-rust: {e}");
        std::process::exit(1);
    }
}
