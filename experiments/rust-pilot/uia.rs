//! Native UIA client for an isolated, already-owned task. No process launch,
//! global element lookup, SetFocus call, keyboard or pointer injection here.
//! Vtable slots below follow the x64 UIAutomationCore type library (including
//! IUnknown). Keep all COM pointers on the thread bound to the private desktop.
use std::cell::RefCell;
use std::ffi::c_void;
use std::ptr::{null_mut, NonNull};
use std::time::Instant;

type R<T> = Result<T, String>;
type Raw = *mut c_void;
type H = isize;

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub state: String,
    pub xy: Option<[i32; 2]>,
    pub handle: isize,
    pub action: String,
    pub label: bool,
}

#[derive(Default, Clone, Copy)]
#[repr(C)]
struct Rect { l:i32, t:i32, r:i32, b:i32 }
#[repr(C)]
struct Point { x:i32, y:i32 }
#[repr(C)]
struct Guid(u32,u16,u16,[u8;8]);
const CLIENT: Guid = Guid(0xe22ad333,0xb25f,0x460c,[0x83,0xd0,0x05,0x81,0x10,0x73,0x95,0xc9]);
const UIA2: Guid = Guid(0x34723aff,0x0c9d,0x49d0,[0x98,0x96,0x7a,0xb5,0x2d,0xf8,0xcd,0x8a]);
struct Pattern(i32, Guid);
const VALUE: Pattern = Pattern(10002,Guid(0xa94cd8b1,0x0844,0x4cd6,[0x9d,0x2d,0x64,0x05,0x37,0xab,0x39,0xe9]));
const INVOKE: Pattern = Pattern(10000,Guid(0xfb377fbe,0x8ea6,0x46d5,[0x9c,0x73,0x64,0x99,0x64,0x2d,0x30,0x59]));
const TOGGLE: Pattern = Pattern(10015,Guid(0x94cf8058,0x9b8d,0x4ab9,[0x8b,0xfd,0x4c,0xd0,0xa3,0x3c,0x8c,0x70]));
const SELECT: Pattern = Pattern(10010,Guid(0xa8efa66a,0x0fda,0x421a,[0x91,0x94,0x38,0x02,0x1f,0x35,0x78,0xea]));
const EDIT: i32 = 50004;
const LIST_ITEM: i32 = 50007;
const TEXT: i32 = 50020;
const DATA_ITEM: i32 = 50029;
const HAS_VALUE: i32 = 30043;
const HAS_INVOKE: i32 = 30031;
const HAS_TOGGLE: i32 = 30041;
const HAS_SELECT: i32 = 30036;

#[link(name="ole32")]
extern "system" {
    fn CoInitializeEx(reserved:Raw, flags:u32) -> i32;
    fn CoUninitialize();
    fn CoCreateInstance(clsid:*const Guid, outer:Raw, context:u32,
                        iid:*const Guid, obj:*mut Raw) -> i32;
}
#[link(name="oleaut32")]
extern "system" {
    fn SysFreeString(s:*mut u16);
    fn SysStringLen(s:*const u16) -> u32;
    fn SysAllocStringLen(s:*const u16,len:u32) -> *mut u16;
    fn VariantClear(v:*mut Variant) -> i32;
}
#[link(name="kernel32")]
extern "system" { fn GetCurrentThreadId() -> u32; }
#[link(name="user32")]
extern "system" {
    fn GetThreadDesktop(tid:u32) -> H;
    fn GetUserObjectInformationW(desk:H, index:i32, out:*mut u8, len:u32, used:*mut u32) -> i32;
    fn EnumDesktopWindows(desk:H,callback:unsafe extern "system" fn(H,H)->i32,state:H) -> i32;
    fn GetWindowThreadProcessId(hwnd:H,pid:*mut u32) -> u32;
    fn GetWindow(hwnd:H,kind:u32) -> H;
    fn EnumChildWindows(hwnd:H,callback:unsafe extern "system" fn(H,H)->i32,state:H)->i32;
    fn GetDlgCtrlID(hwnd:H)->i32;
    fn GetWindowLongW(hwnd:H,index:i32) -> i32;
    fn GetClassNameW(hwnd:H,class_name:*mut u16,len:i32) -> i32;
    fn GetAncestor(hwnd:H,kind:u32) -> H;
    fn IsWindowVisible(hwnd:H) -> i32;
    fn IsWindowEnabled(hwnd:H) -> i32;
    fn IsIconic(hwnd:H) -> i32;
    fn ScreenToClient(hwnd:H,point:*mut Point) -> i32;
    fn GetClientRect(hwnd:H,rect:*mut Rect) -> i32;
}

fn hr(code:i32, action:&str) -> R<()> {
    if code<0 { Err(format!("UIA {action} (0x{code:08x})")) } else { Ok(()) }
}
fn require(ok:bool, reason:&str) -> R<()> {
    if ok { Ok(()) } else { Err(reason.to_owned()) }
}

struct BStr(*mut u16);
impl BStr {
    fn new(text:&str) -> R<Self> {
        let chars:Vec<_>=text.encode_utf16().collect();
        let s=unsafe{ SysAllocStringLen(chars.as_ptr(),chars.len() as u32) };
        require(!s.is_null(),"UIA string allocation")?;
        Ok(Self(s))
    }
    fn read(self) -> R<String> {
        if self.0.is_null() {return Ok(String::new())}
        unsafe {
            let n=SysStringLen(self.0) as usize;
            require(n<=1_048_576,"UIA string too long")?;
            String::from_utf16(std::slice::from_raw_parts(self.0,n))
                .map_err(|_|"Invalid UIA UTF-16".to_owned())
        }
    }
}
impl Drop for BStr {fn drop(&mut self){unsafe{SysFreeString(self.0)}}}

// x64 VARIANT. Condition inputs borrow BSTRs for the duration of one call.
// The only provider-returned variants requested below are availability flags.
#[repr(C)]
struct Variant { vt:u16, reserved:[u16;3], value:u64, rest:u64 }
impl Variant {
    fn new(vt:u16,value:u64)->Self { Self{vt,reserved:[0;3],value,rest:0} }
}
const _: () = assert!(std::mem::size_of::<Variant>()==24);

struct Com(NonNull<c_void>);
// No raw interface pointer escapes this module. Every returned interface owns
// one COM reference, including property accessors and GetCurrentPatternAs.
macro_rules! method {
    ($obj:expr, $slot:expr $(,$t:ty)*) => {
        std::mem::transmute::<Raw,unsafe extern "system" fn(Raw $(,$t)*)->i32>($obj.slot($slot))
    };
}
impl Com {
    fn obtain(f:impl FnOnce(*mut Raw)->i32, name:&str)->R<Self> {
        let mut value=null_mut();
        let result=f(&mut value);
        let ptr=NonNull::new(value).map(Self);
        hr(result,name)?;
        ptr.ok_or_else(||format!("UIA unavailable: {name}"))
    }
    fn ptr(&self)->Raw {self.0.as_ptr()}
    unsafe fn slot(&self,n:usize)->Raw { *(*self.ptr().cast::<*const Raw>()).add(n) }
    fn int(&self,slot:usize)->R<i32> {
        let mut v=0;
        hr(unsafe{method!(self,slot,*mut i32)(self.ptr(),&mut v)},"int")?;
        Ok(v)
    }
    fn set(&self,slot:usize,value:i32)->R<()> {
        hr(unsafe{method!(self,slot,i32)(self.ptr(),value)},"set")
    }
    fn string(&self,slot:usize)->R<String> {
        let mut s=BStr(null_mut());
        hr(unsafe{method!(self,slot,*mut *mut u16)(self.ptr(),&mut s.0)},"BSTR")?;
        s.read()
    }
    fn iface(&self,slot:usize)->R<Self> {
        Self::obtain(|out|unsafe{method!(self,slot,*mut Raw)(self.ptr(),out)},"interface")
    }
    fn pattern(&self,p:&Pattern)->R<Self> {
        Self::obtain(|out|unsafe{
            method!(self,14,i32,*const Guid,*mut Raw)(self.ptr(),p.0,&p.1,out)
        },"GetCurrentPatternAs")
    }
    fn flag(&self,id:i32,current:bool)->R<bool> {
        let mut v=Variant::new(0,0);
        let slot=if current {10} else {12};
        let status=unsafe{method!(self,slot,i32,*mut Variant)(self.ptr(),id,&mut v)};
        let available=v.vt==11 && (v.value as u16)!=0;
        unsafe{VariantClear(&mut v);}
        hr(status,"pattern availability")?;
        Ok(available)
    }
    fn at(&self,idx:i32)->R<Self> {
        Self::obtain(|out|unsafe{method!(self,4,i32,*mut Raw)(self.ptr(),idx,out)},"GetElement")
    }
    fn property(&self,id:i32,v:Variant)->R<Self> {
        Self::obtain(|out|unsafe{
            method!(self,23,i32,Variant,*mut Raw)(self.ptr(),id,v,out)
        },"CreatePropertyCondition")
    }
    fn join(&self,and:bool,left:&Self,right:&Self)->R<Self> {
        let slot=if and {25} else {28};
        Self::obtain(|out|unsafe{
            method!(self,slot,Raw,Raw,*mut Raw)(self.ptr(),left.ptr(),right.ptr(),out)
        },"condition")
    }
}
impl Drop for Com {
    fn drop(&mut self){
        unsafe{
            let release:unsafe extern "system" fn(Raw)->u32=std::mem::transmute(self.slot(2));
            release(self.ptr());
        }
    }
}

fn belongs(hwnd:H,pid:u32) -> bool {
    let mut owner=0;
    unsafe { hwnd!=0 && pid!=0 && GetWindowThreadProcessId(hwnd,&mut owner)!=0 && owner==pid }
}

struct Windows {pid:u32, roots:Vec<H>}
unsafe extern "system" fn collect_window(hwnd:H,state:H) -> i32 {
    let list=&mut *(state as *mut Windows);
    if belongs(hwnd,list.pid) && IsWindowVisible(hwnd)!=0 {
        list.roots.push(hwnd);
    }
    1
}

// Check both desktop name and input status. A same-PID top level belonging
// to another desktop must never become the root of a UIA search.
fn verify(root:H,pid:u32) -> R<Vec<H>> {
    if let Some(proof)=crate::existing::bound(root,pid){return proof;}
    const PREFIX: &str = "QuietControl-";
    const CHARS: usize = PREFIX.len()+32;
    require(root!=0 && pid!=0,"Missing task identity")?;
    let mut name=[0u16;64];
    let mut input=1u32;
    let mut used=0;
    unsafe {
        let desk=GetThreadDesktop(GetCurrentThreadId());
        require(desk!=0 && GetUserObjectInformationW(desk,6,(&mut input as *mut u32).cast(),4,&mut used)!=0 &&
                used==4 && input==0 && GetUserObjectInformationW(desk,2,name.as_mut_ptr().cast(),128,&mut used)!=0 &&
                used as usize==(CHARS+1)*2,"UIA needs a private non-input desktop")?;
        let n=String::from_utf16_lossy(&name[..CHARS]);
        require(n.strip_prefix(PREFIX).is_some_and(|id|id.len()==32 &&
            id.bytes().all(|b| b.is_ascii_hexdigit())),"Unexpected UIA desktop")?;
        require(belongs(root,pid) && IsWindowVisible(root)!=0 && GetAncestor(root,2)==root,
                "UIA root changed")?;
        let mut list=Windows{pid,roots:Vec::new()};
        require(EnumDesktopWindows(desk,collect_window,(&mut list as *mut Windows) as H)!=0 &&
            list.roots.contains(&root) && belongs(root,pid),"UIA task desktop changed")?;
        // Same narrow passive-indicator exception as the launcher's window guard.
        list.roots.retain(|&h|h==root || GetWindowLongW(h,-20)&0x08000008!=0x08000008 ||
            GetWindow(h,4)!=0 || !matches!(native_class(h).as_str(),"UAC Input Indicator" |
                "UAC_InputIndicatorOverlayWnd" | "Shell_InputSwitchTopLevelWindow"));
        list.roots.sort_unstable();
        Ok(list.roots)
    }
}

// Keep one strong reference per returned element on the owning thread.
// No text, value, or absolute coordinate is a stable control identity.
struct Bound {
    id:String, kind:String, handle:H, control_type:i32, element:Com,
}
struct Snapshot {
    root:H, pid:u32, windows:Vec<H>, items:Vec<Bound>,
    native:Option<NativePage>,
}
// An optional read of known controls is never a substitute for discovery.
// Retain a small, complete native page only. Do not index virtualized lists,
// menus or controls with custom children by HWND.
#[derive(PartialEq)]
struct Child { h:H, id:i32, style:i32, class:String }
struct NativePage { children:Vec<Child>, items:Vec<Item> }
unsafe extern "system" fn child_window(h:H,state:H)->i32{
    let list=&mut *(state as *mut Vec<H>);
    list.push(h);
    (list.len()<=32) as i32
}
fn children(root:H,pid:u32)->Option<Vec<Child>>{
    let mut handles=Vec::<H>::new();
    unsafe{EnumChildWindows(root,child_window,(&mut handles as *mut Vec<H>) as H);}
    if handles.is_empty() || handles.len()>32 {return None;}
    handles.into_iter().map(|h|{
        let class=native_class(h);
        if !belongs(h,pid) || unsafe{GetAncestor(h,1)!=root || IsWindowVisible(h)==0} ||
            !["WindowsForms10.EDIT.","WindowsForms10.BUTTON.","WindowsForms10.STATIC."].iter()
                .any(|p|class.starts_with(p)){return None;}
        Some(Child{h,id:unsafe{GetDlgCtrlID(h)},style:unsafe{GetWindowLongW(h,-16)},class})
    }).collect()
}
fn native_page(root:H,pid:u32,items:&[Item])->Option<NativePage>{
    if items.len()>32 || !native_class(root).starts_with("WindowsForms10.") {return None;}
    let children=children(root,pid)?;
    if !children.iter().all(|c|items.iter().filter(|i|i.handle==c.h).count()==1) ||
        !items.iter().all(|i|children.iter().any(|c|c.h==i.handle) ||
            (i.handle==0 && matches!(i.id.as_str(),"TitleBar"|"Minimize-Restore"|"Maximize-Restore"|"Close"))) {
        return None;
    }
    Some(NativePage{children,items:items.to_owned()})
}
pub fn known(root:H,pid:u32)->Option<Vec<Item>>{
    let before=children(root,pid)?;
    let wanted=client(|c|{
        let page=c.last_scan(root,pid,&verify(root,pid)?)?;
        let native=page.native.as_ref().ok_or("No native page")?;
        require(native.children==before,"Native controls changed")?;
        Ok(native.items.clone())
    }).ok()?;
    let current=refresh(root,pid,&wanted).ok()?;
    if children(root,pid)?!=before || current.iter().zip(&wanted).any(|(a,b)|
        a.action!=b.action || a.xy!=b.xy || a.label!=b.label){return None;}
    Some(current)
}
const BUTTON:i32=50000;
fn isolated_button(i:&Item)->bool {
    i.handle==0 && i.id.is_empty() && i.action=="点击" && !i.label &&
        i.xy.is_some() && !i.name.trim().is_empty() && !i.name.chars().any(char::is_control) &&
        i.name.encode_utf16().count()<=256
}
// Some virtual providers (notably Qt Widgets) assign the same AutomationId
// to every sibling of a class. A name can narrow that ID, never replace it.
pub(super) fn named_virtual(i:&Item)->bool {
    i.handle==0 && !i.id.trim().is_empty() && !i.label && i.xy.is_some() &&
        matches!(i.action.as_str(),"点击"|"切换"|"选中"|"写入") &&
        !i.name.trim().is_empty() && i.name.encode_utf16().count()<=256 &&
        !i.name.chars().any(char::is_control)
}
impl Snapshot {
    // No HWND or AutomationId. The cached name only narrows candidates.
    // Require an exact snapshot and a separate live CompareElements check.
    fn click_candidate(&self,requested:&Item)->R<&Bound>{
        require(isolated_button(requested),"缺少稳定的按钮标识，请先核对目标截图")?;
        let mut found=None;
        for b in self.items.iter().filter(|b|b.control_type==BUTTON && b.handle==0 &&
                b.id.is_empty() && b.kind==requested.kind) {
            if b.element.string(55)?==requested.name {
                require(found.is_none(),"按钮重名，请先核对目标截图")?;
                found=Some(b);
            }
        }
        let found=found.ok_or("按钮不在当前控件页，请重新核对")?;
        require(item(self.root,self.pid,&found.element,false)?==*requested,"按钮状态有变化，请重新读取")?;
        Ok(found)
    }
    fn find(&self,requested:&Item)->R<&Bound>{
        require(requested.handle!=0 || !requested.id.trim().is_empty(),"No stable UIA identity")?;
        let mut matches=self.items.iter().filter(|entry|
            entry.handle==requested.handle && entry.id==requested.id && entry.kind==requested.kind);
        let bound=matches.next().ok_or("Control not in most recent scan")?;
        require(matches.next().is_none(),"Ambiguous UIA control")?;
        Ok(bound)
    }
    fn named_candidate(&self,requested:&Item)->R<&Bound>{
        require(named_virtual(requested),"缺少可核对的虚拟控件名称")?;
        let mut found=None;
        for b in self.items.iter().filter(|b|b.handle==0 && b.id==requested.id && b.kind==requested.kind){
            if b.element.string(55)?==requested.name {
                require(found.is_none(),"同一标识下有重名控件，未发送输入")?;
                found=Some(b);
            }
        }
        found.ok_or_else(||"当前页面找不到该控件".into())
    }
}

struct Apartment;
impl Drop for Apartment {fn drop(&mut self){unsafe{CoUninitialize()}}}
struct Client {
    last:Option<Snapshot>,
    api:Com,
    cache:Com,
    filter:Com,
    _apartment:Apartment, // must outlive all COM interfaces
}

impl Client {
    fn new()->R<Self>{
        hr(unsafe{CoInitializeEx(null_mut(),0)},"MTA required")?;
        let apartment=Apartment;
        let api=Com::obtain(|out|unsafe{CoCreateInstance(&CLIENT,null_mut(),1,&UIA2,out)},"CUIAutomation8")?;
        api.set(59,0)?; // IUIAutomation2.AutoSetFocus
        require(api.int(58)?==0,"Auto focus is enabled")?;
        let cache=api.iface(20)?;
        // Never cache values. Ask for them only after checking process and password.
        for p in [30001,30002,30003,30004,30005,30010,30011,30019,30020,30022,
                  HAS_INVOKE,HAS_SELECT,HAS_VALUE,HAS_TOGGLE] {
            cache.set(3,p)?; // AddProperty
        }
        let mut filter=api.property(30003,Variant::new(3,TEXT as u64))?;
        for p in [HAS_INVOKE,HAS_SELECT,HAS_VALUE,HAS_TOGGLE] {
            filter=api.join(false,&filter,&api.property(p,Variant::new(11,0xffff))?)?;
        }
        Ok(Self{last:None,api,cache,filter,_apartment:apartment})
    }

    fn root_element(&self,root:H,pid:u32)->R<Com>{
        require(self.api.int(58)?==0,"Unsafe UIA client")?;
        let start=Com::obtain(|out|unsafe{
            method!(self.api,6,H,*mut Raw)(self.api.ptr(),root,out)
        },"ElementFromHandle")?;
        require(start.int(20)? as u32==pid,"Wrong UIA process")?;
        Ok(start)
    }
    fn last_scan(&self,root:H,pid:u32,windows:&[H])->R<&Snapshot>{
        let page=self.last.as_ref().ok_or("UIA scan required")?;
        require(page.root==root && page.pid==pid && page.windows==windows && self.api.int(58)?==0,
                "Window set changed after UIA scan")?;
        Ok(page)
    }
    fn identical(&self,a:&Com,b:&Com)->R<bool>{
        let mut same=0;
        hr(unsafe{method!(self.api,3,Raw,Raw,*mut i32)(self.api.ptr(),a.ptr(),b.ptr(),&mut same)},
            "CompareElements")?;
        Ok(same!=0)
    }
    fn virtual_child(&self,root:&Com,e:&Com)->R<()>{
        let walker=self.api.iface(16)?; // RawViewWalker
        let parent=|node:&Com|Com::obtain(|out|unsafe{
            method!(walker,3,Raw,*mut Raw)(walker.ptr(),node.ptr(),out)
        },"GetParentElement");
        let mut ancestor=parent(e)?;
        for _ in 0..64 {
            if self.identical(root,&ancestor)? {return Ok(())}
            ancestor=parent(&ancestor)?;
        }
        Err("Cannot verify virtual UIA ancestry".into())
    }
    fn unique_virtual(&self,root:&Com,requested:&Item,e:&Com,allow_named:bool)->R<()>{
        // The query includes disabled, protected and off-page peers. A
        // duplicate is always ambiguous. Never dispatch by label alone.
        let by_name=requested.id.is_empty();
        let s=BStr::new(if by_name{&requested.name}else{&requested.id})?;
        let condition=self.api.property(if by_name{30005}else{30011},Variant::new(8,s.0 as u64))?;
        let all=Com::obtain(|out|unsafe{
            method!(root,6,i32,Raw,*mut Raw)(root.ptr(),4,condition.ptr(),out)
        },"FindAll for identity")?;
        let count=all.int(3)?;
        if count>1 && allow_named && named_virtual(requested) {
            // Include protected, disabled and off-page peers in the live
            // uniqueness check. Do not read their values or choose by index.
            let name=BStr::new(&requested.name)?;
            let by_label=self.api.property(30005,Variant::new(8,name.0 as u64))?;
            let pair=self.api.join(true,&condition,&by_label)?;
            let matches=Com::obtain(|out|unsafe{
                method!(root,6,i32,Raw,*mut Raw)(root.ptr(),4,pair.ptr(),out)
            },"FindAll for ID and name")?;
            require(matches.int(3)?==1 && self.identical(e,&matches.at(0)?)?,
                "同一标识下的控件重名或已更换，请重新核对")?;
            return self.virtual_child(root,e);
        }
        require(count==1 && self.identical(e,&all.at(0)?)?,
                "虚拟控件不唯一或已更换，请重新核对")?;
        if by_name {self.virtual_child(root,e)?;}
        Ok(())
    }

    fn query(&self,root:H,pid:u32,ids:&[String])->R<Com>{
        let start=self.root_element(root,pid)?;
        let mut condition=self.api.join(true,&self.filter,&self.api.property(30002,Variant::new(3,pid as u64))?)?;
        condition=self.api.join(true,&condition,&self.api.property(30019,Variant::new(11,0))?)?;
        if !ids.is_empty() {
            let mut wanted=None;
            for id in ids {
                let v=BStr::new(id)?;
                let prop=self.api.property(30011,Variant::new(8,v.0 as u64))?;
                wanted=Some(match wanted {Some(prev)=>self.api.join(false,&prev,&prop)?,None=>prop});
            }
            if let Some(group)=wanted {condition=self.api.join(true,&group,&condition)?;}
        }
        Com::obtain(|out|unsafe{
            method!(start,8,i32,Raw,Raw,*mut Raw)(start.ptr(),4,condition.ptr(),self.cache.ptr(),out)
        },"FindAllBuildCache")
    }
}

// A single client per bound worker. The value never crosses COM apartments.
// Drop explicitly before ending the worker so COM teardown runs on that thread.
thread_local! {static CLIENT_STATE:RefCell<Option<Client>>=const{RefCell::new(None)};}
pub fn close() {
    CLIENT_STATE.with(|cell| { let client=cell.borrow_mut().take(); drop(client); });
}
fn client<T>(f:impl FnOnce(&mut Client)->R<T>)->R<T>{
    CLIENT_STATE.with(|cell|{
        let mut state=cell.try_borrow_mut().map_err(|_|"Nested UIA request")?;
        if state.is_none() { *state=Some(Client::new()?); }
        f(state.as_mut().unwrap())
    })
}

fn center(root:H,e:&Com,cached:usize)->R<Option<[i32;2]>>{
    if e.int(38+cached)?!=0 {return Ok(None)}
    let mut r=Rect::default();
    let mut area=Rect::default();
    unsafe{
        hr(method!(e,43+cached,*mut Rect)(e.ptr(),&mut r),"bounds")?;
        if r.l>=r.r || r.t>=r.b {return Ok(None)}
        let mut pt=Point{x:((r.l as i64+r.r as i64).div_euclid(2)) as i32,
                         y:((r.t as i64+r.b as i64).div_euclid(2)) as i32};
        if ScreenToClient(root,&mut pt)==0 || GetClientRect(root,&mut area)==0 ||
           pt.x<0 || pt.y<0 || pt.x>=area.r || pt.y>=area.b {return Ok(None)}
        Ok(Some([pt.x,pt.y]))
    }
}

fn native_class(h:H)->String {
    let mut name=[0u16;128];
    let n=unsafe{GetClassNameW(h,name.as_mut_ptr(),128)};
    String::from_utf16_lossy(&name[..n.max(0) as usize])
}
fn native_edit(h:H)->bool {
    let class=native_class(h);
    class.eq_ignore_ascii_case("Edit") || class.starts_with("WindowsForms10.EDIT.")
}

fn item(root:H,pid:u32,e:&Com,current:bool)->R<Item>{
    // IUIAutomationElement.Cached* mirrors Current* 32 slots later.
    let off=if current {0} else {32};
    require(e.int(20+off)? as u32==pid && e.int(35+off)?==0,"Protected or unrelated control")?;
    let mut handle=0;
    hr(unsafe{method!(e,36+off,*mut H)(e.ptr(),&mut handle)},"native handle")?;
    let ty=e.int(21+off)?;
    if handle!=0 {
        require(belongs(handle,pid) && unsafe{GetAncestor(handle,2)==root},"Foreign HWND")?;
        if ty==EDIT && native_edit(handle) {
            require(unsafe{GetWindowLongW(handle,-16)}&0x20==0,"Protected edit")?;
        }
    }
    let enabled=e.int(28+off)?!=0;
    let mut state=String::new();
    let mut action="";
    if (ty==DATA_ITEM || (ty==EDIT && enabled)) && e.flag(HAS_VALUE,current)? {
        let pattern=e.pattern(&VALUE)?;
        if ty==EDIT && pattern.int(5)?==0 {action="写入";}
        if ty==DATA_ITEM || action=="写入" {
            require(e.int(20)? as u32==pid && e.int(35)?==0,"Protected value")?;
            state=pattern.string(4)?;
        }
    }
    if enabled && action.is_empty() {
        if e.flag(HAS_TOGGLE,current)? {
            action="切换";
            state=match e.pattern(&TOGGLE)?.int(4)? {
                0=>"ToggleState_Off", 1=>"ToggleState_On", 2=>"ToggleState_Indeterminate",
                _=>return Err("Invalid toggle".into())
            }.into();
        } else if ty==LIST_ITEM && crate::existing::bound(root,pid).is_none() && e.flag(HAS_SELECT,current)? {
            // On Qt and similar providers Invoke may activate/open a row.
            // Select changes the selection without activating its default command.
            action="选中";
            state=if e.pattern(&SELECT)?.int(6)?==0 {"unselected"}else{"selected"}.into();
        } else if e.flag(HAS_INVOKE,current)? {
            action="点击";
        } else if e.flag(HAS_SELECT,current)? {
            action="选中";
            if ty!=DATA_ITEM {
                state=if e.pattern(&SELECT)?.int(6)?==0 {"unselected"}else{"selected"}.into();
            }
        }
    }
    let xy=if action.is_empty(){None}else{center(root,e,off)?};
    Ok(Item{id:e.string(29+off)?, name:e.string(23+off)?, kind:e.string(22+off)?,
        state,handle,action:action.into(),xy,label:ty==TEXT && action.is_empty()})
}

pub fn scan(root:H,pid:u32)->R<Vec<Item>> { scan_range(root,pid,&[],0,10_000).map(|p|p.0) }

pub fn page(root:H,pid:u32,ids:&[String],offset:usize)->R<(Vec<Item>,Option<usize>)>{
    scan_range(root,pid,ids,offset,100)
}

// The continuation points at the next eligible raw UIA index, including
// when an unavailable child was skipped. Never materialize a preceding page.
pub const CHANGED_WINDOWS:&str="窗口集合发生变化，请重新 list_windows";
fn scan_range(root:H,pid:u32,ids:&[String],offset:usize,limit:usize)->R<(Vec<Item>,Option<usize>)>{
    let trace=std::env::var("QC_DUEL_TRACE").as_deref()==Ok("1");
    let started=Instant::now();
    // Even a failed new scan retires the previous page.
    CLIENT_STATE.with(|slot|->R<()>{
        if let Some(c)=slot.try_borrow_mut().map_err(|_|"Nested UIA scan")?.as_mut(){
            c.last=None;
        }
        Ok(())
    })?;
    let windows=verify(root,pid)?;
    require(ids.len()<=16 && ids.iter().all(|s|!s.is_empty() && !s.contains('\0') &&
            s.encode_utf16().count()<=256),"Invalid UIA control IDs")?;
    client(|c|{
        let begin=Instant::now();
        let elements=c.query(root,pid,ids)?;
        let fetched=Instant::now();
        let length=elements.int(3)?;
        require((0..=10000).contains(&length),"UIA result limit")?;
        let mut items=Vec::new();
        let mut snapshot=Snapshot{root,pid,windows,items:Vec::new(),native:None};
        let mut first_error=None;
        let mut next=None;
        for i in offset.min(length as usize) as i32..length {
            // One element becoming unavailable must not lose its siblings.
            let read=elements.at(i).and_then(|e|{
                let row=item(root,pid,&e,false)?;
                Ok((row,e.int(53)?,e)) // CachedControlType
            });
            match read {
                Ok((record,control_type,element)) if ids.is_empty() || ids.contains(&record.id)=>{
                    if items.len()==limit {next=Some(i as usize);break;}
                    snapshot.items.push(Bound{id:record.id.clone(),kind:record.kind.clone(),
                        handle:record.handle,control_type,element});
                    items.push(record);
                }
                Err(reason) if first_error.is_none()=>first_error=Some(reason),
                _=>{}
            }
        }
        require(verify(root,pid)?==snapshot.windows,CHANGED_WINDOWS)?;
        if items.is_empty() {
            if let Some(reason)=first_error {return Err(reason);}
        }
        if offset==0 && ids.is_empty() && next.is_none() && first_error.is_none() {
            snapshot.native=native_page(root,pid,&items);
        }
        c.last=Some(snapshot);
        if trace {
            // Durations and counts only. Never include window, control or edit text.
            eprintln!("QC_SCAN {{\"prepareUs\":{},\"queryUs\":{},\"decodeUs\":{},\"rows\":{},\"matched\":{},\"ids\":{}}}",
                begin.duration_since(started).as_micros(),fetched.duration_since(begin).as_micros(),
                fetched.elapsed().as_micros(),items.len(),length,ids.len());
        }
        Ok((items,next))
    })
}

// BuildUpdatedCache asks the held element for fresh properties in one call.
// Its scope is TreeScope_Element, never the descendants. Values and toggle
// states still come from live UIA patterns, never the previous scan's data.
pub fn refresh(root:H,pid:u32,wanted:&[Item])->R<Vec<Item>>{
    let windows=verify(root,pid)?;
    client(|c|{
        let page=c.last_scan(root,pid,&windows)?;
        let mut result=Vec::with_capacity(wanted.len());
        let mut virtual_root=None;
        for requested in wanted {
            let (bound,named)=match page.find(requested) {
                Ok(b)=>(b,false),
                Err(_) if named_virtual(requested) && crate::existing::bound(root,pid).is_none() =>
                    (page.named_candidate(requested)?,true),
                Err(e)=>return Err(e),
            };
            let e=&bound.element;
            require(e.int(20)? as u32==pid && e.int(35)?==0,"Protected or unrelated UIA element")?;
            if bound.handle==0 {
                if virtual_root.is_none(){ virtual_root=Some(c.root_element(root,pid)?); }
                let parent=virtual_root.as_ref().unwrap();
                if named {c.unique_virtual(parent,requested,e,true)?;}
                else {c.virtual_child(parent,e)?;}
            } else {
                require(belongs(bound.handle,pid) && unsafe{GetAncestor(bound.handle,2)}==root,
                        "Native element moved to another window")?;
            }
            let updated=Com::obtain(|out|unsafe{
                method!(e,9,Raw,*mut Raw)(e.ptr(),c.cache.ptr(),out)
            },"BuildUpdatedCache")?;
            require(c.identical(e,&updated)? && updated.int(53)?==bound.control_type,
                    "UIA identity changed")?;
            let now=item(root,pid,&updated,false)?;
            require(now.id==bound.id && now.handle==bound.handle && now.kind==bound.kind &&
                    (!named || now.name==requested.name),
                    "UIA control changed")?;
            result.push(now);
        }
        require(verify(root,pid)?==windows,"Window set changed during UIA refresh")?;
        Ok(result)
    })
}

pub fn act(root:H,pid:u32,requested:&Item,text:Option<&str>)->R<()> {
    let mut attempted=false;
    perform(root,pid,requested,text,false,&mut attempted)
}
pub fn act_isolated(root:H,pid:u32,requested:&Item,text:Option<&str>,attempted:&mut bool)->R<()>{
    perform(root,pid,requested,text,true,attempted)
}
fn perform(root:H,pid:u32,requested:&Item,text:Option<&str>,isolated:bool,attempted:&mut bool)->R<()>{
    let windows=verify(root,pid)?;
    let no_id=requested.handle==0 && requested.id.trim().is_empty();
    if no_id {
        require(isolated && text.is_none() && isolated_button(requested) && crate::existing::bound(root,pid).is_none(),
                "缺少稳定的控件标识，请重新核对")?;
    }
    require(requested.xy.is_some(),"未读取到控件位置")?;
    let action=match (requested.action.as_str(),text) {
        ("写入",Some(_))=>&VALUE,
        ("点击",None)=>&INVOKE,
        ("切换",None)=>&TOGGLE,
        ("选中",None)=>&SELECT,
        _=>return Err("Unsupported UIA operation".into()),
    };
    let value=if let Some(s)=text {
        require(s.encode_utf16().count()<=2048 && !s.chars().any(|ch|ch.is_control() &&
            ch!='\n' && ch!='\r'),"Invalid editor input")?;
        if s.contains(['\n','\r']) {
            let h=requested.handle;
            require(h!=0 && h!=root && belongs(h,pid) && native_edit(h) &&
                unsafe{GetWindowLongW(h,-16)}&4!=0,"Multiline input not supported")?;
        }
        Some(BStr::new(s)?)
    } else {None};
    client(|c|{
        let page=c.last_scan(root,pid,&windows)?;
        let allow_named=isolated && named_virtual(requested) && crate::existing::bound(root,pid).is_none();
        let bound=if no_id {page.click_candidate(requested)?}
            else {match page.find(requested) {
                Ok(b)=>b,
                Err(_) if allow_named=>page.named_candidate(requested)?,
                Err(e)=>return Err(e),
            }};
        let e=&bound.element;
        if requested.handle==0 {
            c.unique_virtual(&c.root_element(root,pid)?,requested,e,allow_named)?;
        } else {
            let h=requested.handle;
            require(belongs(h,pid) && unsafe{GetAncestor(h,2)==root && IsWindowEnabled(h)!=0 &&
                    IsWindowVisible(h)!=0},"Native input target unavailable")?;
        }
        require(e.int(20)? as u32==pid && e.int(35)?==0 && e.int(21)?==bound.control_type,
                "Invalid UIA target")?;
        let pattern=e.pattern(action)?;
        require(item(root,pid,e,true)?==*requested && c.api.int(58)?==0,
                "UIA target changed before dispatch")?;
        require(verify(root,pid)?==windows,"Window set changed before dispatch")?;
        require(unsafe{IsWindowEnabled(root)!=0 && IsIconic(root)==0},"Window unavailable")?;
        // This call is attempted exactly once. A timeout may occur after delivery.
        *attempted=true;
        let result=unsafe {
            if let Some(s)=value {
                method!(pattern,3,*const u16)(pattern.ptr(),s.0)
            } else { method!(pattern,3)(pattern.ptr()) }
        };
        hr(result,"dispatch uncertain, do not retry")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bstr_roundtrip() {
        for s in ["", "货架 003", "第1行\r\n第2行", "a\0b", "🔧"] {
            assert_eq!(BStr::new(s).unwrap().read().unwrap(),s);
        }
    }
    #[test]
    fn no_id_requires_named_virtual_button_and_click(){
        let button=Item{id:String::new(),kind:"Button".into(),handle:0,action:"点击".into(),
            state:String::new(),name:"30 天以前".into(),xy:Some([40,55]),label:false};
        assert!(isolated_button(&button));
        for other in [Item{handle:1,..button.clone()},Item{action:"写入".into(),..button.clone()},
            Item{action:"切换".into(),..button.clone()},Item{name:" ".into(),..button.clone()},
            Item{name:"a\0b".into(),..button.clone()},Item{xy:None,..button.clone()},
            Item{name:"a".repeat(257),..button.clone()},Item{id:" ".into(),..button.clone()}] {
            assert!(!isolated_button(&other));
        }
        let mut attempted=false;
        assert!(act_isolated(0,0,&button,None,&mut attempted).is_err() && !attempted);
    }
    #[test]
    fn shared_id_disambiguation_only_for_named_virtual_inputs(){
        let field=Item{id:"Form.Edit".into(),name:"订单备注".into(),kind:"编辑".into(),
            action:"写入".into(),xy:Some([40,60]),state:String::new(),handle:0,label:false};
        assert!(named_virtual(&field));
        for invalid in [Item{handle:10,..field.clone()},Item{xy:None,..field.clone()},
            Item{label:true,..field.clone()},Item{id:" ".into(),..field.clone()},
            Item{name:"\t".into(),..field.clone()},Item{name:"a\0b".into(),..field.clone()},
            Item{name:"🔧".repeat(129),..field.clone()},Item{action:"".into(),..field.clone()}] {
            assert!(!named_virtual(&invalid));
        }
    }
    #[test]
    fn rejects_missing_task_before_com() {
        assert!(scan(0,0).is_err());
        assert!(scan(1,0).is_err());
        CLIENT_STATE.with(|slot|assert!(slot.borrow().is_none()));
    }
}
