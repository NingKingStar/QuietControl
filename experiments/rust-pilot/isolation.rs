// Native x64 job and private desktop shared by both Rust test executables.
use std::{env, fs::OpenOptions, io::{self, BufRead, Read, Write},
          os::windows::{ffi::OsStrExt, fs::OpenOptionsExt}, ptr::{null, null_mut},
          thread, time::{Duration, Instant}};

type H = isize;
type Result<T> = std::result::Result<T, &'static str>;
#[repr(C)]
struct Start {
    size: u32, reserved: H, desktop: *const u16, title: H,
    fields: [u32;8], show: u16, length: u16, extra: H, streams: [H;3],
}
#[repr(C)]
#[derive(Default)]
struct Child { process: H, thread: H, pid: u32, tid: u32 }
type Callback = unsafe extern "system" fn(H,isize)->i32;
#[link(name="kernel32")]
extern "system" {
    fn GetStdHandle(id: i32) -> H;
    fn GetFileType(file: H) -> u32;
    fn GetCurrentThreadId() -> u32;
    fn SetErrorMode(mode: u32) -> u32;
    fn CreateJobObjectW(sa: H, name: *const u16) -> H;
    fn SetInformationJobObject(job: H, kind: i32, data: *const u8, size: u32) -> i32;
    fn QueryInformationJobObject(job:H,kind:i32,data:*mut u32,size:u32,used:*mut u32)->i32;
    fn CreateProcessW(file:*const u16, cmd:*mut u16, sa:H, ta:H, inherit:i32, flags:u32,
        env:H, dir:*const u16, start:*const Start, info:*mut Child) -> i32;
    fn TerminateProcess(p:H, code:u32) -> i32;
    fn OpenProcess(flags:u32,inherit:i32,pid:u32)->H;
    fn IsProcessInJob(process:H,job:H,member:*mut i32)->i32;
    fn AssignProcessToJobObject(job:H, process:H) -> i32;
    fn ResumeThread(thread:H) -> u32;
    fn WaitForSingleObject(p:H, ms:u32) -> u32;
    fn CloseHandle(h:H) -> i32;
}
#[link(name="user32")]
extern "system" {
    fn CreateDesktopW(name:*const u16, device:*const u16, mode:*mut u8, flags:u32, access:u32, sa:H) -> H;
    fn GetThreadDesktop(tid:u32) -> H;
    fn SetThreadDesktop(h:H) -> i32;
    fn CloseDesktop(h:H) -> i32;
    fn GetUserObjectInformationW(h:H, index:i32, ptr:*mut u8, n:u32, used:*mut u32) -> i32;
    fn SetProcessDpiAwarenessContext(handle:H) -> i32;
    fn GetClipboardSequenceNumber() -> u32;
    fn GetClipboardOwner() -> H;
    fn EnumDesktopWindows(h:H, callback:Callback, state:isize) -> i32;
    fn EnumChildWindows(h:H, callback:Callback, state:isize) -> i32;
    fn GetAncestor(h:H, flag:u32) -> H;
    fn GetWindow(h:H, kind:u32) -> H;
    fn GetClassNameW(h:H, name:*mut u16, n:i32) -> i32;
    fn GetWindowThreadProcessId(h:H, pid:*mut u32) -> u32;
    fn GetWindowLongW(h:H, index:i32) -> i32;
    fn IsWindowVisible(h:H) -> i32;
    fn IsWindowEnabled(h:H) -> i32;
    fn IsIconic(h:H) -> i32;
    fn SendMessageTimeoutW(h:H, msg:u32, wp:usize, lp:isize, flags:u32, timeout:u32, out:*mut usize) -> isize;
}
#[link(name="ole32")]
extern "system" { fn CoCreateGuid(id:*mut u128) -> i32; }

fn need(test: bool, why: &'static str) -> Result<()> {
    if test { Ok(()) } else { Err(why) }
}
fn wide(s:&str)->Vec<u16>{s.encode_utf16().chain([0]).collect()}
fn current()->H {unsafe{GetThreadDesktop(GetCurrentThreadId())}}
fn is_input(h:H, expected:u32)->bool {
    let (mut v,mut used)=(9u32,0u32);
    unsafe {h!=0 && GetUserObjectInformationW(h,6,(&mut v as *mut u32).cast(),4,&mut used)!=0 &&
            used==4 && v==expected}
}
fn named(h:H, name:&[u16])->bool {
    let (mut buf,mut used)=([0u16;80],0u32);
    unsafe {GetUserObjectInformationW(h,2,buf.as_mut_ptr().cast(),160,&mut used)!=0 &&
            used as usize==name.len()*2 && buf.starts_with(name)}
}
fn owned(h:H, expected:u32)->bool {
    let mut pid=0;
    unsafe { h!=0 && GetWindowThreadProcessId(h,&mut pid)!=0 && pid==expected && IsWindowVisible(h)!=0 }
}
fn class(h:H)->Result<String> {
    let mut b=[0u16;128];
    let n=unsafe{GetClassNameW(h,b.as_mut_ptr(),128)};
    need(n>0 && n<127,"class")?;
    String::from_utf16(&b[..n as usize]).map_err(|_|"class-name")
}
struct List { pid:u32, items:Vec<H> }
// Apply exactly the same passive indicator test as Engine.InputIndicator.
fn indicator(h:H)->bool {
    unsafe {
        if GetWindowLongW(h,-20)&0x08000008!=0x08000008 || GetWindow(h,4)!=0 {return false;}
    }
    matches!(class(h).as_deref(),Ok("UAC Input Indicator"|"UAC_InputIndicatorOverlayWnd"|"Shell_InputSwitchTopLevelWindow"))
}
unsafe extern "system" fn collect(h:H,param:isize)->i32 {
    let list=&mut *(param as *mut List);
    if owned(h,list.pid) { list.items.push(h); }
    1
}
// Do not make an HWND an authority. Its owning process must be in our
// non-breakaway job, alive and covered by the launching project's grant.
struct ProcHandle(H);
impl Drop for ProcHandle { fn drop(&mut self){unsafe{CloseHandle(self.0);}} }
fn job_process(job:H,pid:u32)->Result<Option<ProcHandle>>{
    unsafe {
        let h=OpenProcess(0x101000,0,pid);
        need(h!=0,"process query")?;
        let handle=ProcHandle(h);
        let mut member=0;
        need(IsProcessInJob(h,job,&mut member)!=0 && WaitForSingleObject(h,0)==258,"process changed")?;
        Ok((member!=0).then_some(handle))
    }
}
unsafe extern "system" fn visible_root(h:H,param:H)->i32{
    if IsWindowVisible(h)!=0 && GetAncestor(h,2)==h {
        (*(param as *mut Vec<H>)).push(h);
    }
    1
}
const CLIPBOARD_LIMITS:u32=0x02|0x04; // JOB_OBJECT_UILIMIT_READCLIPBOARD | WRITECLIPBOARD
fn clipboard_isolated(job:H)->bool {
    let (mut flags,mut used)=(0,0);
    job!=0 && unsafe{QueryInformationJobObject(job,4,&mut flags,4,&mut used)}!=0 &&
        used==4 && flags&CLIPBOARD_LIMITS==CLIPBOARD_LIMITS
}
struct ClipboardWatch {
    sequence:std::sync::atomic::AtomicU32,
    input:std::sync::atomic::AtomicBool,
}
impl ClipboardWatch {
    fn new(sequence:u32)->Self{
        Self{sequence:sequence.into(),input:true.into()}
    }
    // The job cannot read/write the clipboard. This observer only checks
    // metadata. A change during input always fails, even with an external owner.
    fn observe(&self,target:u32,now:u32,owner:impl FnOnce()->Option<u32>)->bool{
        use std::sync::atomic::Ordering::Relaxed;
        if now==self.sequence.load(Relaxed){return true;}
        if self.input.load(Relaxed) || target==0 || now==0{return false;}
        let Some(pid)=owner() else{return false;};
        if pid==target || pid==0{return false;}
        self.sequence.store(now,Relaxed);
        true
    }
    fn check(&self,target:u32,job:H)->bool{
        unsafe{
            let now=GetClipboardSequenceNumber();
            self.observe(target,now,||{
                // Inspect only ownership metadata on a change. Keep the
                // external process handle across both identity observations.
                if !clipboard_isolated(job){return None;}
                let h=GetClipboardOwner();
                let mut pid=0;
                let tid=GetWindowThreadProcessId(h,&mut pid);
                if h==0 || tid==0 || pid==0 || pid==target || pid==std::process::id(){return None;}
                let handle=OpenProcess(0x101000,0,pid);
                if handle==0{return None;}
                let process=ProcHandle(handle);
                let (mut member,mut again)=(1,0);
                (IsProcessInJob(process.0,job,&mut member)!=0 && member==0 &&
                    GetClipboardOwner()==h && GetWindowThreadProcessId(h,&mut again)==tid && again==pid &&
                    WaitForSingleObject(process.0,0)==258 && GetClipboardSequenceNumber()==now).then_some(pid)
            })
        }
    }
}
struct PendingChild(Child);
impl Drop for PendingChild {
    fn drop(&mut self){
        unsafe {
            if self.0.process!=0 {
                TerminateProcess(self.0.process,1);
                WaitForSingleObject(self.0.process,1500);
                CloseHandle(self.0.process);
            }
            if self.0.thread!=0 {CloseHandle(self.0.thread);}
        }
    }
}
struct Session {
    original:H, desk:H, name:Vec<u16>, job:H, child:Child, clipboard:ClipboardWatch,
    interrupted:std::sync::atomic::AtomicU8,
    helpers:Option<(String,fn(&str,H)->bool)>,
}
impl Drop for Session {
    fn drop(&mut self){
        unsafe {
            if self.job!=0 { CloseHandle(self.job); }
            if self.child.thread!=0 { CloseHandle(self.child.thread); }
            if self.child.process!=0 {
                WaitForSingleObject(self.child.process,1500);
                CloseHandle(self.child.process);
            }
            // The persistent server defers closing bound handles until its worker exits.
            if self.desk!=0 { release_desktop(self.desk); }
        }
    }
}
impl Session {
    fn launch_image(leaf:&str, validate:impl FnOnce(&[u8])->bool)->Result<Self>{
        let run=env::current_exe().map_err(|_|"path")?;
        let dir=run.parent().ok_or("directory")?;
        let file=dir.join(leaf);
        let mut locked=OpenOptions::new().read(true).share_mode(1).open(&file).map_err(|_|"demo file")?;
        need(locked.metadata().map_err(|_|"metadata")?.len()<=8*1024*1024,"fixture size")?;
        let mut bytes=Vec::new();
        locked.read_to_end(&mut bytes).map_err(|_|"read image")?;
        need(validate(&bytes),"unexpected fixture")?;
        Self::spawn_locked(&file,&locked,true,None,|_|Ok(()))
    }
    // The caller retains a non-writable, non-deletable image handle across
    // process creation. A failed verification drops a still-suspended job.
    fn spawn_locked(file:&std::path::Path,_lock:&std::fs::File,fixture:bool,
                    helpers:Option<(String,fn(&str,H)->bool)>,verify:impl FnOnce(&Child)->Result<()>)->Result<Self>{
        let mut guid=0u128;
        need(unsafe{CoCreateGuid(&mut guid)}==0 && guid!=0,"desktop guid")?;
        let id=format!("QuietControl-{guid:032x}");
        let name=wide(&id);
        let original=current();
        need(is_input(original,1),"not input origin")?;
        unsafe {
            let desk=CreateDesktopW(name.as_ptr(),null(),null_mut(),0,0xc7,0);
            let mut s=Session{original,desk,name,job:0,child:Child::default(),clipboard:ClipboardWatch::new(0),
                helpers,
                interrupted:std::sync::atomic::AtomicU8::new(0)};
            need(desk!=0 && is_input(desk,0) && named(desk,&s.name) && SetThreadDesktop(desk)!=0,"bind")?;
            s.clipboard=ClipboardWatch::new(GetClipboardSequenceNumber());
            s.verify_desktop()?;
            s.job=CreateJobObjectW(0,null());
            need(s.job!=0,"job")?;
            // Fixtures remain single-process. A project can run helpers in the same job.
            let mut limits=[0u64;18];
            limits[2]=0x2008;
            limits[5]=if s.helpers.is_some(){32}else{1};
            need(SetInformationJobObject(s.job,9,limits.as_ptr().cast(),144)!=0,"process limits")?;
            let restrictions=(1u32|CLIPBOARD_LIMITS|8|16|64|128).to_le_bytes();
            need(SetInformationJobObject(s.job,4,restrictions.as_ptr(),4)!=0 && clipboard_isolated(s.job),"UI limits")?;
            s.child=s.start_locked(file,_lock,fixture,verify)?;
            Ok(s)
        }
    }

    // Every executable goes through the same suspended creation and job
    // assignment. A failed addition must not kill the pre-existing workspace.
    fn start_locked(&self,file:&std::path::Path,_lock:&std::fs::File,fixture:bool,
                    verify:impl FnOnce(&Child)->Result<()>)->Result<Child>{
        let dir=file.parent().ok_or("directory")?;
        let mut target:Vec<u16>="WinSta0\\".encode_utf16().collect();
        target.extend_from_slice(&self.name);
        self.verify_desktop()?;
        need(clipboard_isolated(self.job),"UI limits changed")?;
        let cwd:Vec<u16>=dir.as_os_str().encode_wide().chain([0]).collect();
        let path:Vec<u16>=file.as_os_str().encode_wide().chain([0]).collect();
        let suffix=if fixture {" --child-surface"}else{""};
        let mut cmd=wide(&format!("\"{}\"{suffix}",file.to_str().ok_or("unicode")?));
        let mut child=PendingChild(Child::default());
        unsafe {
            let mut start:Start=std::mem::zeroed();
            start.size=std::mem::size_of::<Start>() as u32;
            start.desktop=target.as_ptr();
            need(start.size==104 && CreateProcessW(path.as_ptr(),cmd.as_mut_ptr(),0,0,0,4,0,
                cwd.as_ptr(),&start,&mut child.0)!=0,"create suspended")?;
            need(AssignProcessToJobObject(self.job,child.0.process)!=0,"assign job")?;
            let mut member=0;
            need(IsProcessInJob(child.0.process,self.job,&mut member)!=0 && member!=0,"not in job")?;
            verify(&child.0)?;
            self.verify_desktop()?;
            need(ResumeThread(child.0.thread)==1,"resume")?;
            CloseHandle(child.0.thread);
            child.0.thread=0;
        }
        Ok(std::mem::take(&mut child.0))
    }
    fn verify_desktop(&self)->Result<()> {
        // Latch the first interruption, even if Windows switches back before
        // the worker's post-request check. A later read cannot resume input.
        use std::sync::atomic::Ordering::Relaxed;
        let reason=if !(is_input(self.original,1) && is_input(self.desk,0) && named(current(),&self.name)){1}
            else if !self.clipboard.check(self.child.pid,self.job){2} else {0};
        if reason!=0 {let _=self.interrupted.compare_exchange(0,reason,Relaxed,Relaxed);}
        match self.interrupted.load(Relaxed){
            0=>Ok(()),1=>Err("desktop changed"),_=>Err("clipboard changed")
        }
    }
    fn check(&self)->Result<()> {
        self.verify_desktop()?;
        need(unsafe{WaitForSingleObject(self.child.process,0)}==258,"child exited")
    }
    fn owner(&self,h:H)->Result<u32>{
        let mut pid=0;
        let tid=unsafe{GetWindowThreadProcessId(h,&mut pid)};
        need(tid!=0 && pid!=0 && owned(h,pid),"window owner")?;
        if pid!=self.child.pid {
            let (project,verify)=self.helpers.as_ref().ok_or("single process")?;
            let process=job_process(self.job,pid)?.ok_or("unrelated process")?;
            need(verify(project,process.0) && unsafe{WaitForSingleObject(process.0,0)==258 &&
                GetWindowThreadProcessId(h,&mut pid)==tid} && owned(h,pid),"helper identity")?;
        }
        Ok(pid)
    }
    fn windows(&self,parent:H)->Result<Vec<H>> {
        self.check()?;
        if self.helpers.is_some() && parent==0{
            let mut roots=Vec::new();
            need(unsafe{EnumDesktopWindows(self.desk,visible_root,(&mut roots as *mut Vec<H>) as H)}!=0,
                "desktop enumeration")?;
            roots.retain(|&h|!indicator(h) && self.owner(h).is_ok());
            return Ok(roots);
        }
        let pid=if parent==0{self.child.pid}else{self.owner(parent)?};
        let mut list=List{pid,items:Vec::new()};
        let state=(&mut list as *mut List) as isize;
        unsafe {
            if parent==0 {
                need(EnumDesktopWindows(self.desk,collect,state)!=0,"desktop enumeration")?;
                list.items.retain(|&h|!indicator(h));
            } else {
                EnumChildWindows(parent,collect,state);
            }
        }
        Ok(list.items)
    }
    fn check_control(&self,root:H,w:H)->Result<()>{
        self.check()?;
        let pid=self.owner(root)?;
        unsafe {
            let mut owner=0;
            let tid=GetWindowThreadProcessId(root,&mut owner);
            need(tid!=0 && owner==pid && owned(w,pid),"控件不属于已核实的窗口进程，已拦截")?;
            need(IsWindowEnabled(root)!=0 &&
                IsWindowEnabled(w)!=0 && IsIconic(root)==0 && GetAncestor(w,2)==root &&
                GetWindowThreadProcessId(w,&mut owner)==tid && owner==pid,"控件线程、窗口层级或启用状态有变化，请重新列窗")
        }
    }
}
