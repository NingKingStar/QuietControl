//! The explicit screenshot tool only. A live viewer does not call this module.
//! The caller owns the desktop and process, and must retire this session on
//! timeout. PrintWindow can remain blocked until the child process is stopped.
use std::ptr::{null, null_mut};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

type H = isize;
type Capture<T> = Result<T, String>;
const MAX_PIXELS: u64 = 4_000_000;
const MAX_PNG: u64 = 5 * 1024 * 1024;

#[repr(C)]
#[derive(Default)]
struct Rect { left: i32, top: i32, right: i32, bottom: i32 }

#[repr(C)]
struct Startup { version: u32, debug: H, no_background: i32, no_external: i32 }
#[repr(C)]
struct Guid(u32, u16, u16, [u8; 8]);
const PNG: Guid = Guid(0x557cf406,0x1a04,0x11d3,[0x9a,0x73,0,0,0xf8,0x1e,0xf3,0x2e]);

#[link(name="kernel32")]
extern "system" {
    fn GetCurrentThreadId() -> u32;
    fn LoadLibraryExW(name:*const u16, file:H, flags:u32) -> H;
    fn FreeLibrary(module:H) -> i32;
    fn GetProcAddress(module:H, name:*const u8) -> *const ();
}
#[link(name="user32")]
extern "system" {
    fn SetThreadDesktop(h: H) -> i32;
    fn GetThreadDesktop(tid: u32) -> H;
    fn GetUserObjectInformationW(h: H, index: i32, data: *mut u8, size: u32, used: *mut u32) -> i32;
    fn EnumDesktopWindows(desk: H, callback: unsafe extern "system" fn(H,H)->i32, data: H) -> i32;
    fn GetWindowThreadProcessId(h: H, pid: *mut u32) -> u32;
    fn IsWindowVisible(h: H) -> i32;
    fn IsWindowEnabled(h: H) -> i32;
    fn IsIconic(h: H) -> i32;
    fn GetClientRect(h: H, rect: *mut Rect) -> i32;
    fn PrintWindow(h: H, dc: H, flags: u32) -> i32;
}
// The standalone GNU toolchain need not have GDI+ or Shlwapi import libraries.
struct Library(H);
impl Library {
    fn system(name:&str)->Capture<Self> {
        let path:Vec<u16>=name.encode_utf16().chain([0]).collect();
        let h=unsafe { LoadLibraryExW(path.as_ptr(),0,0x800) }; // LOAD_LIBRARY_SEARCH_SYSTEM32
        if h==0 { return Err(format!("cannot load {name}")); }
        Ok(Self(h))
    }
}
impl Drop for Library { fn drop(&mut self) { unsafe { FreeLibrary(self.0); } } }
macro_rules! symbol {
    ($dll:ident, $name:ident, $sig:ty) => {{
        let p=GetProcAddress($dll.0,concat!(stringify!($name),"\0").as_ptr());
        if p.is_null() { return Err(concat!("missing ",stringify!($name)).into()); }
        std::mem::transmute::<*const (),$sig>(p)
    }}
}

// Explicit guards also cover early returns on failed PNG conversion.
struct Graphics(H, unsafe extern "system" fn(H)->i32);
impl Drop for Graphics { fn drop(&mut self) { unsafe { (self.1)(self.0); } } }
struct Codec(usize, unsafe extern "system" fn(usize));
impl Drop for Codec { fn drop(&mut self) { unsafe { (self.1)(self.0); } } }
struct Image(H, unsafe extern "system" fn(H)->i32);
impl Drop for Image { fn drop(&mut self) { unsafe { (self.1)(self.0); } } }
struct Stream(H);
#[repr(C)]
struct UnknownVtable { query: H, add_ref: H, release: unsafe extern "system" fn(H) -> u32 }
impl Drop for Stream {
    fn drop(&mut self) {
        // SHCreateMemStream returns one owned IStream reference.
        unsafe { let table = *(self.0 as *const *const UnknownVtable); ((*table).release)(self.0); }
    }
}

fn base64(bytes: &[u8]) -> String {
    const CODE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3)*4);
    for data in bytes.chunks(3) {
        let a = data[0] as usize;
        let b = data.get(1).copied().unwrap_or(0) as usize;
        let c = data.get(2).copied().unwrap_or(0) as usize;
        out.push(CODE[a>>2] as char);
        out.push(CODE[(a&3)<<4 | b>>4] as char);
        out.push(if data.len()>1 { CODE[(b&15)<<2 | c>>6] as char } else { '=' });
        out.push(if data.len()>2 { CODE[c&63] as char } else { '=' });
    }
    out
}

// Avoid counting a single surviving native search strip on an otherwise
// empty accelerated client as evidence that the whole layout rendered.
fn has_content(w:i32,h:i32,pixel:impl Fn(i32,i32)->Capture<u32>)->Capture<bool> {
    let (left,top) = if w>=128 && h>=96 { (w/16,h/16) } else { (0,0) };
    let first = pixel(left,top)?;
    let mut rows=0;
    let large=w>=480 && h>=320;
    for y in (top..h-top).step_by((h/72).max(1) as usize) {
        let mut found=false;
        for x in (left..w-left).step_by((w/96).max(1) as usize) {
            if pixel(x,y)?!=first {
                if !large{return Ok(true);}
                found=true;
                break;
            }
        }
        if found {rows+=1;}
        if rows>=3{return Ok(true);}
    }
    Ok(false)
}

fn empty(reason:&str)->Capture<Option<Frame>> {
    if std::env::var("QC_CAPTURE_TEST").as_deref()==Ok("1") { return Err(reason.into()); }
    Ok(None)
}

fn check_editor([x,y,w,h]:[i32;4],pixel:impl Fn(i32,i32)->Capture<u32>)->Capture<bool>{
    // Ignore external borders and scrollbars. Include the top line and
    // line-number gutter, which can be the only marks in a short document.
    let first=pixel(x+4,y+4)?;
    for row in (4..h-4).step_by((h/96).clamp(1,5) as usize) {
        for col in (4..w-4).step_by((w/128).max(1) as usize) {
            if pixel(x+col,y+row)?!=first{return Ok(true);}
        }
    }
    Ok(false)
}

pub(crate) type Row=[u32;24];
pub(crate) struct Frame { pub png:String, pub rows:Vec<Row>,pub tiles:Tiles }
#[path="capture-tiles.rs"]
mod tiles;
pub(crate) use tiles::Tiles;

fn render_bitmap(w:i32,h:i32,editor:Option<[i32;4]>,area:Option<[i32;4]>,draw:impl FnOnce(H)->Capture<bool>)->Capture<Option<Frame>> {
    if w<=0 || h<=0 || w as u64*h as u64>MAX_PIXELS { return Err("invalid bitmap".into()); }
    unsafe {
        let gdip=Library::system("gdiplus.dll")?;
        let shell=Library::system("shlwapi.dll")?;
        let start=symbol!(gdip,GdiplusStartup,unsafe extern "system" fn(*mut usize,*const Startup,H)->i32);
        let stop=symbol!(gdip,GdiplusShutdown,unsafe extern "system" fn(usize));
        let bitmap_from_data=symbol!(gdip,GdipCreateBitmapFromScan0,
            unsafe extern "system" fn(i32,i32,i32,i32,*mut u8,*mut H)->i32);
        let context=symbol!(gdip,GdipGetImageGraphicsContext,unsafe extern "system" fn(H,*mut H)->i32);
        let delete=symbol!(gdip,GdipDeleteGraphics,unsafe extern "system" fn(H)->i32);
        let get=symbol!(gdip,GdipGetDC,unsafe extern "system" fn(H,*mut H)->i32);
        let release=symbol!(gdip,GdipReleaseDC,unsafe extern "system" fn(H,H)->i32);
        let pixel=symbol!(gdip,GdipBitmapGetPixel,unsafe extern "system" fn(H,i32,i32,*mut u32)->i32);
        let dispose=symbol!(gdip,GdipDisposeImage,unsafe extern "system" fn(H)->i32);
        let save=symbol!(gdip,GdipSaveImageToStream,unsafe extern "system" fn(H,H,*const Guid,H)->i32);
        let create=symbol!(shell,SHCreateMemStream,unsafe extern "system" fn(*const u8,u32)->H);
        let size=symbol!(shell,IStream_Size,unsafe extern "system" fn(H,*mut u64)->i32);
        let reset=symbol!(shell,IStream_Reset,unsafe extern "system" fn(H)->i32);
        let read=symbol!(shell,IStream_Read,unsafe extern "system" fn(H,*mut u8,u32)->i32);
        let startup = Startup{version:1,debug:0,no_background:0,no_external:1};
        let mut token=0;
        if start(&mut token,&startup,0)!=0 { return Err("GDI+ startup".into()); }
        let _codec=Codec(token,stop);
        let mut bitmap=0;
        // Match Bitmap(width,height,Format24bppRgb) and Graphics.FromImage.
        if bitmap_from_data(w,h,0,0x21808,null_mut(),&mut bitmap)!=0 || bitmap==0 {
            return Err("cannot create RGB image".into());
        }
        let image=Image(bitmap,dispose);
        {
            let mut graphics=0;
            if context(bitmap,&mut graphics)!=0 || graphics==0 {
                return Err("GDI+ graphics context".into());
            }
            let g=Graphics(graphics,delete);
            let mut dc=0;
            if get(g.0,&mut dc)!=0 || dc==0 { return Err("GDI+ memory DC".into()); }
            let rendered=draw(dc);
            let code=release(g.0,dc);
            if code!=0 { return Err("GDI+ release DC".into()); }
            if !rendered? { return empty("capture: PrintWindow returned false"); }
        }
        let sample=|x,y|{
            let mut color=0;
            if pixel(image.0,x,y,&mut color)!=0 { return Err("GDI+ pixel sample".into()); }
            Ok(color)
        };
        if !has_content(w,h,&sample)? { return empty("capture: uniform client interior"); }
        if let Some(rect)=editor {
            if !check_editor(rect,&sample)? {return empty("capture: uniform editor surface");}
        }
        let tiles=tiles::read(&gdip,image.0,w,h)?;
        let mut rows=Vec::new();
        if let Some([x,y,width,height])=area {
            if !(64..=1024).contains(&width) || !(64..=512).contains(&height) ||
                x<0 || y<0 || x>w-width || y>h-height {return Err("invalid sample area".into());}
            for line in y..y+height {
                let mut row=[0;24];
                for (i,slot) in row.iter_mut().enumerate(){
                    *slot=sample(x+((2*i as i32+1)*width)/48,line)?;
                }
                rows.push(row);
            }
        }
        // Internal scroll checks only need pixels, not a second PNG stream.
        if area.is_some(){return Ok(Some(Frame{png:String::new(),rows,tiles}));}
        let stream=create(null(),0);
        if stream==0 { return Err("cannot create memory stream".into()); }
        let stream=Stream(stream);
        if save(image.0,stream.0,&PNG,0)!=0 { return Err("PNG encoding".into()); }
        let mut len=0;
        if size(stream.0,&mut len)!=0 || !(24..=MAX_PNG).contains(&len) {
            return Err("invalid or oversized PNG".into());
        }
        let mut bytes=vec![0u8;len as usize];
        if reset(stream.0)!=0 || read(stream.0,bytes.as_mut_ptr(),len as u32)!=0 ||
           !bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes[16..20]!=w.to_be_bytes() ||
           bytes[20..24]!=h.to_be_bytes() { return Err("invalid PNG stream".into()); }
        Ok(Some(Frame{png:base64(&bytes),rows,tiles}))
    }
}

fn private_name(desk:H) -> Capture<String> {
    let (mut input,mut used)=(1u32,0u32);
    let mut name=[0u16;80];
    if desk==0 || unsafe {
        GetUserObjectInformationW(desk,6,(&mut input as *mut u32).cast(),4,&mut used)==0 ||
        input!=0 || used!=4 ||
        GetUserObjectInformationW(desk,2,name.as_mut_ptr().cast(),160,&mut used)==0
    } || !(2..=160).contains(&used) || used%2!=0 || name[used as usize/2-1]!=0 {
        return Err("not a private desktop".into());
    }
    let name=String::from_utf16(&name[..used as usize/2-1]).map_err(|_|"invalid desktop name")?;
    let id=name.strip_prefix("QuietControl-").ok_or("unknown desktop")?;
    if id.len()!=32 || !id.bytes().all(|c|c.is_ascii_hexdigit()) {
        return Err("invalid desktop id".into());
    }
    Ok(name)
}

struct Search { root:H, found:bool }
unsafe extern "system" fn find(h:H, data:H)->i32 {
    let q=&mut *(data as *mut Search);
    if h==q.root { q.found=true; }
    1
}

struct Target { root:H, pid:u32, desk:H, name:String }
impl Target {
    fn verify(&self) -> Capture<(u32,i32,i32)> {
        let mut q=Search{root:self.root,found:false};
        let mut r=Rect::default();
        let mut owner=0;
        let tid;
        unsafe {
            if private_name(GetThreadDesktop(GetCurrentThreadId()))?!=self.name ||
               private_name(self.desk)?!=self.name ||
               EnumDesktopWindows(self.desk,find,(&mut q as *mut Search) as H)==0 || !q.found {
                return Err("window outside test desktop".into());
            }
            tid=GetWindowThreadProcessId(self.root,&mut owner);
            if tid==0 || owner!=self.pid || IsWindowVisible(self.root)==0 ||
               IsWindowEnabled(self.root)==0 || IsIconic(self.root)!=0 ||
               GetClientRect(self.root,&mut r)==0 || r.left!=0 || r.top!=0 {
                return Err("invalid client window".into());
            }
        }
        if !(1..32768).contains(&r.right) || !(1..32768).contains(&r.bottom) ||
           r.right as u64*r.bottom as u64>MAX_PIXELS {
            return Err("invalid or oversized client area".into());
        }
        Ok((tid,r.right,r.bottom))
    }

    fn render(self,editor:Option<[i32;4]>,area:Option<[i32;4]>)->Capture<Option<Frame>> {
        if private_name(self.desk)?!=self.name || unsafe { SetThreadDesktop(self.desk) }==0 {
            return Err("cannot bind capture thread".into());
        }
        let original=self.verify()?;
        let (_,w,h)=original;
        if let Some([x,y,width,height])=editor {
            if x<0 || y<0 || width<128 || height<96 || x>w-width || y>h-height {
                return Err("invalid editor region".into());
            }
        }
        let result=render_bitmap(w,h,editor,area,|dc|{
            if self.verify()?!=original { return Err("window changed before capture".into()); }
            // The additional full-content flag can copy a partially repainted
            // surface. Request the verified client only. The slow repaint
            // fixture checks both a changing frame number and all PID bits.
            const PW_CLIENTONLY:u32=1;
            let rendered=unsafe{PrintWindow(self.root,dc,PW_CLIENTONLY)}!=0;
            if self.verify()?!=original { return Err("window changed during capture".into()); }
            Ok(rendered)
        })?;
        if self.verify()?!=original { return Err("window changed during encoding".into()); }
        // DWM can include nonclient menu pixels above the editor. These
        // cannot be validated against client-relative editor coordinates.
        if result.is_some() || editor.is_some(){return Ok(result);}
        let extra=render_bitmap(w,h,None,area,|dc|{
            if self.verify()?!=original { return Err("window changed before DWM capture".into()); }
            let ok=super::mirror::composite_client(self.desk,self.root,self.pid,w,h,dc)?;
            if self.verify()?!=original { return Err("window changed during DWM capture".into()); }
            Ok(ok)
        })?;
        if self.verify()?!=original {return Err("window changed during DWM encoding".into());}
        Ok(extra)
    }
}

pub(crate) fn frame(root:H,pid:u32,desktop:H,editor:Option<[i32;4]>,area:Option<[i32;4]>)->Capture<Option<Frame>> {
    if root==0 || pid==0 { return Err("no isolated target".into()); }
    let target=Target{root,pid,desk:desktop,name:private_name(desktop)?};
    let (send,receive)=mpsc::sync_channel(1);
    let worker=thread::Builder::new().name("isolated capture".into())
        .spawn(move || { let _=send.send(target.render(editor,area)); })
        .map_err(|e|e.to_string())?;
    match receive.recv_timeout(Duration::from_secs(3)) {
        Ok(result)=>{ worker.join().map_err(|_|"capture thread failed")?; result }
        Err(mpsc::RecvTimeoutError::Timeout)=>Err("capture timed out; retire this session".into()),
        Err(mpsc::RecvTimeoutError::Disconnected)=>Err("capture thread failed".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_grid_and_base64() {
        assert!(!has_content(128,96,|x,_|Ok((x==0) as u32)).unwrap());
        assert!(has_content(128,96,|x,y|Ok((x==8 && y==6) as u32)).unwrap());
        assert!(!has_content(1200,800,|x,y|Ok((x>400 && x<600 && y<56) as u32)).unwrap());
        assert!(has_content(1200,800,|x,y|Ok((x>80 && y>250) as u32)).unwrap());
        assert_eq!(base64(b"f"),"Zg==");
        assert_eq!(base64(b"fo"),"Zm8=");
        assert_eq!(base64(b"foo"),"Zm9v");
    }
    #[test]
    fn toolbar_does_not_prove_editor_rendered(){
        let rect=[6,75,800,350];
        let toolbar=|x,y|Ok((y<75 || x<7 || x>=806 || y>=425) as u32);
        assert!(has_content(840,460,toolbar).unwrap());
        assert!(!check_editor(rect,toolbar).unwrap());
        assert!(check_editor(rect,|x,y|Ok((y<93 && x>120 && x<220) as u32)).unwrap());
    }
    #[test]
    fn synthetic_png() {
        #[link(name="gdi32")]
        extern "system" { fn SetPixelV(dc:H,x:i32,y:i32,color:u32)->i32; }
        let png=render_bitmap(2,2,None,None,|dc|Ok(unsafe{
            SetPixelV(dc,0,0,0x0000ff)!=0 && SetPixelV(dc,1,1,0xff0000)!=0
        })).unwrap().unwrap();
        assert!(png.png.starts_with("iVBORw0KGgo"));
    }
}
