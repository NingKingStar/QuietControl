//! A decorative background for the private desktop. No Explorer, shell
//! extensions, screen capture, remote images or foreground input.
use super::*;
use std::{cell::RefCell, sync::OnceLock};

#[repr(C)]
#[derive(Default)]
struct LocalTime { year:u16, month:u16, weekday:u16, day:u16, hour:u16, minute:u16, second:u16, ms:u16 }
#[link(name="kernel32")]
extern "system" {fn GetLocalTime(time:*mut LocalTime);}
#[link(name="user32")]
extern "system" {
    fn GetClassLongPtrW(h:H,index:i32)->H;
    fn DrawIconEx(dc:H,x:i32,y:i32,icon:H,w:i32,h:i32,frame:u32,brush:H,flags:u32)->i32;
    fn CopyIcon(icon:H)->H;
    fn DestroyIcon(icon:H)->i32;
    fn DrawTextW(dc:H,text:*const u16,n:i32,rect:*mut Rect,flags:u32)->i32;
    fn InvalidateRect(hwnd:H,rect:*const Rect,erase:i32)->i32;
}
#[link(name="gdi32")]
extern "system" {
    fn StretchDIBits(dc:H,x:i32,y:i32,w:i32,h:i32,sx:i32,sy:i32,sw:i32,sh:i32,
        data:*const u8,info:*const BitmapInfo,mode:u32,rop:u32)->i32;
    fn SetStretchBltMode(dc:H,mode:i32)->i32;
    fn SetBrushOrgEx(dc:H,x:i32,y:i32,prev:*mut Point)->i32;
    fn SetBkMode(dc:H,mode:i32)->i32;
    fn SetTextColor(dc:H,color:u32)->u32;
    fn CreateFontW(h:i32,w:i32,angle:i32,rotation:i32,weight:i32,italic:u32,underline:u32,
        strike:u32,charset:u32,out:u32,clip:u32,quality:u32,pitch:u32,face:*const u16)->H;
}

struct Icon(H);
impl Drop for Icon { fn drop(&mut self){ if self.0!=0 {unsafe{DestroyIcon(self.0);}} } }
thread_local! { static ICONS:RefCell<Vec<Icon>>=const{RefCell::new(Vec::new())}; }
pub(super) fn set_icons(h:H,clients:&[Client]){
    // Copy only class icons of pre-verified windows. Never send WM_GETICON
    // into an app that may have its UI thread busy.
    ICONS.with(|slot|{
        let mut icons=slot.borrow_mut();
        icons.clear();
        for c in clients.iter().take(16) {
            let icon=unsafe{GetClassLongPtrW(c.hwnd,-14)};
            icons.push(Icon(if icon==0 {0} else {unsafe{CopyIcon(icon)}}));
        }
    });
    refresh(h);
}
pub(super) fn bar(h:i32)->i32{ (h/16).clamp(26,50) }
pub(super) fn refresh(hwnd:H){
    unsafe{
        let mut r=Rect::default();
        if GetClientRect(hwnd,&mut r)!=0 {
            r.top=r.bottom-bar(r.bottom);
            InvalidateRect(hwnd,&r,0);
        }
    }
}

// A single small, original, cached gradient. Repaint on expose/resize only.
const W:i32=512;
const Y:i32=288;
fn background()->&'static [u32]{
    static DATA:OnceLock<Vec<u32>>=OnceLock::new();
    DATA.get_or_init(||{
        let mut data=Vec::with_capacity((W*Y) as usize);
        for y in 0..Y {
            let v=y as f64 / Y as f64;
            for x in 0..W {
                let u=x as f64 / W as f64;
                let a=u-0.67;
                let b=v-0.42;
                let glow=(1.-a*a*1.7-b*b).max(0.);
                let mut rgb=[8.+18.*glow,22.+57.*glow,61.+106.*glow];
                for &(mid,tilt,k,col) in &[
                    (0.53,0.45,2.65,[55.,196.,240.]),
                    (0.56,0.70,2.23,[16.,118.,246.]),
                    (0.63,0.99,1.22,[39.,81.,210.]),
                    (0.78,0.86,0.67,[19.,48.,137.])
                ] {
                    let delta=v-(mid-a*tilt-a*a*k+0.09*(6.*a).sin());
                    if delta>0. {
                        let shine=(1.-delta*68.).max(0.)*44.;
                        for i in 0..3 {rgb[i]=col[i]*(0.55+0.45*glow)/(1.+delta*4.)+shine;}
                    }
                }
                let c=|n:usize|rgb[n].clamp(0.,255.) as u32;
                data.push(c(0)<<16|c(1)<<8|c(2));
            }
        }
        data
    })
}

unsafe fn block(dc:H,brush:H,x:i32,y:i32,w:i32,h:i32,color:u32){
    SetDCBrushColor(dc,color);
    FillRect(dc,&Rect{left:x,top:y,right:x+w,bottom:y+h},brush);
}

pub(super) unsafe fn draw(hwnd:H,dc:H,patch:Rect){
    let mut area=Rect::default();
    if GetClientRect(hwnd,&mut area)==0 || area.right<1 || area.bottom<1 || dc==0 {return;}
    let (w,h)=(area.right,area.bottom);
    let strip=bar(h);
    let bottom=h-strip;
    if patch.top<bottom && bottom>0 {
        let info=BitmapInfo{size:40,width:W,height:-Y,planes:1,bpp:32,..Default::default()};
        SetStretchBltMode(dc,4);
        SetBrushOrgEx(dc,0,0,null_mut());
        StretchDIBits(dc,0,0,w,bottom,0,0,W,Y,background().as_ptr().cast(),&info,0,0x00cc0020);
    }
    if patch.bottom<=bottom {return;}
    let brush=GetStockObject(18);
    block(dc,brush,0,bottom,w,strip,0x32190f);
    block(dc,brush,0,bottom,w,1,0x704d37);
    let size=strip*3/5;
    let top=bottom+(strip-size)/2;
    ICONS.with(|slot|{
        let icons=slot.borrow();
        let n=(icons.len() as i32).min(((w-130)/strip-1).max(0));
        let origin=w/2-(n+1)*strip/2+(strip-size)/2;
        let half=(size-1)/2;
        for i in 0..4 {
            block(dc,brush,origin+(i%2)*(half+1),top+(i/2)*(half+1),half,half,0xffb654);
        }
        for (i,icon) in icons.iter().take(n as usize).enumerate(){
            let x=origin+(i as i32+1)*strip;
            if icon.0==0 || DrawIconEx(dc,x,top,icon.0,size,size,0,0,3)==0{
                block(dc,brush,x,top+1,size,size-2,0xf4e8e1);
                block(dc,brush,x,top+1,size,4,0xff9155);
                block(dc,brush,x+3,top+7,size-6,2,0xcdb4a9);
            }
            block(dc,brush,x+size/4,h-3,size/2,2,if i==0{0xffd57c}else{0xb69783});
        }
    });
    let mut t=LocalTime::default();
    GetLocalTime(&mut t);
    let text=wide(&format!("{:02}:{:02}",t.hour,t.minute));
    let font=CreateFontW(-(strip*2/5),0,0,0,450,0,0,0,1,0,0,5,0,wide("Segoe UI").as_ptr());
    if font!=0{
        let old=SelectObject(dc,font);
        SetTextColor(dc,0xfbf5f0);
        SetBkMode(dc,1);
        let mut r=Rect{left:w-85,top:bottom,right:w-12,bottom:h};
        DrawTextW(dc,text.as_ptr(),5,&mut r,0x26);
        SelectObject(dc,old);
        DeleteObject(font);
    }
}
