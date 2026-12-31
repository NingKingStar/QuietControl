//! Windows project policy shared with DesktopLaunchPolicy.cs. Grants are
//! written only after a matching MCP client response, never a tool argument.
use super::*;
use std::{fs::File,io::{Seek,SeekFrom},os::windows::io::AsRawHandle,path::Path};

const MAX_GRANT:u64=65536;
const PROFILE:&str="没有有效的项目授权，未启动。";
const OUTSIDE:&str="程序不在已授权目录内，未启动。";
const INVALID:&str="需要本机固定磁盘上规范的完整路径。";
const UNSAFE:&str="无法确认实际路径，拒绝链接、别名或已变化的文件。";
const GUI:&str="只接受 Windows GUI .exe 程序，不接受附加参数。";
const QUERY:&str="无法核实同名进程，未启动。";
const STARTING:&str="已有启动任务或无法锁定启动流程，未启动。";
const BUSY:&str="已有同名程序运行或正在启动，已取消本次启动。";
const REPARSE:u32=0x400;
const DIRECTORY:u32=0x10;

#[repr(C)]
#[derive(Default)]
struct FileInfo {
    attrs:u32, times:[u32;6], volume:u32, size:[u32;2], links:u32, index:[u32;2],
}
#[repr(C)]
struct ProcessInfo {
    size:u32,usage:u32,pid:u32,heap:usize,module:u32,threads:u32,parent:u32,
    priority:i32,flags:u32,name:[u16;260],
}
#[link(name="kernel32")]
extern "system" {
    fn CompareStringOrdinal(a:*const u16,na:i32,b:*const u16,nb:i32,fold:i32)->i32;
    fn GetFullPathNameW(file:*const u16,n:u32,out:*mut u16,leaf:*mut *mut u16)->u32;
    fn GetDriveTypeW(root:*const u16)->u32;
    fn GetFileInformationByHandle(file:H,info:*mut FileInfo)->i32;
    fn GetFinalPathNameByHandleW(file:H,out:*mut u16,n:u32,flags:u32)->u32;
    fn QueryFullProcessImageNameW(process:H,flags:u32,out:*mut u16,n:*mut u32)->i32;
    fn CreateToolhelp32Snapshot(flags:u32,pid:u32)->H;
    fn Process32FirstW(snapshot:H,entry:*mut ProcessInfo)->i32;
    fn Process32NextW(snapshot:H,entry:*mut ProcessInfo)->i32;
    fn GetLastError()->u32;
    fn CreateMutexW(sa:H,owner:i32,name:*const u16)->H;
    fn ReleaseMutex(mutex:H)->i32;
}
struct Handle(H);
impl Drop for Handle {fn drop(&mut self){unsafe{CloseHandle(self.0);}}}
fn same(a:&[u16],b:&[u16])->bool{
    !a.is_empty() && a.len()==b.len() &&
        unsafe{CompareStringOrdinal(a.as_ptr(),a.len() as i32,b.as_ptr(),b.len() as i32,1)==2}
}
fn within(root:&str,file:&str)->bool{
    let mut prefix:Vec<_>=root.trim_end_matches('\\').encode_utf16().collect();
    prefix.push(b'\\' as u16);
    let head:Vec<_>=file.encode_utf16().take(prefix.len()).collect();
    same(&head,&prefix)
}
fn legal_component(name:&str)->bool{
    if name.is_empty() || name.ends_with(['.',' ']) {return false;}
    let stem=name.split('.').next().unwrap().trim_end().to_ascii_uppercase();
    !matches!(stem.as_str(),"AUX"|"CON"|"PRN"|"NUL"|"CONIN$"|"CONOUT$"|"CLOCK$") &&
        !["LPT","COM"].iter().any(|p|stem.strip_prefix(p).is_some_and(|s|
            s.chars().count()==1 && "0123456789¹²³".contains(s)))
}
fn absolute(raw:&str)->Result<String>{
    let bytes=raw.as_bytes();
    need(bytes.len()>=3 && raw.encode_utf16().count()<=259 && bytes[0].is_ascii_alphabetic() &&
        bytes[1]==b':' && matches!(bytes[2],b'\\'|b'/') && !raw[2..].contains([':', '*','?','"','<','>','|']) &&
        !raw.chars().any(|c|c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')),INVALID)?;
    let mut path=raw.replace('/',"\\");
    need(!path.ends_with("\\\\"),INVALID)?;
    if path.len()>3 && path.ends_with('\\'){path.pop();}
    need(path.len()==3 || path[3..].split('\\').all(legal_component),INVALID)?;
    let input=wide(&path);
    let mut full=[0u16;512];
    let n=unsafe{GetFullPathNameW(input.as_ptr(),512,full.as_mut_ptr(),null_mut())} as usize;
    need(n>0 && n<512 && same(&full[..n],&input[..input.len()-1]) &&
        unsafe{GetDriveTypeW(wide(&path[..3]).as_ptr())==3},INVALID)?;
    Ok(path)
}
pub fn candidate(raw:&str)->Result<String>{
    need(!raw.ends_with(['\\','/']),GUI)?;
    let file=absolute(raw)?;
    need(Path::new(&file).extension().is_some_and(|v|v.eq_ignore_ascii_case("exe")),GUI)?;
    Ok(file)
}

#[derive(Default,Debug,Clone,PartialEq,Eq)]
struct Grants {
    existing:Vec<String>,
    local:bool, folders:Vec<String>, multiple:bool,
}
impl Grants {
    fn parse(value:&str)->Result<Self>{
        let mut grant=Self::default();
        let s=value.strip_prefix('\u{feff}').unwrap_or(value);
        if s=="v1:local" {grant.local=true;}
        else if let Some(folder)=s.strip_prefix("v1:folder:"){grant.folders.push(absolute(folder)?);}
        else{
            let mut rows=s.split('\n');
            let header=rows.next().ok_or(PROFILE)?;
            let legacy=header=="v2:projects";
            grant.local=header=="v3:local";
            grant.multiple=!grant.local;
            need(legacy || grant.local || header=="v3:projects",PROFILE)?;
            let mut approved=false;
            for record in rows {
                let folder=if legacy {absolute(record)?}
                else if let Some(raw)=record.strip_prefix("P:"){
                    let p=absolute(raw)?;
                    need(p.len()>3,PROFILE)?;
                    approved=true;
                    grant.existing.push(p.clone());
                    p
                }else{absolute(record.strip_prefix("L:").ok_or(PROFILE)?)?};
                if !grant.local {grant.folders.push(folder);}
            }
            need(if legacy{!grant.folders.is_empty()}else{approved},PROFILE)?;
        }
        Ok(grant)
    }
    fn allows(&self,path:&str)->bool {
        self.local || self.folders.iter().any(|p|within(p,path))
    }
    fn project(&self,path:&str)->Option<&str>{
        self.existing.iter().filter(|p|within(p,path)).max_by_key(|p|p.len()).map(String::as_str)
    }
    fn allows_existing(&self,path:&str)->bool {
        self.project(path).is_some()
    }
    fn describe(&self)->V{
        let scope=if self.local {"local"} else if self.folders.is_empty() {"none"} else {"folder"};
        let mut v=json!({"enabled":scope!="none","scope":scope,"folder":self.folders.first()});
        if self.multiple {v["projects"]=json!(self.folders);}
        v
    }
}

// Open each directory as a directory entry. Hold it without delete sharing
// while resolving the next one. This also protects the policy's parents.
fn info(file:&File)->Result<FileInfo>{
    let mut value=FileInfo::default();
    need(unsafe{GetFileInformationByHandle(file.as_raw_handle() as H,&mut value)!=0},UNSAFE)?;
    Ok(value)
}
fn verify_path(file:&File,path:&str)->Result<FileInfo>{
    let id=info(file)?;
    need(id.attrs & (REPARSE|DIRECTORY)==0 && id.links==1,UNSAFE)?;
    let mut out=[0u16;512];
    let n=unsafe{GetFinalPathNameByHandleW(file.as_raw_handle() as H,out.as_mut_ptr(),512,0)} as usize;
    let expected:Vec<_>=format!("\\\\?\\{path}").encode_utf16().collect();
    need(n>0 && n<512 && same(&out[..n],&expected),UNSAFE)?;
    Ok(id)
}
struct Locked {file:File, _parents:Vec<File>, id:FileInfo}
impl Locked {
    fn open(path:&str)->Result<Self>{
        let mut parents=Vec::new();
        for (i,_) in path.match_indices('\\').filter(|(i,_)|*i>2){
            let dir=OpenOptions::new().access_mode(0x80).share_mode(3)
                .custom_flags(0x02200000) // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
                .open(&path[..i]).map_err(|_|UNSAFE)?;
            need(info(&dir)?.attrs & (REPARSE|DIRECTORY)==DIRECTORY,UNSAFE)?;
            parents.push(dir);
        }
        let file=OpenOptions::new().read(true).share_mode(1)
            .custom_flags(0x00200000).open(path).map_err(|_|UNSAFE)?;
        let id=verify_path(&file,path)?;
        Ok(Self{file,_parents:parents,id})
    }
    fn verify(&self,path:&str)->Result<()>{
        let now=Self::open(path)?;
        need(self.id.index==now.id.index && self.id.volume==now.id.volume,UNSAFE)
    }
}
// Keep the controller and its parent directories fixed while starting a session.
pub(super) fn lock_controller(path:&Path)->Result<impl Sized>{
    let raw=path.to_str().ok_or(UNSAFE)?;
    Locked::open(&candidate(raw.strip_prefix(r"\\?\").unwrap_or(raw))?)
}
fn policy()->Result<(Grants,Locked)>{
    let home=absolute(&env::var("LOCALAPPDATA").map_err(|_|PROFILE)?)?;
    let path=absolute(&format!("{}\\QuietControl\\auto-launch.txt",home.trim_end_matches('\\')))?;
    let mut locked=Locked::open(&path)?;
    let mut text=String::new();
    let bytes=(&mut locked.file).take(MAX_GRANT+1).read_to_string(&mut text).map_err(|_|PROFILE)?;
    need(bytes as u64<=MAX_GRANT,PROFILE)?;
    Ok((Grants::parse(&text)?,locked))
}
fn authorize(path:&str)->Result<Locked>{
    let (grants,lock)=policy().map_err(|_|PROFILE)?;
    need(grants.allows(path),OUTSIDE)?;
    Ok(lock)
}
pub fn permitted(path:&str)->bool{authorize(path).is_ok()}
#[path="consent.rs"] pub mod consent;
pub fn allows_existing(path:&str)->bool{
    policy().is_ok_and(|(g,_)|g.allows_existing(path))
}
fn gui(image:&mut File)->Result<()>{
    let mut dos=[0u8;64];
    image.read_exact(&mut dos).map_err(|_|GUI)?;
    let offset=u32::from_le_bytes(dos[60..64].try_into().unwrap());
    need(&dos[..2]==b"MZ" && offset>=64,GUI)?;
    image.seek(SeekFrom::Start(offset as u64)).map_err(|_|GUI)?;
    let mut pe=[0u8;94];
    image.read_exact(&mut pe).map_err(|_|GUI)?;
    let word=|i:usize|u16::from_le_bytes([pe[i],pe[i+1]]);
    need(&pe[..4]==b"PE\0\0" && word(20)>=70 && word(22)&0x2002==2 &&
        matches!(word(24),0x010b|0x020b) && word(92)==2,GUI)
}
fn no_peer(path:&str,except:u32)->Result<()>{
    let leaf:Vec<_>=path.rsplit('\\').next().ok_or(GUI)?.encode_utf16().collect();
    unsafe{
        let raw=CreateToolhelp32Snapshot(2,0);
        need(raw!=-1 && raw!=0,QUERY)?;
        let handle=Handle(raw);
        let mut e:ProcessInfo=std::mem::zeroed();
        e.size=std::mem::size_of::<ProcessInfo>() as u32;
        need(e.size==568 && Process32FirstW(handle.0,&mut e)!=0,QUERY)?;
        loop{
            let len=e.name.iter().position(|&c|c==0).ok_or(QUERY)?;
            need(e.pid==except || !same(&e.name[..len],&leaf),BUSY)?;
            if Process32NextW(handle.0,&mut e)==0{
                return need(GetLastError()==18,QUERY); // ERROR_NO_MORE_FILES
            }
        }
    }
}
struct LaunchMutex(Handle);
impl LaunchMutex {
    fn acquire()->Result<Self>{
        let name=wide("Local\\QuietControl.RustPilot.Launch");
        let raw=unsafe{CreateMutexW(0,0,name.as_ptr())};
        need(raw!=0,STARTING)?;
        let mutex=Handle(raw);
        need(matches!(unsafe{WaitForSingleObject(raw,600)},0|0x80),STARTING)?;
        Ok(Self(mutex))
    }
}
impl Drop for LaunchMutex {fn drop(&mut self){unsafe{ReleaseMutex(self.0.0);}}}

fn checked_image(path:&str)->Result<Locked>{
    let mut image=Locked::open(path)?;
    gui(&mut image.file)?;
    Ok(image)
}
pub fn verify_existing(process:H,path:&str)->Result<()>{
    let file=checked_image(path)?;
    let mut actual=[0u16;512];
    let mut n=512;
    let requested:Vec<_>=path.encode_utf16().collect();
    need(unsafe{QueryFullProcessImageNameW(process,0,actual.as_mut_ptr(),&mut n)!=0}
        && n<512 && same(&actual[..n as usize],&requested),UNSAFE)?;
    file.verify(path)
}
pub(super) fn project_helper(project:&str,process:H)->bool{
    let mut actual=[0u16;512];
    let mut n=512;
    if unsafe{QueryFullProcessImageNameW(process,0,actual.as_mut_ptr(),&mut n)}==0 || n>=512 {return false;}
    let Ok(path)=String::from_utf16(&actual[..n as usize]) else{return false;};
    let Ok(path)=candidate(&path) else{return false;};
    let Ok((grants,_lock))=policy() else{return false;};
    grants.project(&path)==Some(project) && verify_existing(process,&path).is_ok()
}
fn verify_child(path:&str,image:&Locked,child:&Child)->Result<()>{
    let mut actual=[0u16;512];
    let mut n=512;
    let requested:Vec<_>=path.encode_utf16().collect();
    need(unsafe{QueryFullProcessImageNameW(child.process,0,actual.as_mut_ptr(),&mut n)!=0}
        && n<512 && same(&actual[..n as usize],&requested),UNSAFE)?;
    image.verify(path)?;
    no_peer(path,child.pid)
}

struct Companion { pid:u32, path:String, process:ProcHandle }
pub struct Workspace {
    project:String,
    key:String,
    companions:Vec<Companion>,
}
impl Workspace {
    fn current(&self,g:&Grants,main:&str)->bool{
        g.project(main)==Some(&self.project) && self.companions.iter().all(|c|
            g.project(&c.path)==Some(&self.project))
    }
    // Retain handles so a recycled PID never becomes a member. The job, owned
    // by the original Session, remains the lifetime boundary for all children.
    pub fn retire_exited(&mut self){
        self.companions.retain(|c|unsafe{WaitForSingleObject(c.process.0,0)}!=0);
    }
    pub fn permitted(&self,main:&str)->bool{
        policy().is_ok_and(|(g,_)|self.current(&g,main))
    }
    pub fn describe(&self,state:&mut V){
        state["workspace"]=json!(self.key);
        if !self.companions.is_empty(){
            state["companions"]=V::Array(self.companions.iter()
                .map(|c|json!({"pid":c.pid,"path":c.path})).collect());
        }
    }
    pub fn add(&mut self,s:&Session,main:&str,key:&str,raw:&str)->Result<u32>{
        need(key==self.key && s.helpers.is_some(),"工作区已变化，请核对 desktop_status")?;
        let path=candidate(raw)?;
        let (grants,_policy)=policy().map_err(|_|PROFILE)?;
        need(self.current(&grants,main) && grants.project(&path)==Some(&self.project),
             "只能追加同一已授权项目中的程序，未启动。")?;
        let image=checked_image(&path)?;
        let _gate=LaunchMutex::acquire()?;
        no_peer(&path,0)?;
        s.check()?;
        let child=s.start_locked(Path::new(&path),&image.file,false,|child|{
            verify_child(&path,&image,child)?;
            s.check()
        })?;
        self.companions.push(Companion{pid:child.pid,path,process:ProcHandle(child.process)});
        Ok(child.pid)
    }
}

pub fn launch(raw:&str)->Result<(Session,Option<Workspace>)>{
    let path=candidate(raw)?;
    let (grants,_policy)=policy().map_err(|_|PROFILE)?;
    need(grants.allows(&path),OUTSIDE)?;
    let image=checked_image(&path)?;
    let _gate=LaunchMutex::acquire()?;
    no_peer(&path,0)?;
    // Only an explicit project grant can create a multi-application desktop.
    let workspace=match grants.project(&path){
        Some(project)=>Some(Workspace{project:project.to_owned(),
            key:token().map_err(|_|"workspace token")?,companions:Vec::new()}),
        None=>None,
    };
    let helpers=workspace.as_ref().map(|w|(w.project.clone(),project_helper as fn(&str,H)->bool));
    let session=Session::spawn_locked(Path::new(&path),&image.file,false,helpers,
        |child|verify_child(&path,&image,child))?;
    Ok((session,workspace))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn root()->String{env::current_exe().unwrap().to_str().unwrap()[..3].to_owned()}
    #[test]
    fn local_grants() {
        let a=format!("{}Project\\音乐 A",root());
        let b=format!("{}Code",root());
        let exe=format!("{a}\\build\\Comp.exe");
        for text in ["v1:local".to_string(),format!("v1:folder:{a}"),format!("v2:projects\n{b}\n{a}"),
            format!("v3:projects\nP:{b}\nL:{a}"),format!("v3:projects\nP:{a}"),format!("v3:local\nP:{b}")] {
            let p=Grants::parse(&text).unwrap();
            assert!(p.allows(&exe.to_ascii_lowercase()));
            assert_eq!(p.allows(&format!("{a}2\\Comp.exe")),p.local);
            assert_eq!(p.allows(&a),p.local);
        }
    }
    #[test]
    fn project_scope_is_explicit_and_most_specific(){
        let a=format!("{}Code",root());
        let b=format!("{a}\\Nested");
        let file=format!("{b}\\bin\\Tool.exe");
        for p in [format!("v3:projects\nP:{a}\nP:{b}"),format!("v3:local\nP:{b}\nP:{a}")]{
            let grants=Grants::parse(&p).unwrap();
            assert_eq!(grants.project(&file),Some(b.as_str()));
            assert_eq!(grants.project(&format!("{a}\\Nested2\\Tool.exe")),Some(a.as_str()));
        }
        for p in ["v1:local".into(),format!("v2:projects\n{a}"),format!("v3:projects\nL:{a}\nP:{a}2")]{
            let grants=Grants::parse(&p).unwrap();
            assert!(grants.allows(&file) && grants.project(&file).is_none());
        }
    }
    #[test]
    fn bad_grants_are_disabled_in_full() {
        let a=format!("{}Test",root());
        for s in [String::new(),"v1:local\n".into(),format!("v2:projects\n{a}\n"),
            format!("v3:projects\nP:{a}\nL:bad"),format!("v3:projects\nL:{a}"),format!("v3:local\nP:{}",root()),
            format!("v3:projects\nP:{a}\r\nP:{a}"),format!("v3:projects\nP:{a}\nX:{a}")] {
            assert!(Grants::parse(&s).is_err());
        }
    }
    #[test]
    fn invalid_images() {
        for s in ["app.exe","C:test.exe",r"\\localhost\share\x.exe",r"\\?\C:\foo.exe","C:/a/../foo.exe",
            "C:/a/./foo.exe","C:/foo.exe/","C:/a//foo.exe","C:/foo.exe:a.exe","C:/A./foo.exe",
            "C:/A /foo.exe","C:/x.exe -arg","C:/x.cmd","C:/AUX.exe","C:/x\0.exe","C:/x\u{202e}.exe"] {
            assert!(candidate(s).is_err(),"{s}");
        }
    }
    #[test]
    fn win_abi() {
        assert_eq!(std::mem::size_of::<ProcessInfo>(),568);
        assert_eq!(std::mem::size_of::<FileInfo>(),52);
    }
}
