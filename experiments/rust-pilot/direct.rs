//! Local direct MCP candidate. IPC goes straight from the caller to Rust.
//! Separate pinned-fixture and project modes. No system input or installer.
#![cfg_attr(not(test), windows_subsystem="windows")]
include!("isolation.rs");
mod capture;
mod uia;
mod mirror;
mod actions;
mod protocol;
mod policy;
mod existing;
use serde_json::{Value as V,json};
use std::{collections::HashMap,sync::{Arc,atomic::{AtomicIsize,Ordering},mpsc}};
use uia::Item;

type Reply<T> = std::result::Result<T,String>;
#[link(name="kernel32")]
extern "system" {
    fn GetExitCodeProcess(handle:H,code:*mut u32)->i32;
}
const DEMO:&str="998FCF3544D7283A9DB2A1812DF8816F7D78ED864FE0C435669E7EC35BC7212A";

#[link(name="bcrypt")]
extern "system" {
    fn BCryptOpenAlgorithmProvider(out:*mut H,algorithm:*const u16,implementation:*const u16,flags:u32)->i32;
    fn BCryptHash(alg:H,secret:H,len:u32,input:*const u8,n:u32,output:*mut u8,size:u32)->i32;
    fn BCryptCloseAlgorithmProvider(alg:H,flags:u32)->i32;
}
fn digest(data:&[u8])->Option<[u8;32]> {
    let mut digest=[0u8;32];
    let mut handle=0;
    unsafe {
        if BCryptOpenAlgorithmProvider(&mut handle,wide("SHA256").as_ptr(),null(),0)!=0{return None;}
        let code=BCryptHash(handle,0,0,data.as_ptr(),data.len() as u32,digest.as_mut_ptr(),32);
        BCryptCloseAlgorithmProvider(handle,0);
        (code==0).then_some(digest)
    }
}
fn pinned(data:&[u8],expected:&str)->bool {
    digest(data).is_some_and(|bytes|bytes.iter().map(|b|format!("{b:02X}")).collect::<String>()==expected)
}
fn token()->Reply<String>{
    let mut id=0u128;
    need(unsafe{CoCreateGuid(&mut id)}==0 && id!=0,"token")?;
    Ok(format!("{id:032x}")[..16].to_owned())
}
fn str_arg<'a>(v:&'a V,k:&str)->Reply<&'a str>{
    v[k].as_str().ok_or_else(||format!("需要字符串 {k}"))
}
fn flag(v:&V,k:&str)->Reply<bool>{
    match v.get(k){Some(x)=>x.as_bool().ok_or_else(||format!("需要布尔值 {k}")),None=>Ok(false)}
}
fn keys(v:&V,allow:&[&str])->Reply<()>{
    let obj=v.as_object().ok_or("需要参数对象")?;
    need(obj.keys().all(|k|allow.contains(&k.as_str())),"不支持的参数")?;
    Ok(())
}
fn limit(s:&str)->String{
    if s.chars().count()>500 {s.chars().take(500).chain(['…']).collect()} else {s.to_owned()}
}
fn value(i:&Item)->V {
    if !i.state.is_empty() || i.action=="写入" {json!(limit(&i.state))} else {V::Null}
}
fn compact(items:&[Item],view:&str,next:Option<usize>,partial:bool)->V{
    let rows:Vec<_>=items.iter().map(|i|json!([limit(&i.name),i.kind,value(i),limit(&i.id),i.xy])).collect();
    json!({"view":view,"columns":["name","kind","state","id","xy"],"rows":rows,
        "partial":partial,"nextOffset":next})
}
// A chain starts only at an unfiltered first page with no continuation.
// Native HWND checks cannot discover a new virtual UIA peer, so even a
// quiet, unchanged form periodically gets a fresh descendant query.
#[derive(Clone,Copy)]
struct Discovery { at:Instant, hits:u8 }
impl Discovery {
    fn due(self)->bool{self.hits>=8 || self.at.elapsed()>=Duration::from_secs(3)}
}
// Hints for a complete, isolated observation only. A window class is never
// authority to launch a helper, relax isolation or send an input.
fn window_family(class:&str)->&'static str {
    if matches!(class,"TkTopLevel"|"TkChild") {"tk"}
        else if matches!(class,"SunAwtFrame"|"SunAwtDialog") {"awt"}
        else if class.starts_with("Chrome_WidgetWin_") || class=="Chrome_RenderWidgetHostHWND" {"chromium"}
        else if class.starts_with("Qt") && class.contains("QWindow") {"qt"}
        else if class.starts_with("HwndWrapper[") {"wpf"}
        else if class.starts_with("WindowsForms10.") {"winforms"}
        else {"unknown"}
}
// The same policy drives the hint and dispatch. Looking at a screenshot
// never promotes an unverified Tk/AWT/Chromium target to an input target.
fn control_required(class:&str)->Option<&'static str>{
    match window_family(class) {
        "tk"=>Some("Tk 窗口未核实控件，只能观察，未发送输入"),
        "awt"=>Some("AWT 窗口未核实控件，只能观察，未发送输入"),
        "chromium"=>Some("Chromium 窗口未核实控件，只能观察，未发送输入"),
        _=>None,
    }
}
fn interaction(class:&str,controls:bool)->V{
    let family=window_family(class);
    let next=if controls {"controls"}
        else if control_required(class).is_some() {"observeOnly"}
        else {"inspectImage"};
    json!({"familyHint":family,"next":next})
}
struct Observation {
    root:H, token:String, items:Vec<Item>, size:[i32;2], siblings:Vec<H>,
    discovery:Option<Discovery>,
    scrollbars:Vec<actions::scroll::Snapshot>, tiles:Option<capture::Tiles>,
}
#[cfg(test)]
static POPUP_DURING_READ:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
struct Active {
    automation:protocol::Automation,
    s:Arc<Session>, listed:HashMap<String,(H,u32)>, last:Option<Observation>, paused:bool,
    app:Option<String>,workspace:Option<policy::Workspace>,relist:bool,
}
enum Output { Text(V), Image(String), Invalid(String) }
impl Active {
    fn permitted(&self)->bool{
        match (&self.app,&self.workspace){
            (Some(path),Some(workspace))=>workspace.permitted(path),
            (Some(path),None)=>policy::permitted(path),
            (None,_)=>true,
        }
    }
    fn check_grant(&mut self){
        if let Some(w)=&mut self.workspace{w.retire_exited();}
        if self.automation.retire().is_err() {
            self.last=None;
            self.listed.clear();
            self.paused=true;
        }
        if !self.paused && !self.permitted(){
            self.paused=true;
            self.last=None;
            self.listed.clear();
        }
    }
    fn add_app(&mut self,a:&V)->Answer{
        keys(a,&["mode","path","workspace"])?;
        need(a["mode"]=="app","仅可追加项目程序")?;
        let (key,path)=(str_arg(a,"workspace")?,str_arg(a,"path")?);
        let main=self.app.as_deref().ok_or("无项目工作区")?;
        let workspace=self.workspace.as_mut().ok_or("当前授权不支持追加程序")?;
        // A new process can change z-order, dialogs and UIA identities.
        self.last=None;
        self.listed.clear();
        self.relist=true;
        self.s.clipboard.input.store(true,Ordering::Relaxed);
        let started=workspace.add(&self.s,main,key,path);
        let after=self.s.check();
        self.s.clipboard.input.store(false,Ordering::Relaxed);
        let pid=started?;
        self.check_grant();
        let mut state=self.status();
        state["startedPid"]=json!(pid);
        if after.is_err() || self.paused {
            state["hint"]=json!("启动后状态变化，请核对结果，勿重复启动。");
            return Ok(Output::Invalid(state.to_string()));
        }
        Ok(Output::Text(state))
    }
    fn status(&mut self)->V {
        let state=self.s.check();
        if state.is_err(){
            self.paused=true;
            self.last=None;
            self.listed.clear();
        }
        let child_gone=state==Err("child exited");
        let note=match state{
            Err("desktop changed")=>"输入桌面发生变化或无法核实，已暂停。请停止本实例。",
            Err("clipboard changed")=>"操作期间剪贴板版本变化或来源无法核实，已暂停。请核对结果。",
            Err(_)=>"隔离进程已退出，未关联其他实例。请停止本任务并核对，勿重复启动。",
            Ok(()) if self.paused=>"暂停，请停止本实例",
            _=>"隔离桌面就绪"
        };
        let mut state=json!({"mode":if self.app.is_some(){"app"}else{"demo"},
            "ready":!self.paused,"isolated":!self.paused,"pid":self.s.child.pid,
            "paused":self.paused,"status":note,"path":self.app});
        if child_gone {
            // Only report the exact process we created. Never search for a
            // replacement by image name or follow an application's launcher.
            let mut code=0;
            let child=self.s.child.process;
            if unsafe{WaitForSingleObject(child,0)==0 && GetExitCodeProcess(child,&mut code)!=0}{
                state["exitCode"]=json!(code);
            }
        }
        if let Some(w)=self.workspace.as_ref().filter(|_|!self.paused){w.describe(&mut state);}
        state
    }
    fn roots(&self)->Reply<Vec<H>>{
        let mut roots=self.s.windows(0)?;
        roots.sort_unstable();
        Ok(roots)
    }
    fn list(&mut self)->Reply<V>{
        self.last=None;
        self.listed.clear();
        self.relist=true;
        self.s.check()?;
        let mut rows=Vec::new();
        // EnumDesktopWindows may return false while the worker process is starting.
        let roots=match self.roots(){
            Ok(v)=>v,Err(e) if e=="desktop enumeration"=>return Ok(json!([])),Err(e)=>return Err(e)
        };
        for root in roots {
            let pid=self.s.owner(root)?;
            let mut title=[0u16;512];
            let n=unsafe{actions::GetWindowTextW(root,title.as_mut_ptr(),512)};
            need(n>=0 && owned(root,pid),"窗口已变更")?;
            let title=String::from_utf16_lossy(&title[..n as usize]);
            let window=token()?;
            self.listed.insert(window.clone(),(root,pid));
            rows.push(json!({"window":window,"pid":pid,"title":title,
                "enabled":unsafe{IsWindowEnabled(root)}!=0}));
        }
        self.relist=false;
        Ok(V::Array(rows))
    }
    fn guard(&self,root:H,expected:Option<&[H]>)->Reply<Vec<H>>{
        self.s.check_control(root,root)?;
        let roots=self.roots()?;
        need(!self.relist && roots.contains(&root) && roots.iter().all(|h|self.listed.values().any(|(v,p)|h==v && owned(*h,*p))) &&
            expected.map_or(true,|old|old==roots),"窗口有变化，请重新 list_windows")?;
        Ok(roots)
    }
    fn page(&mut self,root:H,args:&V,rows:bool,partial:Option<Vec<Item>>,after:Option<&Observation>)->Reply<V>{
        let last=self.last.take();
        let previous=after.or(last.as_ref());
        let known=flag(args,"refreshKnown")?;
        let unfiltered=args.get("ids").is_none() && args.get("offset").is_none();
        let auto=unfiltered && args.get("refreshKnown").is_none();
        need(!known || unfiltered,
            "refreshKnown 不与分页或 ids 同用")?;
        self.s.check_control(root,root)?;
        let pid=self.s.owner(root)?;
        let offset=match args.get("offset"){
            None=>0, Some(x)=>x.as_u64().filter(|n|*n<=100000).ok_or("无效的 offset")? as usize,
        };
        let mut ids=Vec::new();
        if let Some(v)=args.get("ids"){
            let a=v.as_array().ok_or("无效的 ids")?;
            need((1..=16).contains(&a.len()),"ids 长度无效")?;
            for x in a{
                let id=x.as_str().ok_or("ids 类型")?.to_owned();
                need(!id.is_empty() && id.len()<=1024 && !ids.contains(&id),"ids 值无效")?;
                ids.push(id);
            }
        }
        let size=actions::size(root)?;
        let siblings=self.roots()?;
        #[cfg(test)]
        if POPUP_DURING_READ.swap(false,Ordering::AcqRel){
            // Single-use handshake with the private ProjectForm test.
            std::fs::File::create_new("arm.signal").unwrap();
            let start=Instant::now();
            while std::fs::read_to_string("shown.signal").ok().as_deref()!=Some(&pid.to_string()){
                need(start.elapsed()<Duration::from_secs(3),"private popup timeout")?;
                thread::sleep(Duration::from_millis(10));
            }
        }
        let partial_page=partial.is_some();
        let chain=previous.filter(|v|v.root==root && !v.token.is_empty() &&
            v.siblings==siblings && v.size==size).and_then(|v|v.discovery);
        let fresh=chain.filter(|c|!partial_page && (known || (auto && !c.due())))
            .and_then(|_|self.automation.known(&self.s,root,pid));
        let refreshed=fresh.is_some();
        let (items,next)=match partial.or(fresh) {
            Some(items)=>(items,None),
            None=>self.automation.page(&self.s,root,pid,&ids,offset)?
        };
        self.s.check_control(root,root)?;
        need(siblings==self.roots()?,uia::CHANGED_WINDOWS)?;
        need(size==actions::size(root)?,"页面已变化，请重新读取")?;
        let view=token()?;
        let discovery=if partial_page {chain}
            else if refreshed {chain.map(|c|Discovery{at:c.at,hits:c.hits.saturating_add(1)})}
            else if unfiltered && next.is_none() && !items.is_empty() {
                Some(Discovery{at:Instant::now(),hits:0})
            }else{None};
        // Default callers always keep their items schema. Compact rows remain
        // opt-in for inspect_window and the established format for readbacks.
        let mut reply=if rows || (known && refreshed) {compact(&items,&view,next,partial_page || refreshed)} else {
            let data:Vec<_>=items.iter().map(|i|json!({"name":limit(&i.name),"kind":i.kind,
                "state":value(i),"id":limit(&i.id),"xy":i.xy})).collect();
            json!({"view":view,"items":data,"nextOffset":next})
        };
        if refreshed {
            reply["scope"]=json!("known");
            reply["partial"]=json!(true);
        }else if known {reply["scope"]=json!("full");}
        // From the client rect checked on both sides of the UIA read. A PNG
        // header alone cannot tell a caller whether the layout has changed.
        reply["clientSize"]=json!(size);
        self.last=Some(Observation{root,token:view,items,size,siblings,discovery,scrollbars:vec![],tiles:None});
        Ok(reply)
    }
    fn call(&mut self,name:&str,a:&V)->Reply<Output>{
        // Authorization removal latches a pause. A restored grant cannot
        // resurrect an observation from the previous authorization.
        self.check_grant();
        if name=="desktop_status"{keys(a,&[])?;return Ok(Output::Text(self.status()));}
        need(!self.paused,"已暂停，只允许停止")?;
        self.s.check()?;
        if name=="desktop_start"{return self.add_app(a);}
        if name=="list_windows"{keys(a,&[])?;return Ok(Output::Text(self.list()?));}
        let (root,pid)=*self.listed.get(str_arg(a,"window")?).ok_or("窗口标识失效，请重新 list_windows")?;
        need(pid==self.s.owner(root)?,"窗口进程发生变化，请重新 list_windows")?;
        need(!self.relist || name=="inspect_window",uia::CHANGED_WINDOWS)?;
        match name {
            "inspect_window"=>{
                keys(a,&["window","offset","ids","refreshKnown"])?;
                match self.page(root,a,false,None,None){
                    Ok(mut page)=>{
                        if self.relist{page["relist"]=json!(true); self.last=None;}
                        else if self.app.is_some() && a.get("ids").is_none() && a.get("offset").is_none()
                            && page["nextOffset"].is_null() && page["partial"]!=true {
                            if let (Some(v),Ok(name))=(&self.last,class(root)){
                                page["interaction"]=interaction(&name,v.items.iter().any(|i|i.xy.is_some()));
                            }
                        }
                        Ok(Output::Text(page))
                    }
                    Err(e) if e==uia::CHANGED_WINDOWS=>{
                        // A delayed popup can arrive in the middle of a read.
                        // Retry only that observation, never the dispatch or
                        // its readback. The new page cannot authorize input.
                        self.last=None;
                        self.relist=true;
                        self.s.check_control(root,root)?;
                        need(self.s.owner(root)?==pid,uia::CHANGED_WINDOWS)?;
                        let mut page=self.page(root,a,false,None,None)?;
                        page["relist"]=json!(true);
                        self.last=None;
                        Ok(Output::Text(page))
                    }
                    Err(e)=>Err(e)
                }
            }
            "desktop_screenshot"=>{
                keys(a,&["window"])?;
                self.last=None;
                let siblings=self.guard(root,None)?;
                let size=actions::size(root)?;
                let editor=actions::editor_area(&self.s,root,size);
                let scrollbars=if self.app.is_some(){actions::scroll::snapshot(&self.s,root)}else{vec![]};
                let result=capture::frame(root,pid,self.s.desk,editor,None);
                if result.is_err(){self.paused=true;}
                let image=result?;
                self.guard(root,Some(&siblings))?;
                need(size==actions::size(root)?,"截图期间窗口变化")?;
                need(editor==actions::editor_area(&self.s,root,size),"截图期间编辑区域变化")?;
                if let Some(data)=image{
                    self.last=Some(Observation{root,token:String::new(),items:vec![],size,siblings,discovery:None,scrollbars,tiles:Some(data.tiles)});
                    Ok(Output::Image(data.png))
                }else{
                    let page=self.page(root,&V::Null,true,None,None)?;
                    need(!self.last.as_ref().unwrap().items.is_empty(),"未获得图像或控件")?;
                    let mut fallback=json!({"imageAvailable":false,"source":"controls","page":page});
                    if editor.is_some(){
                        fallback["reason"]=json!("无法验证 Scintilla 编辑区画面，请依据控件操作，勿按空白区域推断文档内容");
                    }
                    Ok(Output::Text(fallback))
                }
            }
            _=>{
                // The dispatch path guards each complete gesture. Only
                // observations can accept a proven external clipboard owner.
                let result=self.input(root,name,a);
                let checked=self.s.check();
                if let Err(e)=checked{
                    self.paused=true;
                    self.last=None;
                    if matches!(&result,Ok(Output::Text(data)) if data["ok"]!=false){
                        return Ok(Output::Invalid(json!({"dispatched":true,"verified":false,
                            "phase":"readback","readbackError":e,"hint":"状态变化，请核对结果，勿重复操作"}).to_string()));
                    }
                }
                result
            }
        }
    }
}

// Never reuse a COM or GUI thread after it has been bound to a private desktop.
// The handle is closed by the parent only after the worker has fully exited.
thread_local! {static TO_CLOSE:std::cell::Cell<H>=const {std::cell::Cell::new(0)};}
fn release_desktop(h:H){TO_CLOSE.with(|slot|slot.set(h));}
type Answer=Reply<Output>;
struct Request { name:String, args:V, answer:mpsc::SyncSender<Answer> }
type Monitor=Option<Arc<std::sync::Mutex<mirror::Viewer>>>;
struct Worker {
    tx:Option<mpsc::Sender<Request>>, join:Option<thread::JoinHandle<()>>,
    desk:Arc<AtomicIsize>,
}
impl Worker {
    fn open(workflow:bool,monitor:Monitor,app:Option<String>)->Reply<Self>{
        let (tx,rx)=mpsc::channel::<Request>();
        let (startup,ready)=mpsc::sync_channel(1);
        let desk=Arc::new(AtomicIsize::new(0));
        let release=desk.clone();
        let join=thread::spawn(move||{
            let (leaf,digest)=if workflow {
                ("WorkflowHost.exe",option_env!("QC_WORKFLOW_DIGEST").unwrap_or(""))
            }else{("QuietDesktop.exe",DEMO)};
            let launched=match app.as_deref(){
                Some(path)=>policy::launch(path),
                None=>Session::launch_image(leaf,|b|pinned(b,digest)).map(|s|(s,None)),
            };
            match launched {
                Err(e)=>{let _=startup.send(Err(e.to_owned()));}
                Ok((s,workspace))=>{
                    #[cfg(test)]
                    release.store(s.desk,Ordering::Release);
                    s.clipboard.input.store(false,Ordering::Relaxed);
                    let mut active=Active{automation:Default::default(),s:Arc::new(s),listed:HashMap::new(),last:None,paused:false,app,workspace,relist:false};
                    if startup.send(Ok(())).is_ok(){
                        let mut watching=monitor.is_some();
                        let mut next_view=Instant::now();
                        loop {
                            // Metadata only. DWM refreshes pixels independently when no AI command arrives.
                            let req=if watching{
                                match rx.recv_timeout(next_view.saturating_duration_since(Instant::now())){
                                    Ok(r)=>Some(r),
                                    Err(mpsc::RecvTimeoutError::Timeout)=>None,
                                    Err(_)=>break,
                                }
                            }else{match rx.recv(){Ok(r)=>Some(r),Err(_)=>break}};
                            // Coalesce bursts of RPCs. DWM streams changes even while
                            // no layout update is needed. Stop polling after a close.
                            if let Some(viewer)=monitor.as_ref().filter(|_|watching && Instant::now()>=next_view) {
                                next_view=Instant::now()+Duration::from_millis(200);
                                if let Ok(mut view)=viewer.lock() {
                                    if view.status().is_some() {
                                        active.check_grant();
                                        let sources=active.s.windows(0).and_then(|windows|
                                            windows.into_iter().map(|h|active.s.owner(h).map(|pid|(h,pid))).collect::<Result<Vec<_>>>());
                                        match sources {
                                            Ok(windows) if !windows.is_empty() && !active.paused=>{
                                                if let Err(error)=view.show(active.s.desk,windows){
                                                    eprintln!("{error}");
                                                }
                                            }
                                            _=>view.clear(),
                                        }
                                    } else {watching=false;}
                                }
                            }
                            let Some(req)=req else {continue;};
                            let result=active.call(&req.name,&req.args);
                            if active.s.check().is_err(){active.paused=true;}
                            if active.paused && watching {
                                if let Some(view)=&monitor {if let Ok(mut view)=view.lock(){view.clear();}}
                                watching=false;
                            }
                            if req.answer.send(result).is_err(){break;}
                        }
                    }
                    if let Some(viewer)=monitor {if let Ok(mut view)=viewer.lock(){view.clear();}}
                    uia::close();
                }
            }
            release.store(TO_CLOSE.with(|slot|slot.get()),Ordering::Release);
        });
        let worker=Self{tx:Some(tx),join:Some(join),desk};
        ready.recv_timeout(Duration::from_secs(8)).map_err(|_|"启动超时")??;
        Ok(worker)
    }
    fn invoke(&self,name:&str,args:&V)->Answer{
        let (answer,rx)=mpsc::sync_channel(1);
        self.tx.as_ref().unwrap().send(Request{name:name.into(),args:args.clone(),answer})
            .map_err(|_|"隔离线程已退出")?;
        match rx.recv_timeout(Duration::from_secs(18)){
            Ok(result)=>result,
            // A hung provider must never keep accepting input. The job is killed
            // on process exit. No retry, no fallback to the input desktop.
            Err(_)=>std::process::exit(70)
        }
    }
}
fn worker_finished(join:&thread::JoinHandle<()>,timeout_ms:u32)->bool {
    use std::os::windows::io::AsRawHandle;
    unsafe {WaitForSingleObject(join.as_raw_handle() as H,timeout_ms)==0}
}
impl Drop for Worker{
    fn drop(&mut self){
        drop(self.tx.take());
        if let Some(join)=self.join.take(){
            // A startup timeout or stalled UIA shutdown must not turn into an
            // unbounded join. Don't detach a task or free its bound desktop.
            // As on an RPC timeout, exit to close this server's own kill job.
            if !worker_finished(&join,4000){std::process::exit(70);}
            let _=join.join();
        }
        let desk=self.desk.load(Ordering::Acquire);
        if desk!=0 {unsafe{CloseDesktop(desk);}}
    }
}
fn main(){
    let args:Vec<_>=env::args_os().skip(1).collect();
    if args.len()==2 && args[0]=="--allow-project"{
        if let Err(e)=policy::consent::allow_project(args[1].to_str().unwrap_or("")){
            eprintln!("{e}");std::process::exit(2);
        }
        return;
    }
    if let Err(e)=protocol::serve(){ eprintln!("QuietControl local pilot: {e}");std::process::exit(2); }
}

#[cfg(test)]
mod session_tests {
    use super::*;
    #[test] fn worker_shutdown_deadline(){
        let (tx,rx)=mpsc::channel::<()>();
        let join=thread::spawn(move||{let _=rx.recv();});
        assert!(!worker_finished(&join,10));
        drop(tx);
        assert!(worker_finished(&join,4000));
        join.join().unwrap();
    }
    #[test] fn route_uses_observed_controls_before_class_hints(){
        for name in ["TkTopLevel","Chrome_WidgetWin_1","Qt6QWindowIcon","SunAwtFrame","SunAwtDialog","Other"] {
            assert_eq!(interaction(name,true)["next"],"controls");
        }
        for name in ["TkTopLevel","TkChild","Chrome_WidgetWin_1","Chrome_RenderWidgetHostHWND","SunAwtFrame","SunAwtDialog"] {
            assert_eq!(interaction(name,false)["next"],"observeOnly");
            assert!(control_required(name).is_some());
        }
        assert_eq!(interaction("Qt6QWindowIcon",false)["next"],"inspectImage");
        assert_eq!(interaction("Other",false)["familyHint"],"unknown");
    }
    #[test] fn clipboard_metadata_during_read_and_input(){
        let watch=ClipboardWatch::new(11);
        assert!(watch.observe(40,11,||panic!("no owner check when unchanged")));
        assert!(!watch.observe(40,12,||Some(41))); // strict during startup
        watch.input.store(false,Ordering::Relaxed);
        assert!(watch.observe(40,12,||Some(41)));  // external change during a read
        assert!(watch.observe(40,12,||None));      // new baseline
        assert!(!watch.observe(40,13,||Some(40))); // target
        assert!(!watch.observe(40,13,||Some(0)));
        assert!(!watch.observe(40,13,||None));     // uncertain or unstable owner
        assert!(!watch.observe(40,0,||Some(41)));
        watch.input.store(true,Ordering::Relaxed);
        assert!(watch.observe(40,12,||None));
        assert!(!watch.observe(40,13,||Some(41))); // never rebase during input
        assert_eq!(watch.sequence.load(Ordering::Relaxed),12);
        watch.input.store(false,Ordering::Relaxed);
        assert!(watch.observe(40,14,||Some(41))); // next read, outside dispatch
        watch.input.store(true,Ordering::Relaxed);
        assert!(watch.observe(40,14,||None));
        assert!(!watch.observe(40,15,||Some(41)));
    }
    #[test] fn auto_refresh_has_finite_scope(){
        let at=Instant::now();
        assert!(!Discovery{at,hits:7}.due());
        assert!(Discovery{at,hits:8}.due());
        assert!(Discovery{at:at-Duration::from_secs(4),hits:1}.due());
    }
}
