//! Read-only DWM viewer. The interactive desktop may only be a destination
//! on explicit --watch. No frame sampling or recording on the live path.
#[path="scenery.rs"] mod scenery;
#[derive(Clone,Copy,PartialEq,Eq)]
pub enum Mode { Fixture, Private, Bench, Live, Capture }
impl Mode {
    fn workspace(self)->bool{matches!(self,Self::Live|Self::Private|Self::Bench)}
    fn private(self)->bool{self!=Self::Live}
}
use std::{env, fs::{File,OpenOptions}, io::Write, ptr::{null,null_mut},
          sync::mpsc::{self,Receiver,Sender}, thread, time::Duration};

type H=isize;
type Reply<T>=Result<T,String>;
const WIDTH:i32=960;
const HEIGHT:i32=540;

#[repr(C)]
#[derive(Clone,Copy,Debug,Default,PartialEq,Eq)]
struct Rect { left:i32, top:i32, right:i32, bottom:i32 }
#[repr(C)]
#[derive(Default)]
struct Point { x:i32, y:i32 }
#[repr(C)]
#[derive(Default)]
struct BitmapInfo {
    size:u32, width:i32, height:i32, planes:u16, bpp:u16,
    compression:u32, bytes:u32, dx:i32, dy:i32, used:u32, important:u32, color:u32,
}
#[repr(C)]
struct Props { flags:u32, dest:Rect, source:Rect, opacity:u8, visible:i32, client:i32 }
#[repr(C)]
#[derive(Default)]
pub(crate) struct Message { hwnd:H, id:u32, wp:usize, lp:H, time:u32, pos:Point, private:u32 }
#[repr(C)]
struct Paint { dc:H, erase:i32, rect:Rect, restore:i32, update:i32, reserved:[u8;32] }
#[repr(C)]
struct Class {
    style:u32, proc:unsafe extern "system" fn(H,u32,usize,H)->H,
    class_extra:i32, window_extra:i32, module:H, icon:H, cursor:H, brush:H,
    menu:*const u16, name:*const u16,
}

#[link(name="kernel32")]
extern "system" {
    fn GetModuleHandleW(name:*const u16)->H;
    fn LoadLibraryExW(name:*const u16,file:H,flags:u32)->H;
    fn GetProcAddress(dll:H,name:*const u8)->*const ();
    fn FreeLibrary(dll:H)->i32;
    fn GetCurrentThreadId()->u32;
    fn CreateEventW(sa:H,manual:i32,state:i32,name:*const u16)->H;
    fn SetEvent(event:H)->i32;
    fn CloseHandle(h:H)->i32;
}
#[link(name="ole32")]
extern "system" {fn CoCreateGuid(id:*mut u128)->i32;}
#[link(name="user32")]
extern "system" {
    fn CreateDesktopW(name:*const u16,device:*const u16,mode:*mut u8,flags:u32,access:u32,sa:H)->H;
    fn SetThreadDesktop(h:H)->i32;
    fn GetThreadDesktop(id:u32)->H;
    fn CloseDesktop(h:H)->i32;
    fn GetUserObjectInformationW(h:H,index:i32,data:*mut u8,size:u32,used:*mut u32)->i32;
    fn RegisterClassW(c:*const Class)->u16;
    fn UnregisterClassW(c:*const u16,module:H)->i32;
    fn CreateWindowExW(ex:u32,cls:*const u16,title:*const u16,style:u32,x:i32,y:i32,
                       width:i32,height:i32,owner:H,menu:H,module:H,param:H)->H;
    fn ShowWindow(h:H,mode:i32)->i32;
    fn UpdateWindow(h:H)->i32;
    fn DestroyWindow(h:H)->i32;
    fn BeginPaint(h:H,paint:*mut Paint)->H;
    fn EndPaint(h:H,paint:*const Paint)->i32;
    fn FillRect(dc:H,rect:*const Rect,brush:H)->i32;
    fn DefWindowProcW(h:H,id:u32,w:usize,l:H)->H;
    fn PeekMessageW(msg:*mut Message,h:H,first:u32,last:u32,remove:u32)->i32;
    fn DispatchMessageW(msg:*const Message)->H;
    fn MsgWaitForMultipleObjectsEx(count:u32,events:*const H,ms:u32,mask:u32,flags:u32)->u32;
    fn GetWindowThreadProcessId(h:H,pid:*mut u32)->u32;
    fn GetWindowLongW(h:H,index:i32)->i32;
    fn GetClassNameW(h:H,text:*mut u16,length:i32)->i32;
    fn GetAncestor(h:H,kind:u32)->H;
    fn IsWindowVisible(h:H)->i32;
    fn IsWindowEnabled(h:H)->i32;
    fn IsIconic(h:H)->i32;
    fn EnumDesktopWindows(desk:H,callback:unsafe extern "system" fn(H,H)->i32,data:H)->i32;
    fn GetClientRect(h:H,rect:*mut Rect)->i32;
    fn ClientToScreen(h:H,p:*mut Point)->i32;
    fn GetWindowRect(h:H,rect:*mut Rect)->i32;
    fn SetWindowPos(h:H,after:H,x:i32,y:i32,cx:i32,cy:i32,flags:u32)->i32;
    fn GetSystemMetrics(index:i32)->i32;
    fn AdjustWindowRectEx(rect:*mut Rect,style:u32,menu:i32,ex:u32)->i32;
    fn IsWindow(h:H)->i32;
    fn SetTimer(h:H,id:usize,ms:u32,callback:H)->usize;
    fn SendMessageW(h:H,id:u32,wp:usize,lp:H)->H;
    fn LoadCursorW(module:H,name:*const u16)->H;
    fn PrintWindow(h:H,dc:H,flags:u32)->i32;
}
#[link(name="gdi32")]
extern "system" {
    fn GetStockObject(id:i32)->H;
    fn SetDCBrushColor(dc:H,color:u32)->u32;
    fn CreateCompatibleDC(dc:H)->H;
    fn CreateDIBSection(dc:H,info:*const BitmapInfo,usage:u32,bits:*mut *mut u8,section:H,offset:u32)->H;
    fn DeleteObject(h:H)->i32;
    fn DeleteDC(dc:H)->i32;
    fn SelectObject(dc:H,obj:H)->H;
    fn GdiFlush()->i32;
}

fn wide(s:&str)->Vec<u16> {s.encode_utf16().chain([0]).collect()}
fn require(ok:bool,reason:&str)->Reply<()> {if ok {Ok(())} else {Err(reason.into())}}
fn current()->H { unsafe { GetThreadDesktop(GetCurrentThreadId()) } }
fn identity(h:H)->Reply<String> {
    let (mut input,mut used)=(1u32,0);
    let mut name=[0u16;80];
    unsafe {
        require(h!=0 && GetUserObjectInformationW(h,6,(&mut input as *mut u32).cast(),4,&mut used)!=0 &&
            input==0 && used==4 && GetUserObjectInformationW(h,2,name.as_mut_ptr().cast(),160,&mut used)!=0 &&
            (2..=160).contains(&used) && used%2==0 && name[used as usize/2-1]==0,"viewer: unsafe desktop")?;
    }
    let s=String::from_utf16(&name[..used as usize/2-1]).map_err(|_|"viewer: desktop name")?;
    let id=s.strip_prefix("QuietControl-").ok_or("viewer: unknown desktop")?;
    require(id.len()==32 && id.bytes().all(|b|b.is_ascii_hexdigit()),"viewer: invalid identity")?;
    Ok(s)
}

// Dynamic imports allow the project's standalone Rust toolchain to link this
// module without redistributing import libraries. Load only from System32.
struct Library(H);
impl Drop for Library {fn drop(&mut self){unsafe{FreeLibrary(self.0);}}}
type Unlink=unsafe extern "system" fn(H)->i32;
struct Dwm {
    link:unsafe extern "system" fn(H,H,*mut H)->i32,
    unlink:Unlink,
    update:unsafe extern "system" fn(H,*const Props)->i32,
    query:unsafe extern "system" fn(H,*mut Point)->i32,
    attribute:unsafe extern "system" fn(H,u32,*mut i32,u32)->i32,
    flush:unsafe extern "system" fn()->i32,
    _dll:Library,
}
impl Dwm {
    fn new()->Reply<Self>{
        let dll=Library(unsafe{LoadLibraryExW(wide("dwmapi.dll").as_ptr(),0,0x800)});
        require(dll.0!=0,"viewer: DWM unavailable")?;
        macro_rules! get {
            ($name:ident)=>{{
                let p=GetProcAddress(dll.0,concat!(stringify!($name),"\0").as_ptr());
                require(!p.is_null(),concat!("viewer: missing ",stringify!($name)))?;
                std::mem::transmute(p)
            }}
        }
        unsafe {Ok(Self{
            link:get!(DwmRegisterThumbnail), unlink:get!(DwmUnregisterThumbnail),
            update:get!(DwmUpdateThumbnailProperties), query:get!(DwmQueryThumbnailSourceSize),
            attribute:get!(DwmGetWindowAttribute), flush:get!(DwmFlush), _dll:dll,
        })}
    }
}

#[derive(PartialEq,Eq,Clone,Copy,Debug)]
struct Client { hwnd:H, pid:u32, tid:u32, bounds:Rect }
struct Source { desk:H, name:String, pids:Vec<u32>, handles:Vec<H> }
struct Found<'a> { list:&'a [H], seen:Vec<H> }
unsafe extern "system" fn collect(h:H,p:H)->i32 {
    let found=&mut *(p as *mut Found);
    if found.list.contains(&h) {found.seen.push(h);}
    1
}
impl Source {
    fn from_worker(desk:H,windows:Vec<(H,u32)>)->Reply<Self>{
        let name=identity(desk)?;
        require(identity(current())?==name && windows.iter().all(|&(_,p)|p>0 && p!=std::process::id()) &&
                (1..=64).contains(&windows.len()),"viewer: invalid source")?;
        let (handles,pids)=windows.into_iter().unzip();
        let source=Self{desk,name,pids,handles};
        source.enumerated()?;
        Ok(source)
    }
    fn enumerated(&self)->Reply<()> {
        let mut found=Found{list:&self.handles,seen:Vec::new()};
        require(identity(self.desk)?==self.name && unsafe{
            EnumDesktopWindows(self.desk,collect,(&mut found as *mut Found) as H)!=0
        } && found.seen==self.handles,"viewer: source order or identity changed")
    }
    fn clients(&self,dwm:&Dwm,workspace:bool)->Reply<Vec<Client>> {
        self.enumerated()?;
        let mut clients=Vec::new();
        for (&h,&expected) in self.handles.iter().zip(&self.pids){
            let (mut pid,mut cloak)=(0,1);
            let mut r=Rect::default();
            let mut p=Point::default();
            let mut class=[0u16;128];
            unsafe {
                let tid=GetWindowThreadProcessId(h,&mut pid);
                require(tid!=0 && pid==expected && IsWindowVisible(h)!=0 &&
                        GetAncestor(h,2)==h && GetWindowLongW(h,-16)&0x40000000==0,
                        "viewer: unexpected window")?;
                // The desktop scene retains a disabled owner underneath its dialog.
                if IsIconic(h)!=0 || (!workspace && (IsWindowEnabled(h)==0 ||
                    GetWindowLongW(h,-20)&0x08000080==0x08000080)) {continue;}
                let n=GetClassNameW(h,class.as_mut_ptr(),128);
                require((1..127).contains(&n),"viewer: unknown class")?;
                if matches!(String::from_utf16_lossy(&class[..n as usize]).as_str(),
                    "UAC Input Indicator"|"UAC_InputIndicatorOverlayWnd"|"Shell_InputSwitchTopLevelWindow"){continue;}
                require((dwm.attribute)(h,14,&mut cloak,4)==0,"viewer: visibility check")?;
                if cloak!=0 {continue;}
                require(GetClientRect(h,&mut r)!=0 && r.left==0 && r.top==0 &&
                    (0..32768).contains(&r.right) && (0..32768).contains(&r.bottom) &&
                    GetWindowThreadProcessId(h,&mut pid)==tid && pid==expected,"viewer: source changed")?;
                // An application may briefly create a visible 0x0 utility window.
                // Keep the other layers live. A single-client capture still fails closed.
                if workspace && (r.right==0 || r.bottom==0){continue;}
                require(r.right>0 && r.bottom>0 && ClientToScreen(h,&mut p)!=0 &&
                    p.x.unsigned_abs()<1_000_000 && p.y.unsigned_abs()<1_000_000 &&
                    GetWindowThreadProcessId(h,&mut pid)==tid && pid==expected,"viewer: source changed")?;
                let mut bounds=Rect{left:p.x,top:p.y,right:p.x+r.right,bottom:p.y+r.bottom};
                if workspace {
                    require(GetWindowRect(h,&mut bounds)!=0 && [bounds.left,bounds.top,bounds.right,bounds.bottom]
                        .iter().all(|v|v.unsigned_abs()<1_000_000) &&
                        (1..32768).contains(&(bounds.right-bounds.left)) &&
                        (1..32768).contains(&(bounds.bottom-bounds.top)), "viewer: frame")?;
                }
                clients.push(Client{hwnd:h,pid,tid,bounds});
            }
        }
        require((workspace || !clients.is_empty()) && identity(self.desk)?==self.name,"viewer: no suitable client")?;
        Ok(clients)
    }
}

fn layout(windows:&[Client],area:Rect,desktop:Option<Rect>)->Reply<Vec<Rect>> {
    let mut canvas=desktop.or_else(||windows.first().map(|c|c.bounds)).ok_or("viewer: empty canvas")?;
    for client in windows {
        let r=client.bounds;
        canvas.left=canvas.left.min(r.left); canvas.top=canvas.top.min(r.top);
        canvas.right=canvas.right.max(r.right); canvas.bottom=canvas.bottom.max(r.bottom);
    }
    let w=(canvas.right-canvas.left) as f64;
    let h=(canvas.bottom-canvas.top) as f64;
    let (cw,ch)=(area.right,area.bottom);
    require(cw>0 && ch>0 && w>0. && h>0.,"viewer: empty area")?;
    let scale=(cw as f64/w).min(ch as f64/h);
    let x=|v| ((cw as f64-w*scale)*0.5+(v-canvas.left) as f64*scale).round() as i32;
    let y=|v| ((ch as f64-h*scale)*0.5+(v-canvas.top) as f64*scale).round() as i32;
    windows.iter().map(|client|{
        let r=client.bounds;
        let left=x(r.left).clamp(0,cw-1);
        let top=y(r.top).clamp(0,ch-1);
        let mapped=Rect{left,top,right:x(r.right).clamp(left+1,cw),bottom:y(r.bottom).clamp(top+1,ch)};
        require(mapped.left>=0 && mapped.right<=cw && mapped.left<mapped.right &&
            mapped.top>=0 && mapped.bottom<=ch && mapped.top<mapped.bottom,"viewer: invalid placement")?;
        Ok(mapped)
    }).collect()
}

unsafe extern "system" fn paint(h:H,id:u32,w:usize,l:H)->H {
    if id!=15 {return DefWindowProcW(h,id,w,l);}
    let mut p:Paint=std::mem::zeroed();
    let dc=BeginPaint(h,&mut p);
    let brush=GetStockObject(18);
    if dc!=0 && brush!=0 {
        for y in p.rect.top.max(0)..p.rect.bottom.min(HEIGHT) {
            let k=y as u32*76/HEIGHT as u32;
            let blue=if y>=HEIGHT-24 {0x43200c}
                else {(16+k/2)|((58+k)<<8)|((126+k)<<16)};
            SetDCBrushColor(dc,blue);
            FillRect(dc,&Rect{left:0,top:y,right:WIDTH,bottom:y+1},brush);
        }
    }
    EndPaint(h,&p);
    0
}
unsafe extern "system" fn workspace(h:H,id:u32,w:usize,l:H)->H {
    match id {
        0x21=>3, // MA_NOACTIVATE. No forwarded mouse, key or text messages.
        0x14=>1, // The entire background is painted in WM_PAINT.
        0x112 if w&0xfff0==0xf020=>{ShowWindow(h,7);0} // SC_MINIMIZE -> SW_SHOWMINNOACTIVE
        0x112 if w&0xfff0==0xf120 && IsIconic(h)!=0=>{ShowWindow(h,4);0}
        0x113=>{scenery::refresh(h);0}
        15=>{
            let mut p:Paint=std::mem::zeroed();
            let dc=BeginPaint(h,&mut p);
            scenery::draw(h,dc,p.rect);
            EndPaint(h,&p);
            0
        }
        _=>DefWindowProcW(h,id,w,l),
    }
}
unsafe extern "system" fn uniform(h:H,id:u32,w:usize,l:H)->H {
    if id!=15{return DefWindowProcW(h,id,w,l);}
    let mut p:Paint=std::mem::zeroed();
    let dc=BeginPaint(h,&mut p);
    if dc!=0{FillRect(dc,&p.rect,GetStockObject(4));}
    EndPaint(h,&p);
    0
}
struct Window { handle:H, module:H, class:Vec<u16>, name:String, mode:Mode, desk:H }
impl Window {
    fn create(desk:H,name:String,mode:Mode)->Reply<Self>{
        if mode.private(){
            require(identity(desk)?==name && (current()==desk || unsafe{SetThreadDesktop(desk)!=0}) &&
                    identity(current())?==name,"viewer: cannot bind")?;
        }else{
            require(super::is_input(current(),1) && current()==desk,"viewer: no interactive destination")?;
        }
        unsafe {
            let class=wide(&format!("QCViewer-{name}"));
            let module=GetModuleHandleW(null());
            let cls=Class{style:if mode.workspace(){3}else{0},
                proc:if mode.workspace(){workspace}else if mode==Mode::Capture{uniform}else{paint},class_extra:0,window_extra:0,module,icon:0,
                cursor:LoadCursorW(0,32512 as *const u16),brush:0,menu:null(),name:class.as_ptr()};
            require(module!=0 && RegisterClassW(&cls)!=0,"viewer: register")?;
            let (style,ex)=if mode.workspace(){(0x00cf0000,0x08040000)}else{(0x80000000,0x08000080)};
            let mut r=Rect{right:WIDTH,bottom:HEIGHT,..Default::default()};
            if !mode.private(){
                r.right=WIDTH.min(GetSystemMetrics(0)*3/4).max(320);
                r.bottom=(r.right*9/16).min(GetSystemMetrics(1)*3/4).max(200);
            }
            require(AdjustWindowRectEx(&mut r,style,0,ex)!=0,"viewer: frame")?;
            let handle=CreateWindowExW(ex,class.as_ptr(),wide("QuietControl").as_ptr(),style,
                30,38,r.right-r.left,r.bottom-r.top,0,0,module,0);
            let win=Self{handle,module,class,name,mode,desk};
            require(handle!=0,"viewer: create")?;
            ShowWindow(handle,4);
            UpdateWindow(handle);
            if mode.workspace(){SetTimer(handle,1,15000,0);}
            win.check()?;
            Ok(win)
        }
    }
    fn check(&self)->Reply<()> {
        if self.mode.private(){
            require(identity(current())?==self.name,"viewer: lost isolated destination")?;
        }else{
            require(current()==self.desk && super::is_input(self.desk,1),"viewer: destination unavailable")?;
        }
        let mut pid=0;
        unsafe {
            require(GetWindowThreadProcessId(self.handle,&mut pid)==GetCurrentThreadId()
                && pid==std::process::id() && IsWindowVisible(self.handle)!=0 &&
                GetWindowLongW(self.handle,-20)&0x08000000!=0,"viewer: destination closed")
        }
    }
    fn area(&self)->Reply<Rect>{
        let mut r=Rect::default();
        require(unsafe{GetClientRect(self.handle,&mut r)!=0} && r.right>0 && r.bottom>0,"viewer: dimensions")?;
        Ok(r)
    }
}
impl Drop for Window {
    fn drop(&mut self){unsafe{
        if self.handle!=0 {DestroyWindow(self.handle);}
        UnregisterClassW(self.class.as_ptr(),self.module);
    }}
}

// Test-only pixel probe. PrintWindow targets this thread's own verified,
// non-input destination client. No source capture or pixel stream is involved.
struct TestPixels {
    output:File, idle:Vec<u32>, previous:Vec<u32>, when:std::time::Instant, cycled:bool, minimized:bool
}
impl TestPixels {
    fn new(win:&Window)->Reply<Self>{
        let path=env::current_exe().map_err(|e|e.to_string())?
            .with_file_name(format!("viewer-{}.jsonl",std::process::id()));
        let output=OpenOptions::new().create_new(true).write(true).open(path).map_err(|e|e.to_string())?;
        let mut this=Self{output,idle:Vec::new(),previous:Vec::new(),when:std::time::Instant::now(),cycled:false,minimized:false};
        this.idle=Self::capture(win)?;
        require(this.idle.iter().filter(|&&v|v&0xffffff!=0).count()>this.idle.len()/2 &&
            this.idle[WIDTH as usize*25]!=this.idle[WIDTH as usize*400],"viewer: blank wallpaper")?;
        this.record("initial",0,0)?;
        Ok(this)
    }
    fn capture(win:&Window)->Reply<Vec<u32>>{
        win.check()?;
        let r=win.area()?;
        require(win.mode.private() && r.right==WIDTH && r.bottom==HEIGHT,"viewer: test target must be private")?;
        let mut pixels=Vec::new();
        unsafe {
            let dc=CreateCompatibleDC(0);
            require(dc!=0,"viewer: test DC")?;
            let mut raw=null_mut();
            let info=BitmapInfo{size:40,width:WIDTH,height:-HEIGHT,planes:1,bpp:32,..Default::default()};
            let bitmap=CreateDIBSection(dc,&info,0,&mut raw,0,0);
            if bitmap!=0 && !raw.is_null() {
                let old=SelectObject(dc,bitmap);
                if old!=0 && old!= -1 {
                    let n=(WIDTH*HEIGHT) as usize;
                    raw.write_bytes(0,n*4);
                    let ok=PrintWindow(win.handle,dc,3)!=0 && GdiFlush()!=0;
                    if SelectObject(dc,old)==bitmap && ok {
                        pixels.extend(std::slice::from_raw_parts(raw.cast::<u32>(),n)
                            .iter().map(|&v|v&0xffffff));
                    }
                }
            }
            DeleteDC(dc);
            if bitmap!=0 {DeleteObject(bitmap);}
        }
        win.check()?;
        require(!pixels.is_empty(),"viewer: could not verify pixels")?;
        Ok(pixels)
    }
    fn record(&mut self,phase:&str,layers:usize,changed:usize)->Reply<()> {
        writeln!(self.output,r#"{{"phase":"{phase}","layers":{layers},"changed":{changed},"pixels":{}}}"#,
            self.idle.len()).map_err(|e|e.to_string())
    }
    // Diagnostic mode only. Trigger the native minimize/restore sequence on
    // our own private window and check for fresh source pixels while the
    // caller is idle. Live never constructs this type.
    fn idle_check(&mut self,win:&Window,layers:usize)->Reply<()>{
        if win.mode!=Mode::Private || self.when.elapsed()<Duration::from_millis(650) || layers==0 {
            return Ok(());
        }
        win.check()?;
        if !self.cycled && layers>=2{
            self.cycled=true;
            unsafe{
                SendMessageW(win.handle,0x112,0xf020,0);
                require(IsIconic(win.handle)!=0,"viewer: minimize")?;
                self.minimized=true;
            }
            return self.record("minimized",layers,0);
        }
        let data=Self::capture(win)?;
        let body=(WIDTH*(HEIGHT-scenery::bar(HEIGHT))) as usize;
        let changed=data[..body].iter().zip(&self.previous).filter(|(a,b)|a!=b).count();
        let live=data[..body].iter().zip(&self.idle).filter(|(a,b)|a!=b).count();
        require(live>1000,"viewer: scene vanished")?;
        self.previous=data;
        self.when=std::time::Instant::now();
        self.record("idle-live",layers,changed)
    }
    fn verify(&mut self,win:&Window,dwm:&Dwm,layers:usize)->Reply<()> {
        let mut changed=0;
        for _ in 0..10 {
            unsafe{(dwm.flush)();}
            thread::sleep(Duration::from_millis(35));
            let data=Self::capture(win)?;
            // A black or solid substitute can differ from every wallpaper
            // pixel. Demand content within the changed area too.
            let mut first=None;
            let mut different=0;
            changed=0;
            let pixels=if win.mode.workspace(){(WIDTH*(HEIGHT-scenery::bar(HEIGHT))) as usize}else{data.len()};
            for (&actual,&idle) in data[..pixels].iter().zip(&self.idle) {
                if actual==idle { continue; }
                changed+=1;
                if actual!=*first.get_or_insert(actual) {different+=1;}
            }
            if (layers==0 && changed==0) || (layers!=0 && changed>1000 && different>100) {
                if win.mode==Mode::Private {
                    self.previous=data;
                    self.when=std::time::Instant::now();
                }
                return self.record(if layers==0 {"clear"} else {"live"},layers,changed);
            }
        }
        self.record("invalid",layers,changed)?;
        Err("viewer: missing live pixels or stale image".into())
    }
}

struct Thumbnail { id:H, release:Unlink }
impl Drop for Thumbnail {fn drop(&mut self){unsafe{(self.release)(self.id);}}}
struct Display {
    // Drop the thumbnails before the destination HWND or the DLL.
    layers:Vec<Thumbnail>, clients:Vec<Client>, area:Rect, check:Option<TestPixels>, win:Window, dwm:Dwm,
}
impl Display {
    fn new(desk:H,name:String,mode:Mode)->Reply<Self>{
        let win=Window::create(desk,name,mode)?;
        let dwm=Dwm::new()?;
        let check=if mode==Mode::Private || (mode==Mode::Fixture && env::var("QC_VIEWER_TEST").as_deref()==Ok("1")) {
            unsafe{(dwm.flush)();}
            Some(TestPixels::new(&win)?)
        } else {None};
        Ok(Self{layers:vec![],clients:vec![],area:Rect::default(),check,win,dwm})
    }
    fn clear(&mut self)->Reply<()> {
        let linked=!self.layers.is_empty();
        self.layers.clear();
        self.clients.clear();
        if linked {
            if self.win.mode.workspace(){scenery::set_icons(self.win.handle,&[]);}
            if let Some(test)=&mut self.check {test.verify(&self.win,&self.dwm,0)?;}
        }
        Ok(())
    }
    fn link(&mut self,s:&Source)->Reply<()> {
        self.win.check()?;
        require(s.name!=self.win.name,"viewer: source and destination coincide")?;
        let workspace=self.win.mode.workspace();
        let clients=s.clients(&self.dwm,workspace)?;
        if clients.is_empty(){return self.clear();}
        if unsafe{IsIconic(self.win.handle)!=0}{
            // Only a private diagnostic can request its own restore. A user's
            // viewer stays minimized until the user restores it.
            let Some(test)=&mut self.check else {return Ok(())};
            if self.win.mode!=Mode::Private || !test.minimized {return Ok(());}
            let marker=env::current_exe().map_err(|e|e.to_string())?
                .with_file_name(format!("restore-{}.signal",std::process::id()));
            if !marker.is_file(){return Ok(());}
            unsafe{
                SendMessageW(self.win.handle,0x112,0xf120,0);
                require(IsIconic(self.win.handle)==0,"viewer: restore")?;
            }
            test.minimized=false;
            test.verify(&self.win,&self.dwm,clients.len())?;
            test.record("restored",clients.len(),0)?;
        }
        let mut area=self.win.area()?;
        let desktop=if workspace {
            area.bottom=(area.bottom-scenery::bar(area.bottom)).max(1);
            Some(Rect{left:0,top:0,right:unsafe{GetSystemMetrics(0)},bottom:unsafe{GetSystemMetrics(1)}})
        }else{None};
        if self.clients==clients && self.area==area {
            if let Some(test)=&mut self.check{test.idle_check(&self.win,clients.len())?;}
            return Ok(());
        }
        let rects=layout(&clients,area,desktop)?;
        if workspace {scenery::set_icons(self.win.handle,&clients);}
        self.area=area;
        self.layers.clear();
        self.clients.clear();
        for client in clients.iter().rev(){
            let mut id=0;
            unsafe {
                require((self.dwm.link)(self.win.handle,client.hwnd,&mut id)==0 && id!=0,
                        "viewer: DWM registration failed")?;
                self.layers.push(Thumbnail{id,release:self.dwm.unlink});
                let mut size=Point::default();
                require((self.dwm.query)(id,&mut size)==0 && size.x>0 && size.y>0,"viewer: source size")?;
            }
        }
        require(clients==s.clients(&self.dwm,workspace)?,"viewer: layout changed")?;
        self.win.check()?;
        for (layer,&dest) in self.layers.iter().rev().zip(&rects){
            let props=Props{flags:0x19,dest,source:Rect::default(),opacity:255,visible:1,client:(!workspace) as i32};
            require(unsafe{(self.dwm.update)(layer.id,&props)}==0,"viewer: DWM update")?;
        }
        if let Some(test)=&mut self.check {test.verify(&self.win,&self.dwm,clients.len())?;}
        require(clients==s.clients(&self.dwm,workspace)?,"viewer: source changed after registration")?;
        self.clients=clients;
        Ok(())
    }
}

// One explicit screenshot request only. Compose just the verified client
// onto a disposable non-activating window on that same private desktop.
// Unlike the live monitor, this destination has a uniform background and no
// other layers. A missing/blank render cannot be mistaken for wallpaper.
pub fn composite_client(desk:H,root:H,pid:u32,w:i32,h:i32,dc:H)->Reply<bool>{
    require(current()==desk && w>0 && h>0 && root!=0,"capture: desktop identity")?;
    let source=Source::from_worker(desk,vec![(root,pid)])?;
    let dwm=Dwm::new()?;
    let clients=source.clients(&dwm,false)?;
    let bounds=clients[0].bounds;
    require(bounds.right-bounds.left==w && bounds.bottom-bounds.top==h,"capture: dimensions changed")?;
    let win=Window::create(desk,source.name.clone(),Mode::Capture)?;
    let mut id=0;
    unsafe {
        require(SetWindowPos(win.handle,1,0,0,w,h,0x10)!=0,"capture: surface")?;
        require((dwm.link)(win.handle,root,&mut id)==0 && id!=0,"capture: link")?;
        let _layer=Thumbnail{id,release:dwm.unlink};
        let props=Props{flags:0x19,dest:Rect{right:w,bottom:h,..Default::default()},
            source:Rect::default(),opacity:255,visible:1,client:1};
        require((dwm.update)(id,&props)==0,"capture: compositor")?;
        require((dwm.flush)()==0,"capture: refresh")?;
        thread::sleep(Duration::from_millis(32));
        win.check()?;
        let r=win.area()?;
        require(r.right==w && r.bottom==h && clients==source.clients(&dwm,false)?,"capture: stale client")?;
        let ok=PrintWindow(win.handle,dc,3)!=0;
        require(clients==source.clients(&dwm,false)?,"capture: changed during composition")?;
        win.check()?;
        Ok(ok)
    }
}

enum Command { Show(Source), Clear, Stop, #[cfg(test)] CheckCaption }
type Request=(Command,Sender<Reply<()>>);
fn worker(desk:H,name:String,mode:Mode,wake:H,ready:Sender<Reply<()>>,requests:Receiver<Request>,count:std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    let mut display=match Display::new(desk,name,mode){
        Ok(display)=>display,
        Err(reason)=>{let _=ready.send(Err(reason));return;}
    };
    if ready.send(Ok(())).is_err(){return;}
    loop {
        // Wait for DWM/window messages or a private command. No idle timer.
        match unsafe{MsgWaitForMultipleObjectsEx(1,&wake,u32::MAX,0x04ff,4)} {
            0=>while let Ok((command,reply))=requests.try_recv(){
                let result=match command {
                    Command::Show(s)=>display.link(&s),
                    Command::Clear=>display.clear(),
                    Command::Stop=>return,
                    #[cfg(test)]
                    Command::CheckCaption=>check_caption(&display.win),
                };
                if result.is_err(){let _=display.clear();}
                count.store(display.clients.len(),std::sync::atomic::Ordering::Relaxed);
                if reply.send(result).is_err(){return;}
            },
            1=>unsafe{
                let mut msg:Message=std::mem::zeroed();
                while PeekMessageW(&mut msg,0,0,0,1)!=0 {
                    if msg.id==0x12 {return;}
                    DispatchMessageW(&msg);
                    if IsWindow(display.win.handle)==0 {return;}
                }
            },
            _=>return,
        }
    }
}

pub struct Viewer {
    desk:H, wake:H, requests:Sender<Request>, thread:Option<thread::JoinHandle<()>>,
    offline:bool,
    count:std::sync::Arc<std::sync::atomic::AtomicUsize>,
}
impl Viewer {
    pub fn new(mode:Mode)->Reply<Self>{
        let mut id=0u128;
        require(unsafe{CoCreateGuid(&mut id)}==0 && id!=0,"viewer: guid")?;
        let name=format!("QuietControl-{id:032x}");
        let desk=if mode.private(){
            unsafe{CreateDesktopW(wide(&name).as_ptr(),null(),null_mut(),0,0xc7,0)}
        }else{current()};
        let (requests,rx)=mpsc::channel();
        let count=std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mut viewer=Self{desk:if mode.private(){desk}else{0},wake:0,requests,thread:None,offline:false,count:count.clone()};
        if mode.private(){require(identity(desk)?==name,"viewer: desktop")?;}
        let wake=unsafe{CreateEventW(0,0,0,null())};
        viewer.wake=wake;
        require(wake!=0,"viewer: event")?;
        let (ready,result)=mpsc::channel();
        viewer.thread=Some(thread::Builder::new().name("isolated DWM viewer".into())
            .spawn(move||worker(desk,name,mode,wake,ready,rx,count)).map_err(|e|e.to_string())?);
        result.recv_timeout(Duration::from_secs(4)).map_err(|_|"viewer: startup failed")??;
        Ok(viewer)
    }
    fn request(&mut self,command:Command)->Reply<()> {
        self.request_with_timeout(command,Duration::from_secs(4))
    }
    fn request_with_timeout(&mut self,command:Command,timeout:Duration)->Reply<()> {
        require(!self.offline,"viewer: offline")?;
        // A blocked compositor must not build up work or delay every following
        // status check. A late response loses its receiver and ends the viewer.
        self.offline=true;
        let (tx,rx)=mpsc::channel();
        self.requests.send((command,tx)).map_err(|_|"viewer: offline")?;
        require(unsafe{SetEvent(self.wake)}!=0,"viewer: signal")?;
        let result=rx.recv_timeout(timeout).map_err(|_|"viewer: no response")?;
        self.offline=false;
        result
    }
    pub fn status(&self)->Option<usize>{
        self.thread.as_ref().filter(|t|!self.offline && !t.is_finished()).map(|_|self.count.load(std::sync::atomic::Ordering::Relaxed))
    }
    pub fn show(&mut self,desktop:isize,windows:Vec<(H,u32)>)->Reply<()> {
        match Source::from_worker(desktop,windows) {
            Ok(source)=>self.request(Command::Show(source)),
            Err(error)=>{self.clear();Err(error)}
        }
    }
    #[cfg(test)]
    pub(super) fn check_and_close(&mut self)->Reply<()>{self.request(Command::CheckCaption)}
    pub fn clear(&mut self){let _=self.request(Command::Clear);}
}
impl Drop for Viewer {
    fn drop(&mut self){
        if let Some(worker)=self.thread.take(){
            let _=self.requests.send((Command::Stop,mpsc::channel().0));
            unsafe{SetEvent(self.wake);}
            // This is the service-lifetime viewer. On a stuck shutdown never
            // release the desktop/event underneath a thread still using them.
            if !super::worker_finished(&worker,4000){std::process::exit(70);}
            let _=worker.join();
        }
        unsafe {
            if self.wake!=0 {CloseHandle(self.wake);}
            if self.desk!=0 {CloseDesktop(self.desk);}
        }
    }
}

// Exercise the actual title bar on a private viewer, without creating mouse
// events. No test command is compiled into a normal controller.
#[cfg(test)]
fn check_caption(win:&Window)->Reply<()>{
    require(win.mode==Mode::Bench,"caption: private test only")?;
    win.check()?;
    let h=win.handle;
    unsafe {
        let mut bounds=Rect::default();
        let mut client=Point::default();
        require(GetWindowLongW(h,-16)&0x20000!=0 && GetWindowLongW(h,-20)&0x40000!=0 &&
            GetWindowRect(h,&mut bounds)!=0 && ClientToScreen(h,&mut client)!=0,
            "caption: missing minimize box or taskbar style")?;
        let mut found=false;
        // Ask the non-client frame where Windows reports HTMINBUTTON.
        let y=(bounds.top+client.y)/2;
        for x in (bounds.left..bounds.right).rev().step_by(4) {
            let pos=(x as H&0xffff)|((y as H&0xffff)<<16);
            if SendMessageW(h,0x84,0,pos)==8 {found=true;break;}
        }
        require(found,"caption: HTMINBUTTON not reachable")?;
        require(SendMessageW(h,0x21,h as usize,8|(0x0201<<16))==3,"caption: activating click")?;
        SendMessageW(h,0x112,0xf020,0);
        require(IsIconic(h)!=0,"caption: not minimized")?;
        SendMessageW(h,0x112,0xf120,0);
        require(IsIconic(h)==0,"caption: not restored")?;
        win.check()?;
        #[link(name="user32")]
        extern "system" {fn PostMessageW(h:H,msg:u32,w:usize,l:H)->i32;}
        require(PostMessageW(h,0x10,0,0)!=0,"caption: close")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn stalled_viewer_stops_queuing_requests(){
        let (requests,rx)=mpsc::channel();
        let (done,stop)=mpsc::channel();
        let wake=unsafe{CreateEventW(0,0,0,null())};
        assert_ne!(wake,0);
        let thread=thread::spawn(move||{let _=stop.recv_timeout(Duration::from_secs(1));});
        let mut viewer=Viewer{desk:0,wake,requests,thread:Some(thread),offline:false,count:Default::default()};
        assert_eq!(viewer.status(),Some(0));
        assert!(viewer.request_with_timeout(Command::Clear,Duration::from_millis(5)).is_err());
        assert_eq!(viewer.status(),None);
        viewer.clear();
        assert_eq!(rx.try_iter().count(),1);
        let _=done.send(());
    }
    fn client(left:i32,top:i32,w:i32,h:i32)->Client{
        Client{hwnd:1,pid:2,tid:1,bounds:Rect{left,top,right:left+w,bottom:top+h}}
    }
    #[test] fn positions_stay_fixed_when_another_window_opens(){
        let desk=Rect{right:1920,bottom:1080,..Default::default()};
        let area=Rect{right:960,bottom:540,..Default::default()};
        let a=client(160,40,600,320);
        let b=client(540,100,1,1);
        let single=layout(&[a],area,Some(desk)).unwrap();
        let pair=layout(&[b,a],area,Some(desk)).unwrap();
        assert_eq!(pair[1],single[0]);
        assert_eq!(single[0],Rect{left:80,top:20,right:380,bottom:180});
        assert_eq!(pair[0].right-pair[0].left,1);
        assert!(layout(&[a],Rect::default(),Some(desk)).is_err());
    }
    #[test]
    fn mapped_clients_keep_overlap_and_shared_edges(){
        let bounds=layout(&[client(-100,-30,200,200),client(100,-30,200,200),client(0,20,200,100)],Rect{right:WIDTH,bottom:HEIGHT,..Default::default()},None).unwrap();
        assert_eq!(bounds[0],Rect{left:0,top:30,right:480,bottom:510});
        assert_eq!(bounds[0].right,bounds[1].left);
        assert_eq!(bounds[2],Rect{left:240,top:150,right:720,bottom:390});
    }
}
