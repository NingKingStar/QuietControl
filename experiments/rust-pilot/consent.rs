//! One project, one explicit MCP client form. No tool arguments grant consent.
use super::*;
use std::path::PathBuf;

const CHANGED:&str="等待确认时项目或授权已变化。未授权，未启动。";
const ROOT:&str="无法确认项目根目录，未申请授权。";
const DENIED:&str="用户未同意或确认已取消，不要重试或改用其他入口。";
const TIME:Duration=Duration::from_secs(120);

fn equal(a:&str,b:&str)->bool {
    same(&a.encode_utf16().collect::<Vec<_>>(),&b.encode_utf16().collect::<Vec<_>>())
}
fn presentable(s:&str)->bool {
    !s.chars().any(|c|c.is_control() || matches!(c,
        '\u{ad}'|'\u{600}'..='\u{605}'|'\u{61c}'|'\u{6dd}'|'\u{70f}'|'\u{890}'..='\u{891}'|
        '\u{8e2}'|'\u{180e}'|'\u{200b}'..='\u{200f}'|'\u{2028}'..='\u{202e}'|
        '\u{2060}'..='\u{206f}'|'\u{feff}'|'\u{fff9}'..='\u{fffb}'|'\u{110bd}'|
        '\u{110cd}'|'\u{13430}'..='\u{1343f}'|'\u{1bca0}'..='\u{1bca3}'|
        '\u{1d173}'..='\u{1d17a}'|'\u{e0001}'|'\u{e0020}'..='\u{e007f}'))
}
fn projectable(root:&str,grants:&Grants)->Result<()> {
    let home=absolute(&env::var("USERPROFILE").map_err(|_|ROOT)?)?;
    need(root.len()>3 && !equal(root,&home) && !within(root,&home) && presentable(root)
        && !grants.folders.iter().chain(&grants.existing).any(|p|within(root,p)),ROOT)
}
fn resolve(file:&str,workspace:Option<&str>)->Result<String>{
    let home=absolute(&env::var("USERPROFILE").map_err(|_|ROOT)?)?;
    let mut marker=None;
    for path in Path::new(file).ancestors().skip(1){
        let dir=path.to_str().ok_or(ROOT)?;
        if dir.len()<=3 || equal(dir,&home){break;}
        let mut boundary=workspace.is_some_and(|r|equal(r,dir));
        let mut build=false;
        for item in std::fs::read_dir(path).map_err(|_|ROOT)?{
            let entry=item.map_err(|_|ROOT)?;
            let leaf=entry.file_name().to_string_lossy().to_ascii_lowercase();
            boundary|=matches!(leaf.as_str(),".git"|".hg") || leaf.ends_with(".sln") || leaf.ends_with(".slnx");
            build|=matches!(leaf.as_str(),"cargo.toml"|"cmakelists.txt"|"go.mod"|"package.json"|"pyproject.toml"|"pom.xml"|"build.gradle") ||
                leaf.rsplit_once('.').is_some_and(|(_,ext)|ext.ends_with("proj"));
        }
        if boundary{return Ok(marker.unwrap_or_else(||dir.to_owned()));}
        if build && marker.is_none(){marker=Some(dir.to_owned());}
    }
    marker.ok_or(ROOT)
}
fn decode_uri(s:&str)->Option<String>{
    let path=s.strip_prefix("file:///")?;
    if path.contains(['?','#','\\']) || path.contains("//"){return None;}
    let mut bytes=path.bytes();
    let mut out=Vec::new();
    while let Some(b)=bytes.next(){
        if b==b'%' {
            let v=16*(bytes.next()? as char).to_digit(16)?+(bytes.next()? as char).to_digit(16)?;
            if matches!(v,0|47|92){return None;}
            out.push(v as u8);
        } else {out.push(b);}
    }
    absolute(&String::from_utf8(out).ok()?).ok()
}
fn workspace(reply:&V,file:&str)->Result<String>{
    reply["roots"].as_array().ok_or(ROOT)?.iter()
        .filter_map(|r|decode_uri(r["uri"].as_str()?))
        .filter(|r|r.len()>3 && within(r,file))
        .max_by_key(|r|r.encode_utf16().count()).ok_or(ROOT)
}
fn storage()->Result<(String,String)>{
    let base=absolute(&env::var("LOCALAPPDATA").map_err(|_|PROFILE)?)?;
    need(base.len()>3,PROFILE)?;
    let dir=absolute(&format!("{base}\\QuietControl"))?;
    let path=absolute(&format!("{dir}\\auto-launch.txt"))?;
    Ok((dir,path))
}
fn snapshot()->Result<Grants>{
    let (_,file)=storage()?;
    match std::fs::symlink_metadata(&file){
        Ok(_)=>policy().map(|p|p.0),
        Err(e) if e.kind()==io::ErrorKind::NotFound=>Ok(Grants::default()),
        _=>Err(PROFILE),
    }
}
fn project_mutex(project:&str)->Result<Handle>{
    let data=format!("{}\n{}",env::var("LOCALAPPDATA").map_err(|_|PROFILE)?,project);
    let bytes=digest(data.to_uppercase().as_bytes()).ok_or(PROFILE)?;
    let hash=bytes.iter().map(|b|format!("{b:02X}")).collect::<Vec<_>>().join("-");
    let name=wide(&format!("Local\\QuietControl.Project.{hash}"));
    let (h,exists)=unsafe{
        let v=CreateMutexW(0,0,name.as_ptr());
        (Handle(v),GetLastError()==183)
    };
    need(h.0!=0 && !exists,"另一个对话正在确认此项目，未重复询问。")?;
    Ok(h)
}
fn lock_parent(dir:&str)->Result<Vec<File>>{
    let mut parents=Vec::new();
    for entry in Path::new(dir).ancestors().filter(|p|p.parent().is_some()).collect::<Vec<_>>().into_iter().rev(){
        if entry==Path::new(dir) && !entry.exists(){std::fs::create_dir(entry).map_err(|_|PROFILE)?;}
        let h=OpenOptions::new().access_mode(0x80).share_mode(3)
            .custom_flags(0x02200000).open(entry).map_err(|_|PROFILE)?;
        need(info(&h)?.attrs & (DIRECTORY|REPARSE)==DIRECTORY,PROFILE)?;
        parents.push(h);
    }
    Ok(parents)
}
fn updated(prior:&Grants,root:&str)->Result<String>{
    projectable(root,prior)?;
    let mut seen:Vec<&str>=Vec::new();
    let mut out=if prior.local{"v3:local"}else{"v3:projects"}.to_owned();
    for dir in prior.folders.iter().chain(&prior.existing).map(String::as_str).chain([root]){
        if seen.iter().any(|old|equal(old,dir)){continue;}
        seen.push(dir);
        out.push_str(if equal(dir,root) || prior.existing.iter().any(|p|equal(p,dir)){"\nP:"}else{"\nL:"});
        out.push_str(dir);
    }
    need(out.len() as u64<=MAX_GRANT,PROFILE)?;
    Grants::parse(&out)?;
    Ok(out)
}
// Share the C# writer's exclusive, delete-on-close lock and use a same-folder
// atomic rename. A missing or corrupt prior record is never silently replaced.
fn commit(prior:&Grants,root:&str,file:&str)->Reply<()>{
    let (dir,path)=storage()?;
    let _parents=lock_parent(&dir)?;
    let _lock=OpenOptions::new().access_mode(0xC0010000).share_mode(0)
        .custom_flags(0x04200000).create_new(true)
        .open(format!("{path}.lock")).map_err(|_|CHANGED)?;
    need(&snapshot()?==prior && within(root,file),CHANGED)?;
    let next=updated(prior,root)?;
    let tmp=PathBuf::from(&dir).join(format!("{}.tmp",token()?));
    let mut output=OpenOptions::new().write(true).create_new(true).share_mode(0)
        .custom_flags(0x00200000).open(&tmp).map_err(|_|PROFILE)?;
    let write=output.write_all(next.as_bytes()).and_then(|_|output.sync_all());
    drop(output);
    let result=(||->Result<()>{
        write.map_err(|_|PROFILE)?;
        need(&snapshot()?==prior,CHANGED)?;
        if prior==&Grants::default(){
            // MoveFileW fails if anything appeared at the destination.
            #[link(name="kernel32")] extern "system" { fn MoveFileW(from:*const u16,to:*const u16)->i32; }
            need(unsafe{MoveFileW(wide(tmp.to_str().ok_or(PROFILE)?).as_ptr(),wide(&path).as_ptr())}!=0,CHANGED)?;
        }else{std::fs::rename(&tmp,&path).map_err(|_|CHANGED)?;}
        need(allows_existing(file),CHANGED)
    })();
    if result.is_err(){let _=std::fs::remove_file(&tmp);}
    Ok(result?)
}
// For hosts without MCP forms, preserve the explicit local command used
// after the user's chat confirmation. No tool or MCP request can enter it.
pub fn allow_project(raw:&str)->Reply<()>{
    let root=absolute(raw)?;
    let prior=snapshot()?;
    projectable(&root,&prior)?;
    need(Path::new(&root).is_dir(),ROOT)?;
    let _dirs=lock_parent(&root)?;
    let child=format!("{root}\\__project_target__.exe");
    if prior.allows_existing(&child){return Ok(());}
    let _lock=project_mutex(&root)?;
    commit(&prior,&root,&child)
}

#[derive(Default)]
pub struct Consent {
    roots:bool,form:bool,declined:bool, pending:Option<Question>, initialized:bool,
}
struct Question {
    request:V,id:String,started:Instant,path:String,pid:Option<u32>,birth:Option<u64>,
    workspace:Option<String>,root:Option<String>,before:Grants,identity:FileInfo,_mutex:Option<Handle>,
}
pub enum Event { Run(V,Option<u64>), Send(V), None }
fn invalid(req:&V,message:&str)->V{
    json!({"jsonrpc":"2.0","id":req["id"],"result":{"isError":true,"content":[{"type":"text","text":message}]}})
}
fn parse(a:&V)->Reply<(String,Option<u32>)>{
    let pid=match a["mode"].as_str(){
        Some("app")=>{keys(a,&["mode","path"])?;None}
        Some("existing")=>{
            keys(a,&["mode","path","pid"])?;
            let n=a["pid"].as_u64().filter(|&n|n>0 && n<=i32::MAX as u64).ok_or("需要正整数 PID")?;
            Some(n as u32)
        }
        _=>return Err("不支持此模式".into()),
    };
    let target=candidate(str_arg(a,"path")?)?;
    need(presentable(&target),INVALID)?;
    Ok((target,pid))
}
fn expected(g:&Grants,file:&str,pid:Option<u32>)->bool {
    if pid.is_some(){g.allows_existing(file)}else{g.allows(file)}
}
impl Question {
    fn verify(&self)->Reply<Locked>{
        let handle=checked_image(&self.path)?;
        need(handle.id.volume==self.identity.volume && handle.id.index==self.identity.index &&
             handle.id.size==self.identity.size && handle.id.times[4..]==self.identity.times[4..],CHANGED)?;
        if let Some(pid)=self.pid{
            need(Some(existing::probe(&self.path,pid)?)==self.birth,CHANGED)?;
        }else{no_peer(&self.path,0)?;}
        Ok(handle)
    }
}
impl Consent {
    pub fn discover(&mut self,init:&V){
        if self.initialized{return;}
        self.initialized=true;
        let c=&init["params"]["capabilities"];
        self.roots=c["roots"].is_object();
        self.form=c["elicitation"].as_object().is_some_and(|o|o.is_empty() || o.get("form").is_some_and(V::is_object));
    }
    pub fn idle(&self)->V {
        let p=snapshot();
        let option=if self.pending.is_some(){"pending"}else if self.declined||p.is_err(){"blocked"}
                   else if self.form{"form"}else{"chat"};
        let g=p.unwrap_or_default();
        let consent=if g.describe()["enabled"]==true && self.pending.is_none(){"granted"}else{option};
        json!({"mode":"idle","ready":false,"isolated":false,"paused":false,"pid":0,
            "status":if self.pending.is_some(){"等待对话授权"}else{"空闲"},
            "autoLaunch":g.describe(),"existingProjects":g.existing,"consent":consent,"projectConsent":option})
    }
    pub fn time_left(&self)->Option<Duration>{
        self.pending.as_ref().map(|q|TIME.saturating_sub(q.started.elapsed()))
    }
    pub fn cancel(&mut self,req:Option<&V>)->Vec<V>{
        let Some(q)=self.pending.as_ref() else{return vec![]};
        let cancelled=req.is_some_and(|v|v["method"]=="notifications/cancelled" && v.get("id").is_none()
            && v["params"]["requestId"]==q.request["id"]);
        let stop=req.is_some_and(|v|v["method"]=="tools/call" && v.get("id").is_some() &&
            v["params"]["name"]=="desktop_stop");
        let changed=self.roots && req.is_some_and(|v|v["method"]=="notifications/roots/list_changed");
        if !(cancelled||stop||changed||q.started.elapsed()>=TIME){return vec![];}
        let q=self.pending.take().unwrap();
        self.declined=true;
        let mut msgs=vec![json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":q.id}})];
        if !cancelled{msgs.push(invalid(&q.request,"确认已停止或超时，未授权，未启动。"));}
        msgs
    }
    fn ask(&mut self,mut q:Question)->Reply<Event>{
        let _checked=q.verify()?;
        let dir=resolve(&q.path,q.workspace.as_deref())?;
        projectable(&dir,&q.before)?;
        q._mutex=Some(project_mutex(&dir)?);
        let current=snapshot()?;
        if expected(&current,&q.path,q.pid){return Ok(Event::Run(q.request,q.birth));}
        need(current==q.before,CHANGED)?;
        q.id=format!("qc-{}{}",token()?,token()?);
        let action=match q.pid{Some(pid)=>format!("关联指定的已有窗口（PID {pid}）"),None=>"隔离启动".into()};
        let msg=format!("允许 QuietControl 今后在后台操作这个项目吗？\n项目目录：{dir}\n本次{action}：{}\n默认隔离启动，也可操作你明确指定的已有后台窗口控件。授权适用于当前 Windows 账户、子目录和新构建，可随时撤销。程序可以读写真实文件及联网。",q.path);
        let out=json!({"jsonrpc":"2.0","method":"elicitation/create","id":q.id,"params":{
            "message":msg,"requestedSchema":{"type":"object","properties":{}}}});
        q.root=Some(dir);
        q.started=Instant::now();
        self.pending=Some(q);
        Ok(Event::Send(out))
    }
    fn start(&mut self,v:&V)->Reply<Event>{
        need(self.pending.is_none(),"正在等待项目授权，未重复启动。")?;
        let (path,pid)=parse(&v["params"]["arguments"])?;
        let before=snapshot()?;
        if expected(&before,&path,pid){return Ok(Event::Run(v.clone(),None));}
        need(!self.declined,DENIED)?;
        let image=checked_image(&path)?;
        let birth=if let Some(id)=pid{Some(existing::probe(&path,id)?)}else{no_peer(&path,0)?;None};
        need(self.form,"尚未授权，未启动。请在对话中确认一次当前项目。")?;
        let q=Question{request:v.clone(),id:format!("qc-{}{}",token()?,token()?),started:Instant::now(),
            path,pid,birth,workspace:None,root:None,before,identity:image.id,_mutex:None};
        if self.roots{
            let out=json!({"jsonrpc":"2.0","id":q.id,"method":"roots/list"});
            self.pending=Some(q);
            return Ok(Event::Send(out));
        }
        self.ask(q)
    }
    fn resume(&mut self,v:&V,mut q:Question)->Reply<Event>{
        need(v["jsonrpc"]=="2.0" && v.get("error").is_none() && v["result"].is_object() &&
             q.started.elapsed()<TIME,DENIED)?;
        let r=&v["result"];
        let Some(root)=q.root.as_deref() else{
            q.workspace=Some(workspace(r,&q.path)?);
            return self.ask(q);
        };
        need(r["action"]=="accept" && r.get("content").is_none_or(|c|c.as_object().is_some_and(|m|m.is_empty()))
             && r.as_object().unwrap().keys().all(|k|matches!(k.as_str(),"action"|"content"|"_meta")),DENIED)?;
        let _image=q.verify()?;
        need(resolve(&q.path,q.workspace.as_deref())?==root,CHANGED)?;
        commit(&q.before,root,&q.path)?;
        Ok(Event::Run(q.request,q.birth))
    }
    pub fn route(&mut self,v:V,idle:bool)->Event{
        if v.get("method").is_none(){
            if !self.pending.as_ref().is_some_and(|q|v["id"]==q.id){return Event::None;}
            let q=self.pending.take().unwrap();
            let request=q.request.clone();
            return match self.resume(&v,q){
                Ok(event)=>event,
                Err(e)=>{self.declined=true;Event::Send(invalid(&request,&e))}
            };
        }
        if v.get("id").is_none(){return Event::None;}
        if v["method"]=="initialize"{self.discover(&v);}
        if idle && v["method"]=="tools/call" && v["params"]["name"]=="desktop_start"{
            return self.start(&v).unwrap_or_else(|e|Event::Send(invalid(&v,&e)));
        }
        Event::Run(v,None)
    }
}

#[cfg(test)] mod tests {
    use super::*;
    #[test]fn scopes(){
        let base=env::current_exe().unwrap().display().to_string()[..3].to_owned();
        let a=format!("{base}A");
        let b=format!("{base}B");
        let text=updated(&Grants::parse(&format!("v1:folder:{a}")).unwrap(),&b).unwrap();
        assert_eq!(text,format!("v3:projects\nL:{a}\nP:{b}"));
        let g=Grants::parse(&text).unwrap();
        assert!(!g.allows_existing(&format!("{a}\\q.exe")));
        assert!(g.allows_existing(&format!("{b}\\q.exe")));
        assert_eq!(updated(&Grants::parse("v1:local").unwrap(),&a).unwrap(),format!("v3:local\nP:{a}"));
        assert!(!presentable("a\u{200b}b"));
        assert!(decode_uri("file://host/C:/bad").is_none());
        assert!(decode_uri("file:///C:/app/%2e%2e/other").is_none());
        assert!(decode_uri("file:///C:/app/%5cbad").is_none());
    }
}
