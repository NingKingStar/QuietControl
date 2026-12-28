// Standalone Windows x64 probe. No controller, application launch or input.
// The elevated mode only creates a station with a random caller-supplied suffix.
use std::{env, io, thread::sleep, time::Duration};
type H = isize;
const WINSTA_READATTRIBUTES:u32=0x0002;
const ACCESS:u32=0x20000|0x0001|WINSTA_READATTRIBUTES|0x0008|0x0020;
#[repr(C)]
struct Security { size:u32, descriptor:H, inherit:i32 }
#[link(name="kernel32")]
extern "system" {
    fn GetCurrentThreadId()->u32;
    fn SetLastError(error:u32);
    fn LocalFree(ptr:H)->H;
    fn CloseHandle(h:H)->i32;
}
#[link(name="advapi32")]
extern "system" {
    fn OpenProcessToken(process:H, access:u32, token:&mut H)->i32;
    fn GetTokenInformation(token:H, kind:u32, buf:*mut u8, len:u32, used:&mut u32)->i32;
    fn ConvertSidToStringSidW(sid:H, text:&mut H)->i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(text:*const u16, rev:u32, sd:&mut H, len:H)->i32;
}
#[link(name="user32")]
extern "system" {
    fn CreateWindowStationW(name:*const u16, flags:u32, access:u32, sa:&Security)->H;
    fn OpenWindowStationW(name:*const u16, inherit:i32, access:u32)->H;
    fn CloseWindowStation(station:H)->i32;
    fn GetProcessWindowStation()->H;
    fn SetProcessWindowStation(station:H)->i32;
    fn GetUserObjectInformationW(h:H, index:i32, buf:*mut u32, bytes:u32, used:&mut u32)->i32;
    fn CreateDesktopW(name:*const u16, device:H, mode:H, flags:u32, access:u32, sa:H)->H;
    fn CloseDesktop(d:H)->i32;
    fn GetThreadDesktop(tid:u32)->H;
    fn SetThreadDesktop(d:H)->i32;
    fn CreateWindowExW(ex:u32,class:*const u16,title:*const u16,style:u32,x:i32,y:i32,w:i32,h:i32,
                       parent:H,menu:H,instance:H,param:H)->H;
    fn DestroyWindow(w:H)->i32;
    fn GetDC(w:H)->H;
    fn ReleaseDC(w:H,dc:H)->i32;
    fn PrintWindow(w:H,dc:H,flags:u32)->i32;
    fn SendMessageW(w:H,msg:u32,wp:H,lp:H)->H;
    fn SetWindowTextW(w:H,text:*const u16)->i32;
}
#[link(name="gdi32")]
extern "system" {
    fn CreateCompatibleDC(dc:H)->H;
    fn CreateCompatibleBitmap(dc:H,w:i32,h:i32)->H;
    fn SelectObject(dc:H,obj:H)->H;
    fn GetPixel(dc:H,x:i32,y:i32)->u32;
    fn DeleteObject(obj:H)->i32;
    fn DeleteDC(dc:H)->i32;
}
#[link(name="ole32")]
extern "system" { fn CoCreateGuid(id:&mut u128)->i32; }
fn wide(s:&str)->Vec<u16>{s.encode_utf16().chain([0]).collect()}
#[track_caller]
fn check(ok:i32){assert_ne!(ok,0,"{}",io::Error::last_os_error());}
#[track_caller]
fn handle(h:H)->H{assert_ne!(h,0,"{}",io::Error::last_os_error());h}
unsafe fn visible(h:H)->bool {
    let mut flags=[0u32;3];
    let mut used=0;
    check(GetUserObjectInformationW(h,1,flags.as_mut_ptr(),12,&mut used));
    assert_eq!(used,12);
    flags[2]&1!=0
}
unsafe fn verify_station(h:H) {
    assert!(!visible(h),"interactive station");
}
unsafe fn token_info()->(bool,String) {
    let mut token=0;
    check(OpenProcessToken(-1,8,&mut token));
    let mut used=0;
    let mut elevated=0u32;
    check(GetTokenInformation(token,20,(&mut elevated as *mut u32).cast(),4,&mut used));
    let mut user=[0usize;128];
    check(GetTokenInformation(token,1,user.as_mut_ptr().cast(),1024,&mut used));
    check(CloseHandle(token));
    let mut text=0;
    check(ConvertSidToStringSidW(user[0] as H,&mut text));
    let p=text as *const u16;
    let mut n=0;
    while *p.add(n)!=0 { n+=1; }
    let sid=String::from_utf16(std::slice::from_raw_parts(p,n)).unwrap();
    LocalFree(text);
    (elevated!=0,sid)
}
unsafe fn create(name:*const u16,sid:&str,hosts:bool)->io::Result<()> {
    // This new object only. Host mode also admits SYSTEM for process initialization.
    // A child initialized directly on this new station needs USER32 access
    // for its private atoms, attributes and clipboard. Never alter WinSta0.
    let grant=if hosts { "D:P(A;;GA;;;SY)(A;;GA;;;".to_owned() } else { format!("D:P(A;;0x{ACCESS:x};;;") };
    let acl=wide(&format!("{grant}{sid})S:(ML;;NW;;;ME)"));
    let mut descriptor=0;
    check(ConvertStringSecurityDescriptorToSecurityDescriptorW(acl.as_ptr(),1,&mut descriptor,0));
    let sa=Security{size:24,descriptor,inherit:0};
    let station=CreateWindowStationW(name,1,ACCESS,&sa);
    let error=io::Error::last_os_error();
    LocalFree(descriptor);
    if station==0{return Err(error);}
    // This helper never binds to the station. The unelevated client must verify
    // non-interactivity before binding and again before creating its desktop.
    sleep(Duration::from_secs(15));
    check(CloseWindowStation(station));
    Ok(())
}
// Only our own STATIC window. Never take a screen DC or persist image data.
unsafe fn capture(w:H,method:&str)->io::Result<Vec<u32>> {
    let src=handle(GetDC(w));
    let dc=handle(CreateCompatibleDC(src));
    let bmp=handle(CreateCompatibleBitmap(src,128,32));
    let old=handle(SelectObject(dc,bmp));
    let result=(|| {
        match method {
            "PrintWindow"|"PrintWindowFull"|"PrintWhole"|"PrintWholeFull" => {
                if cfg!(simulate_print_failure) { return Err(io::Error::other("simulated failure")); }
                SetLastError(0);
                if PrintWindow(w,dc,match method {"PrintWindowFull"=>3,"PrintWholeFull"=>2,"PrintWhole"=>0,_=>1})==0 {
                    let e=io::Error::last_os_error();
                    return Err(if e.raw_os_error()==Some(0) {
                        io::Error::other("PrintWindow returned FALSE without an error code")
                    } else { e });
                }
            }
            "WM_PRINTCLIENT" => { SendMessageW(w,0x318,dc,0x0c); }
            "WM_PRINT" => { SendMessageW(w,0x317,dc,0x0c); }
            _ => unreachable!(),
        }
        let mut pixels=Vec::with_capacity(4096);
        for y in 0..32 {for x in 0..128 {
            let px=GetPixel(dc,x,y);
            if px==u32::MAX { return Err(io::Error::other("GetPixel failed")); }
            pixels.push(px);
        }}
        Ok(pixels)
    })();
    SelectObject(dc,old);
    check(DeleteObject(bmp));
    check(DeleteDC(dc));
    check(ReleaseDC(w,src));
    result
}
unsafe fn measure(w:H,method:&str)->io::Result<bool> {
    let frame=|text:&str| {
        check(SetWindowTextW(w,wide(text).as_ptr()));
        capture(w,method)
    };
    let a=frame("")?;
    let b=frame("QuietControl")?;
    let c=frame("")?;
    let changed=a.iter().zip(&b).filter(|(x,y)|x!=y).count();
    println!("{method} changed={changed} restored={}",a==c);
    Ok(changed>20 && changed<4096 && a==c)
}
unsafe fn test(station:H) {
    let original=handle(GetProcessWindowStation());
    let tid=GetCurrentThreadId();
    let before=handle(GetThreadDesktop(tid));
    if station!=0 {
        verify_station(station);
        check(SetProcessWindowStation(station));
        assert_eq!(GetProcessWindowStation(),station);
        verify_station(station);
    }
    let mut guid=0u128;
    assert_eq!(CoCreateGuid(&mut guid),0);
    let desktop=handle(CreateDesktopW(wide(&format!("QuietControl-{guid:032x}")).as_ptr(),0,0,0,0xc7,0));
    check(SetThreadDesktop(desktop));
    assert_eq!(GetThreadDesktop(tid),desktop);
    let mut input=1;
    let mut used=0;
    check(GetUserObjectInformationW(desktop,6,&mut input,4,&mut used));
    assert_eq!((input,used),(0,4));
    println!("isolated desktop, separate station={}, elevated=false",station!=0);
    let w=handle(CreateWindowExW(0,wide("STATIC").as_ptr(),wide("").as_ptr(),
        0x90000000,10,10,128,32,0,0,0,0));
    let mut passed=false;
    for method in ["PrintWindow","WM_PRINTCLIENT","WM_PRINT"] {
        match measure(w,method) {
            Ok(valid)=>passed |= valid,
            Err(e)=>eprintln!("{method} failed: {e}"),
        }
    }
    check(DestroyWindow(w));
    check(SetThreadDesktop(before));
    check(CloseDesktop(desktop));
    if station!=0 {
        check(SetProcessWindowStation(original));
        check(CloseWindowStation(station));
    }
    assert!(passed,"no verified change");
}
fn main()->io::Result<()> {
    // A hidden creator has no console. Preserve the failure location for its caller.
    std::panic::set_hook(Box::new(|info| {
        eprintln!("{info}");
        std::process::exit(10000 + info.location().map_or(0, |loc| loc.line() as i32));
    }));
    assert_eq!(size_of::<H>(),8);
    let args:Vec<_>=env::args().skip(1).collect();
    unsafe {
        let (elevated,sid)=token_info();
        if args==["--desktop"] {
            assert!(!elevated);
            let current=handle(OpenWindowStationW(wide("WinSta0").as_ptr(),0,WINSTA_READATTRIBUTES));
            assert!(visible(current));
            check(CloseWindowStation(current));
            test(0);
            return Ok(());
        }
        assert!(args.len()==2 && args[1].len()==32 && args[1].bytes().all(|b|b.is_ascii_hexdigit()));
        let name=wide(&format!("QCProbe-{}",args[1]));
        match args[0].as_str() {
            "--create"|"--create-host"=>if let Err(error)=create(name.as_ptr(),&sid,args[0]=="--create-host") {
                eprintln!("CreateWindowStationW: {error}");
                std::process::exit(20000+error.raw_os_error().unwrap_or(0));
            },
            "--test"|"--closed"=>{
                assert!(!elevated);
                let s=OpenWindowStationW(name.as_ptr(),0,ACCESS);
                if args[0]=="--closed" {
                    assert_eq!(s,0);
                    assert_eq!(io::Error::last_os_error().raw_os_error(),Some(2));
                    println!("station released");
                } else { test(handle(s)); }
            }
            _=>panic!("unknown mode"),
        }
    }
    Ok(())
}
