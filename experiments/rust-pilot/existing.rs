//! Explicitly borrowed, background-only UIA target. An attachment owns
//! a query handle and a PID-filtered event hook, never the application.
use super::*;
use std::{cell::{Cell,RefCell},rc::Rc,sync::atomic::AtomicBool};

const LOST:&str="无法确认目标仍在后台，已暂停。请解除关联。";
const INVALID:&str="已有窗口的进程、窗口或权限已变化。";
const ONLY:&str="已有窗口只支持读取控件和按控件令牌执行计划。";
const LOCAL:&str="QuietControl.LocalAuthorization";

#[link(name="kernel32")]
extern "system" {
    fn OpenProcess(access:u32,inherit:i32,pid:u32)->H;
    fn GetCurrentProcess()->H;
    fn GetProcessTimes(p:H,birth:*mut u64,end:*mut u64,k:*mut u64,u:*mut u64)->i32;
    fn ProcessIdToSessionId(pid:u32,session:*mut u32)->i32;
}
#[link(name="advapi32")]
extern "system" {
    fn OpenProcessToken(p:H,access:u32,token:*mut H)->i32;
    fn GetTokenInformation(t:H,class:u32,data:*mut u8,len:u32,need:*mut u32)->i32;
    fn EqualSid(a:H,b:H)->i32;
}
use crate::mirror::Message as Msg;
type EventFn=unsafe extern "system" fn(H,u32,H,i32,i32,u32,u32);
#[link(name="user32")]
extern "system" {
    fn GetForegroundWindow()->H;
    fn GetPropW(hwnd:H,name:*const u16)->H;
    fn SetWinEventHook(min:u32,max:u32,module:H,callback:EventFn,pid:u32,tid:u32,flags:u32)->H;
    fn UnhookWinEvent(hook:H)->i32;
    fn GetMessageW(msg:*mut Msg,w:H,min:u32,max:u32)->i32;
    fn PeekMessageW(msg:*mut Msg,w:H,min:u32,max:u32,remove:u32)->i32;
    fn DispatchMessageW(msg:*const Msg)->H;
    fn PostThreadMessageW(tid:u32,id:u32,wp:usize,lp:H)->i32;
}
struct Raw(H);
impl Drop for Raw {fn drop(&mut self){if self.0!=0 {unsafe{CloseHandle(self.0);}}}}
fn user(p:H)->Reply<Vec<usize>>{
    let mut t=Raw(0);
    let mut n=0;
    unsafe {
        need(OpenProcessToken(p,8,&mut t.0)!=0,INVALID)?;
        GetTokenInformation(t.0,1,null_mut(),0,&mut n);
        need((16..=65536).contains(&n),INVALID)?;
        let mut bytes=vec![0usize;(n as usize).div_ceil(8)];
        need(GetTokenInformation(t.0,1,bytes.as_mut_ptr().cast(),n,&mut n)!=0 && bytes[0]!=0,INVALID)?;
        Ok(bytes)
    }
}
thread_local!{
    static HOOK:RefCell<Option<Arc<AtomicBool>>>=const{RefCell::new(None)};
    static SCOPE:RefCell<Option<(Rc<Lease>,H)>>=const{RefCell::new(None)};
    #[cfg(test)] static PRIVATE:Cell<Option<(H,u32,u32)>>=const{Cell::new(None)};
}
unsafe extern "system" fn activated(_:H,_:u32,_:H,_:i32,_:i32,_:u32,_:u32){
    HOOK.with(|f|{if let Some(lost)=f.borrow().as_ref(){lost.store(true,Ordering::Release);}});
}
struct Watch{tid:u32,lost:Arc<AtomicBool>,thread:Option<thread::JoinHandle<()>>}
impl Watch{
    fn open(pid:u32)->Reply<Self>{
        let lost=Arc::new(AtomicBool::new(false));
        let flag=lost.clone();
        let (tx,rx)=mpsc::sync_channel(1);
        let t=thread::Builder::new().spawn(move||unsafe{
            let mut msg=Msg::default();
            PeekMessageW(&mut msg,0,0,0,0);
            HOOK.with(|f|*f.borrow_mut()=Some(flag.clone()));
            let hook=SetWinEventHook(3,3,0,activated,pid,0,0);
            if hook==0{return;}
            if tx.send(GetCurrentThreadId()).is_ok(){
                while GetMessageW(&mut msg,0,0,0)>0{DispatchMessageW(&msg);}
            }
            flag.store(true,Ordering::Release);
            UnhookWinEvent(hook);
        }).map_err(|_|LOST)?;
        let tid=rx.recv_timeout(Duration::from_secs(2)).map_err(|_|LOST)?;
        Ok(Self{tid,lost,thread:Some(t)})
    }
}
impl Drop for Watch{
    fn drop(&mut self){
        if unsafe{PostThreadMessageW(self.tid,0x12,0,0)}!=0{
            if let Some(t)=self.thread.take(){let _=t.join();}
        }
    }
}
fn background(pid:u32,desk:H)->bool{
    #[cfg(test)]
    if let Some((test,target,fg))=PRIVATE.with(Cell::get){
        return test==desk && is_input(desk,0) && target==pid && fg!=0 && fg!=pid;
    }
    let mut other=0;
    current()==desk && is_input(desk,1) && unsafe{
        GetWindowThreadProcessId(GetForegroundWindow(),&mut other)!=0 && other!=0 && other!=pid
    }
}
#[cfg(test)]
pub fn signal(pid:u32,fg:u32){
    assert!(pid>0 && is_input(current(),0));
    PRIVATE.with(|cell|cell.set(Some((current(),pid,fg))));
}
fn protected(h:H)->bool{
    let name=wide(LOCAL);
    unsafe{GetPropW(h,name.as_ptr())!=0 || GetPropW(GetAncestor(h,3),name.as_ptr())!=0}
}
struct Lease{
    file:String,pid:u32,process:Raw,desk:H,birth:u64,
    watch:Option<Watch>,paused:Cell<bool>,entries:RefCell<Vec<H>>,clip:Cell<u32>,
}
impl Lease{
    fn open(file:&str,pid:u32,attach:bool)->Reply<Self>{
        need(pid!=0 && pid!=std::process::id(),INVALID)?;
        let process=Raw(unsafe{OpenProcess(0x101000,0,pid)});
        let (mut a,mut b,mut birth,mut end,mut k,mut u)=(0,0,0,0,0,0);
        unsafe{
            need(process.0!=0 && ProcessIdToSessionId(pid,&mut a)!=0 &&
                ProcessIdToSessionId(std::process::id(),&mut b)!=0 && a==b &&
                GetProcessTimes(process.0,&mut birth,&mut end,&mut k,&mut u)!=0 && birth>0 && end==0,INVALID)?;
            let mine=user(GetCurrentProcess())?;
            let theirs=user(process.0)?;
            need(EqualSid(mine[0] as H,theirs[0] as H)!=0,INVALID)?;
        }
        let desk=current();
        need(background(pid,desk),LOST)?;
        policy::verify_existing(process.0,file)?;
        let watch=if attach{Some(Watch::open(pid)?)}else{None};
        let lease=Self{file:file.into(),pid,process,desk,birth,watch,paused:Cell::new(false),
            entries:RefCell::new(vec![]),clip:Cell::new(0)};
        lease.check(0)?;
        Ok(lease)
    }
    fn windows(&self)->Reply<Vec<H>>{
        let mut list=List{pid:self.pid,items:vec![]};
        need(unsafe{EnumDesktopWindows(self.desk,collect,(&mut list as *mut List) as H)}!=0,INVALID)?;
        list.items.retain(|&h|!indicator(h) && !protected(h));
        list.items.sort_unstable();
        need(!list.items.is_empty(),INVALID)?;
        Ok(list.items)
    }
    fn check(&self,root:H)->Reply<Vec<H>>{
        let checked=(||{
            need(!self.paused.get() && current()==self.desk && background(self.pid,self.desk) &&
                unsafe{WaitForSingleObject(self.process.0,0)}==258,LOST)?;
            policy::verify_existing(self.process.0,&self.file)?;
            if let Some(w)=&self.watch{
                need(!w.lost.load(Ordering::Acquire) && policy::allows_existing(&self.file),LOST)?;
            }
            let clip=self.clip.get();
            need(clip==0 || unsafe{GetClipboardSequenceNumber()}==clip,LOST)?;
            let windows=self.windows()?;
            if root!=0{
                need(windows.contains(&root) && windows==*self.entries.borrow() && owned(root,self.pid) &&
                    !protected(root) && unsafe{IsWindowEnabled(root)!=0 && IsIconic(root)==0 && GetAncestor(root,2)==root},INVALID)?;
            }
            need(background(self.pid,self.desk) &&
                 self.watch.as_ref().is_none_or(|w|!w.lost.load(Ordering::Acquire)),LOST)?;
            Ok(windows)
        })();
        if checked.is_err(){self.paused.set(true);}
        checked
    }
    fn scoped<T>(self:&Rc<Self>,root:H,f:impl FnOnce()->Reply<T>)->Reply<T>{
        struct Reset;
        impl Drop for Reset{fn drop(&mut self){SCOPE.with(|s|s.borrow_mut().take());}}
        self.check(root)?;
        need(SCOPE.with(|s|s.borrow().is_none()),INVALID)?;
        SCOPE.with(|s|*s.borrow_mut()=Some((self.clone(),root)));
        let _reset=Reset;
        let v=f();
        self.check(root)?;
        v
    }
}
pub fn probe(file:&str,pid:u32)->Reply<u64>{Ok(Lease::open(file,pid,false)?.birth)}
// The ordinary UIA path always requires the private desktop. An explicitly
// attached lease is scoped to one thread, PID, root and operation, and UIA
// calls this function again directly before dispatching a pattern.
pub fn bound(root:H,pid:u32)->Option<Reply<Vec<H>>>{
    SCOPE.with(|s|s.borrow().as_ref().map(|(lease,h)|{
        need(root==*h && pid==lease.pid,INVALID)?;
        lease.check(root)
    }))
}

struct Page {root:H,id:String,items:HashMap<String,Item>}
pub struct Existing{
    lease:Rc<Lease>,windows:HashMap<String,H>,page:Option<Page>,
}
fn matches(item:&Item,other:&Item)->bool{
    item.id==other.id && item.kind==other.kind && item.action==other.action &&
        item.handle==other.handle && (item.handle!=0 || !item.id.is_empty())
}
fn locate<'a>(item:&Item,page:&'a [Item])->Reply<&'a Item>{
    let mut found=page.iter().filter(|v|matches(item,v));
    let v=found.next().ok_or(INVALID)?;
    need(found.next().is_none(),INVALID)?;
    Ok(v)
}
struct Step {item:Item,want:String}
impl Step {
    fn parse(value:&V,page:&Page)->Reply<Self>{
        let item=page.items.get(str_arg(value,"token")?).ok_or(INVALID)?.clone();
        let op=str_arg(value,"action")?;
        need(item.action==op,INVALID)?;
        let want=match op{
            "点击"=>{
                keys(value,&["token","action","expectName"])?;
                let s=str_arg(value,"expectName")?;
                need(!s.trim().is_empty() && s.encode_utf16().count()<=256 && !s.chars().any(char::is_control),INVALID)?;
                s
            }
            "切换"=>{
                keys(value,&["token","action","expectState"])?;
                let s=str_arg(value,"expectState")?;
                need(matches!(s,"ToggleState_Off"|"ToggleState_On"),INVALID)?;
                s
            }
            "写入"=>{
                keys(value,&["token","action","text"])?;
                let s=str_arg(value,"text")?;
                need(s.encode_utf16().count()<=2048 && !s.chars().any(|c|c.is_control() && !matches!(c,'\r'|'\n')),INVALID)?;
                s
            }
            "选中"=>{keys(value,&["token","action"])?;"selected"}
            _=>return Err(INVALID.into())
        }.to_owned();
        Ok(Self{item,want})
    }
    fn satisfied(&self,items:&[Item])->bool{
        if self.item.action=="点击" {items.iter().any(|i|i.label && i.name==self.want)}
        else{locate(&self.item,items).is_ok_and(|i|i.state==self.want)}
    }
}
impl Existing {
    pub fn open(path:&str,pid:u32,birth:Option<u64>)->Reply<Self>{
        need(policy::allows_existing(path),"未批准此项目的已有窗口操作。")?;
        let lease=Lease::open(path,pid,true)?;
        need(birth.is_none_or(|b|b==lease.birth),INVALID)?;
        Ok(Self{lease:Rc::new(lease),windows:HashMap::new(),page:None})
    }
    pub fn status(&self)->V{
        let l=&self.lease;
        let ready=l.check(0).is_ok();
        json!({"mode":"existing","isolated":false,"pid":l.pid,"path":l.file,"ready":ready,
            "paused":!ready,"status":if ready{"已关联指定的已有后台窗口。仅限控件操作，停止时解除关联。"}else{LOST}})
    }
    fn inspect(&mut self,root:H,a:&V)->Reply<V>{
        self.page=None;
        keys(a,&["window","offset","ids"])?;
        let offset=match a.get("offset"){None=>0,Some(v)=>v.as_u64().filter(|n|*n<=100000).ok_or(INVALID)? as usize};
        let mut ids=vec![];
        if let Some(filter)=a.get("ids"){
            let names=filter.as_array().ok_or(INVALID)?;
            need((1..=16).contains(&names.len()),INVALID)?;
            for value in names{
                let s=value.as_str().ok_or(INVALID)?.to_owned();
                need(!s.trim().is_empty() && s.encode_utf16().count()<=256 && !s.chars().any(char::is_control) &&
                    !ids.contains(&s),INVALID)?;
                ids.push(s);
            }
        }
        let lease=&self.lease;
        let (items,next)=lease.scoped(root,||uia::page(root,lease.pid,&ids,offset))?;
        let mut page=Page{root,id:token()?,items:HashMap::new()};
        let mut rows=vec![];
        for i in items {
            let key=if i.action.is_empty() || i.xy.is_none() || (i.handle==0 && i.id.is_empty()){None}
                    else{Some(token()?)};
            rows.push(json!({"id":limit(&i.id),"name":limit(&i.name),"state":value(&i),
                "kind":i.kind,"action":if key.is_some(){Some(i.action.as_str())}else{None},"token":key}));
            if let Some(id)=key{page.items.insert(id,i);}
        }
        let reply=json!({"items":rows,"view":page.id,"nextOffset":next});
        self.page=Some(page);
        Ok(reply)
    }
    fn plan(&mut self,root:H,a:&V)->Reply<V>{
        keys(a,&["window","view","steps"])?;
        let page=self.page.take().ok_or(INVALID)?;
        need(root==page.root && a["view"]==page.id,INVALID)?;
        let values=a["steps"].as_array().ok_or(INVALID)?;
        need((1..=8).contains(&values.len()),INVALID)?;
        let steps=values.iter().map(|v|Step::parse(v,&page)).collect::<Reply<Vec<_>>>()?;
        let l=&self.lease;
        let mut attempted=0;
        let mut completed=0;
        let sequence=unsafe{GetClipboardSequenceNumber()};
        need(sequence!=0,LOST)?;
        l.clip.set(sequence);
        let result=l.scoped(root,||{
            let mut now=uia::scan(root,l.pid)?;
            for step in &steps {need(locate(&step.item,&now)?==&step.item,INVALID)?;}
            for step in steps{
                if step.satisfied(&now){completed+=1;continue;}
                let current=locate(&step.item,&now)?;
                need(current==&step.item,INVALID)?;
                l.check(root)?;
                attempted+=1;
                let text=(step.item.action=="写入").then_some(step.want.as_str());
                uia::act(root,l.pid,current,text)?;
                let end=Instant::now()+Duration::from_millis(1200);
                loop {
                    l.check(root)?;
                    now=uia::scan(root,l.pid)?;
                    if step.satisfied(&now){break;}
                    need(Instant::now()<end,"未能核实操作结果")?;
                    thread::sleep(Duration::from_millis(30));
                }
                completed+=1;
            }
            Ok(())
        });
        l.clip.set(0);
        if result.is_err() && attempted>0{l.paused.set(true);}
        Ok(json!({"ok":result.is_ok(),"attempted":attempted,"completed":completed,"paused":l.paused.get(),
            "reason":result.err().map(|e|format!("{e}。请检查结果，勿重复操作。"))}))
    }
    pub fn call(&mut self,name:&str,a:&V)->Answer{
        if name=="desktop_status"{keys(a,&[])?;return Ok(Output::Text(self.status()));}
        let handles=self.lease.check(0)?;
        if name=="list_windows"{
            keys(a,&[])?;
            self.page=None;
            self.windows.clear();
            *self.lease.entries.borrow_mut()=handles.clone();
            let mut rows=vec![];
            for root in handles{
                let mut title=[0u16;512];
                let n=unsafe{actions::GetWindowTextW(root,title.as_mut_ptr(),512)};
                need(n>=0 && owned(root,self.lease.pid) && !protected(root),INVALID)?;
                let id=token()?;
                rows.push(json!({"pid":self.lease.pid,"window":id,"enabled":unsafe{IsWindowEnabled(root)!=0},
                    "title":String::from_utf16_lossy(&title[..n as usize])}));
                self.windows.insert(id,root);
            }
            self.lease.check(0)?;
            return Ok(Output::Text(V::Array(rows)));
        }
        need(matches!(name,"inspect_window"|"desktop_plan"),ONLY)?;
        let h=*self.windows.get(str_arg(a,"window")?).ok_or(INVALID)?;
        self.lease.check(h)?;
        let result=if name=="inspect_window"{self.inspect(h,a)?}else{self.plan(h,a)?};
        Ok(Output::Text(result))
    }
}
impl Drop for Existing{fn drop(&mut self){uia::close();}}
