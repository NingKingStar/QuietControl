// Local Windows x64 comparison with desktop.rs. Compile with Framework csc
// /target:winexe /platform:x64 /optimize+. Use hidden, redirected stdio only.
// Each test owns an independent, non-input desktop. No external targets.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class DesktopProbe {
    const uint Wake=0x8001, NoActivate=0x08000000;
    const int Button=1, Counter=2;
    const string FixtureClass="QuietRustTestCounter", BackdropClass="QuietRustTestBackground";
    static readonly IntPtr Zero=IntPtr.Zero;
    static readonly uint Pid=GetCurrentProcessId();
    static readonly WindowProc FixtureCallback=FixtureProc, BackgroundCallback=BackgroundProc;
    static readonly AutoResetEvent SlotFree=new AutoResetEvent(true);
    static string desktopId,desktopName,command;
    static IntPtr desktop,module,background,window,button,label;

    delegate IntPtr WindowProc(IntPtr hwnd,uint msg,IntPtr wp,IntPtr lp);
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct WndClass {
        internal uint style;
        internal WindowProc proc;
        internal int classExtra,windowExtra;
        internal IntPtr instance,icon,cursor,brush,menu;
        internal string name;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Msg {
        internal IntPtr hwnd;
        internal uint id;
        internal IntPtr wp,lp;
        internal uint time;
        internal int x,y;
        internal uint reserved;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { internal int left,top,right,bottom; }
    [StructLayout(LayoutKind.Sequential,Size=72)] // PAINTSTRUCT x64, including rgbReserved
    struct Paint {
        internal IntPtr dc;
        internal int erase;
        internal Rect area;
        internal int restore,incremental;
    }
    const string User="user32.dll";
    [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    [DllImport("gdi32.dll")] static extern IntPtr GetStockObject(int index);
    [DllImport("gdi32.dll")] static extern uint SetDCBrushColor(IntPtr dc,int color);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern IntPtr CreateDesktop(
        string name,IntPtr device,IntPtr mode,int flags,int access,IntPtr security);
    [DllImport(User,SetLastError=true)] static extern bool CloseDesktop(IntPtr desk);
    [DllImport(User)] static extern bool SetThreadDesktop(IntPtr desk);
    [DllImport(User)] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport(User)] static extern bool GetUserObjectInformationW(IntPtr h,int field,out int value,int bytes,out int used);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(
        IntPtr h,int field,StringBuilder name,int bytes,out int used);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern ushort RegisterClass(ref WndClass wc);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern bool UnregisterClass(string name,IntPtr instance);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(
        uint ex,string cls,string text,uint style,int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr param);
    [DllImport(User)] static extern bool DestroyWindow(IntPtr hwnd);
    [DllImport(User)] static extern bool ShowWindow(IntPtr hwnd,int mode);
    [DllImport(User)] static extern bool UpdateWindow(IntPtr hwnd);
    [DllImport(User)] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport(User)] static extern bool GetClientRect(IntPtr hwnd,out Rect rect);
    [DllImport(User)] static extern IntPtr BeginPaint(IntPtr hwnd,out Paint paint);
    [DllImport(User)] static extern bool EndPaint(IntPtr hwnd,ref Paint paint);
    [DllImport(User)] static extern int FillRect(IntPtr dc,ref Rect rect,IntPtr brush);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern IntPtr DefWindowProc(IntPtr hwnd,uint msg,IntPtr wp,IntPtr lp);
    [DllImport(User)] static extern IntPtr GetDlgItem(IntPtr hwnd,int id);
    [DllImport(User)] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
    [DllImport(User)] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int len);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern bool SetWindowText(IntPtr hwnd,string text);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hwnd,uint msg,IntPtr wp,IntPtr lp);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern bool PeekMessage(out Msg msg,IntPtr hwnd,uint first,uint last,uint remove);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern int GetMessage(out Msg msg,IntPtr hwnd,uint first,uint last);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern IntPtr DispatchMessage(ref Msg msg);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern bool PostThreadMessage(uint thread,uint id,IntPtr wp,IntPtr lp);

    static void Require(bool ok,string reason) {
        if(!ok) throw new InvalidOperationException(reason);
    }
    static void Verify(IntPtr desk) {
        int input,used;
        var actual=new StringBuilder(80);
        Require(desk!=Zero && GetUserObjectInformationW(desk,6,out input,4,out used) &&
            used==4 && input==0 && GetUserObjectInformation(desk,2,actual,160,out used) &&
            used==(desktopName.Length+1)*2 && actual.ToString()==desktopName,"desktop");
    }
    static bool Owned(IntPtr h) {
        uint pid;
        return h!=Zero && GetWindowThreadProcessId(h,out pid)==GetCurrentThreadId() && pid==Pid && IsWindowVisible(h);
    }
    static bool Count(IntPtr h,out uint n) {
        n=0;
        var text=new StringBuilder(16);
        return Owned(h) && GetWindowText(h,text,text.Capacity)>0 && UInt32.TryParse(text.ToString(),out n);
    }

    // Same integer formulas, drawing order and invalid region as desktop.rs.
    static void Fill(IntPtr dc,IntPtr brush,int left,int top,int right,int bottom,int r,int g,int b) {
        var rect=new Rect {left=left,top=top,right=right,bottom=bottom};
        SetDCBrushColor(dc,r | g<<8 | b<<16);
        FillRect(dc,ref rect,brush);
    }
    static IntPtr BackgroundProc(IntPtr hwnd,uint msg,IntPtr wp,IntPtr lp) {
        if(msg!=0x0f) return DefWindowProc(hwnd,msg,wp,lp);
        Paint paint;
        IntPtr dc=BeginPaint(hwnd,out paint);
        try {
            var brush=GetStockObject(18); // DC_BRUSH
            Rect area;
            if(dc!=Zero && brush!=Zero && GetClientRect(hwnd,out area)) {
                int w=area.right,h=area.bottom;
                for(int y=paint.area.top;y<Math.Min(paint.area.bottom,h-32);y++) {
                    int k=y*100/Math.Max(h,1);
                    Fill(dc,brush,0,y,w,y+1,18+k,68+k,145+k);
                }
                for(int x=paint.area.left;x<paint.area.right;x++) {
                    int t=x*256/Math.Max(w,1);
                    int ridge=h*(222-t/3-(t-80)*(t-80)/440)/256;
                    int shore=h*(181+t/3-(t-64)*(t-64)/410)/256;
                    Fill(dc,brush,x,ridge,x+1,h-32,31,105+t/5,202+t/8);
                    Fill(dc,brush,x,shore,x+1,h-32,16,63+t/6,145+t/4);
                }
                Fill(dc,brush,0,h-32,w,h,11,33,66);
            }
        } finally { EndPaint(hwnd,ref paint); }
        return Zero;
    }
    static IntPtr FixtureProc(IntPtr hwnd,uint msg,IntPtr wp,IntPtr lp) {
        if(msg==0x111 && wp.ToInt64()==Button && Owned(hwnd) && Owned(lp) && lp==GetDlgItem(hwnd,Button)) {
            uint n;
            var result=GetDlgItem(hwnd,Counter);
            if(Count(result,out n) && n<UInt32.MaxValue) SetWindowText(result,(n+1).ToString());
            return Zero;
        }
        return DefWindowProc(hwnd,msg,wp,lp);
    }
    static void Open() {
        Require(Owned(background),"background");
        window=CreateWindowEx(NoActivate,FixtureClass,"Local counter",0x10c00000,60,60,360,160,background,Zero,module,Zero);
        Require(window!=Zero,"create-window");
        button=CreateWindowEx(0,"BUTTON","Count",0x50000000,20,30,120,40,window,new IntPtr(Button),module,Zero);
        label=CreateWindowEx(0,"STATIC","0",0x50000000,170,40,100,30,window,new IntPtr(Counter),module,Zero);
        ShowWindow(window,4); // SW_SHOWNOACTIVATE
        Require(Read()==0,"initial-count");
    }
    static uint Read() {
        Require(Owned(window),"fixture-window");
        Require(Owned(button),"fixture-button");
        Require(GetDlgItem(window,Button)==button && GetDlgItem(window,Counter)==label,"fixture-identity");
        uint n;
        Require(Count(label,out n),"label");
        return n;
    }
    static void Close() {
        if(Owned(window)) Require(DestroyWindow(window),"destroy-window");
        window=button=label=Zero;
    }
    static string Bool(bool value) { return value?"true":"false"; }
    static void Report(bool ok) {
        uint count=window==Zero?0:Read();
        bool active=background!=Zero;
        var size=new Rect();
        if(active) Require(Owned(background) && GetClientRect(background,out size) &&
                           size.right>0 && size.bottom>0,"background-client");
        Console.WriteLine("{{\"ok\":{0},\"pid\":{1},\"ready\":{2},\"isolated\":{2},\"paused\":false,\"open\":{3},"+
            "\"count\":{4},\"desktopId\":\"{5}\",\"background\":{6},\"window\":{7},\"width\":{8},\"height\":{9}}}",
            Bool(ok),Pid,Bool(active),Bool(window!=Zero),count,desktopId,background.ToInt64(),window.ToInt64(),size.right,size.bottom);
    }

    // A wakeup by itself cannot issue a command. The single slot is populated
    // only by redirected stdin, and the worker sleeps on GetMessage when idle.
    static void ReadInput(uint tid) {
        for(;;) {
            string line;
            try { line=Console.ReadLine()??"exit"; }
            catch(IOException) { line="exit"; }
            SlotFree.WaitOne();
            Interlocked.Exchange(ref command,line);
            if(!PostThreadMessage(tid,Wake,Zero,Zero) || line=="exit") return;
        }
    }
    static void Worker() {
        uint tid=GetCurrentThreadId();
        Require(SetThreadDesktop(desktop),"bind");
        Verify(GetThreadDesktop(tid));
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        module=GetModuleHandle(null);
        var wc=new WndClass {proc=FixtureCallback,instance=module,brush=new IntPtr(6),name=FixtureClass};
        Require(module!=Zero && RegisterClass(ref wc)!=0,"register-class");
        wc.proc=BackgroundCallback;
        wc.name=BackdropClass;
        wc.brush=Zero;
        Require(RegisterClass(ref wc)!=0,"register-background");
        background=CreateWindowEx(NoActivate,BackdropClass,"",0x90000000,0,0,1280,720,Zero,Zero,module,Zero);
        Require(background!=Zero,"create-background");
        ShowWindow(background,4);
        UpdateWindow(background);
        Verify(GetThreadDesktop(tid));
        Msg msg;
        PeekMessage(out msg,Zero,0,0,0);
        new Thread(()=>ReadInput(tid)) { IsBackground=true }.Start();
        Report(true);
        for(;;) {
            Require(GetMessage(out msg,Zero,0,0)>0,"message-loop");
            if(msg.hwnd!=Zero || msg.id!=Wake) { DispatchMessage(ref msg); continue; }
            string line=Interlocked.Exchange(ref command,null);
            if(line==null) continue;
            SlotFree.Set();
            Verify(GetThreadDesktop(tid));
            bool ok=true;
            switch(line) {
                case "idle": case "status": break;
                case "open":
                    if(window==Zero) Open(); else ok=false;
                    break;
                case "click":
                    if(window==Zero) { ok=false;break; }
                    uint n=Read();
                    Require(n!=UInt32.MaxValue,"counter-limit");
                    Verify(GetThreadDesktop(tid));
                    SendMessage(button,0x00f5,Zero,Zero); // BM_CLICK
                    Require(Read()==n+1,"click-readback");
                    break;
                case "close": Close();break;
                case "exit":
                    Close();
                    Require(Owned(background) && DestroyWindow(background) && UnregisterClass(BackdropClass,module),
                            "destroy-background");
                    background=Zero;
                    Require(UnregisterClass(FixtureClass,module),"unregister");
                    return;
                default: ok=false;break;
            }
            Verify(GetThreadDesktop(tid));
            Report(ok);
        }
    }
    [MTAThread] static int Main(string[] args) {
        try {
            Guid key;
            string raw=Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST");
            Require(args.Length==0 && Environment.Is64BitProcess && raw!=null && raw.Length==32 &&
                    Guid.TryParseExact(raw,"N",out key) && key!=Guid.Empty,"test-only");
            desktopId=Guid.NewGuid().ToString("N");
            desktopName="QuietControl-"+desktopId;
            // No switch rights. Only the GUI thread binds to this desktop.
            desktop=CreateDesktop(desktopName,Zero,Zero,0,0xc7,Zero);
            Require(desktop!=Zero,"create-desktop");
            Exception failure=null;
            try {
                Verify(desktop);
                var worker=new Thread(()=>{
                    try { Worker(); }
                    catch(Exception e) { failure=e; }
                });
                worker.SetApartmentState(ApartmentState.MTA);
                worker.Start();
                worker.Join();
            } finally {
                // A USER helper may retain the desktop until process exit.
                Require(CloseDesktop(desktop) || Marshal.GetLastWin32Error()==170,"close-desktop");
            }
            if(failure!=null) throw failure;
            Report(true);
            return 0;
        } catch(Exception e) {
            string reason=e is InvalidOperationException?e.Message:"probe-error";
            Console.Error.WriteLine("{{\"ok\":false,\"error\":\"{0}\"}}",reason);
            return 1;
        }
    }
}
