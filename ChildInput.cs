using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using NativeUIA;

// Local child worker only. ensureChild is the host's live WTS session/stop check.
// There is no desktop switching, window activation or fallback to the parent.
internal static class ChildInput {
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { internal int Left, Top, Right, Bottom; }

    // x64 INPUT has an eight-byte aligned MOUSEINPUT / KEYBDINPUT union.
    [StructLayout(LayoutKind.Explicit, Size=40)]
    struct Input {
        [FieldOffset(0)] internal uint Type;
        [FieldOffset(10)] internal ushort Scan;
        [FieldOffset(12)] internal uint KeyFlags;
        [FieldOffset(20)] internal uint MouseFlags;
    }

    [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("kernel32.dll")] static extern bool ProcessIdToSessionId(uint pid,out uint session);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(IntPtr obj,int index,out int data,int size,out int length);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window,out Rect bounds);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window,ref Engine.Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window,uint flag);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Engine.Point point);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window,uint command);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window,out Rect bounds);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window,int attribute,out int data,int size);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] static extern uint SendInput(uint count,Input[] inputs,int size);

    static void Require(bool condition,string message) {
        if(!condition) throw new InvalidOperationException(message);
    }

    static void Check(Target w,Action ensureChild) {
        ensureChild();
        uint mine,theirs;
        Require(Environment.Is64BitProcess && ProcessIdToSessionId(GetCurrentProcessId(),out mine)
            && mine!=0 && mine!=WTSGetActiveConsoleSessionId()
            && ProcessIdToSessionId((uint)w.Pid,out theirs) && mine==theirs,
            "目标不在当前非控制台子会话。");
        int active,length;
        Require(GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()),6,out active,4,out length)
            && active!=0,"子会话输入桌面已切换。");
        Engine.Check(w);
        Require(Engine.IsWindowEnabled(w.Handle) && !IsIconic(w.Handle)
            && Engine.GetForegroundWindow()==w.Handle,"目标必须是子会话中可用的前台窗口。");
    }

    static readonly int[] heldKeys={ 0x10,0x11,0x12,0x5B,0x5C,2,4,5,6 }; // Shift, Ctrl, Alt, Win, non-left buttons
    static void InputReady(Target w,bool dragging,Action ensureChild) {
        Check(w,ensureChild);
        foreach(int key in heldKeys)
            Require(GetAsyncKeyState(key)>=0,"修饰键或鼠标按键已按下。");
        Require((GetAsyncKeyState(1)<0)==dragging,"鼠标左键状态冲突。");
    }

    static Rectangle Client(Target w) {
        Rect r;
        var p=new Engine.Point();
        Require(GetClientRect(w.Handle,out r) && ClientToScreen(w.Handle,ref p) && r.Right>0 && r.Bottom>0,
            "无法确定客户区大小。");
        return new Rectangle(p.X,p.Y,r.Right,r.Bottom);
    }

    static void CheckHit(Target w,int x,int y) {
        var h=WindowFromPoint(new Engine.Point {X=x,Y=y});
        int pid;
        Require(h!=IntPtr.Zero && GetAncestor(h,2)==w.Handle && Engine.IsWindowEnabled(h)
            && Engine.GetWindowThreadProcessId(h,out pid)!=0 && pid==w.Pid,"目标位置被遮挡或不可用。");
    }

    // Also account for disabled overlays which WindowFromPoint can skip.
    static void Uncovered(Target w,Rectangle area) {
        int budget=1024;
        for(var h=GetWindow(w.Handle,3);h!=IntPtr.Zero;h=GetWindow(h,3)) { // GW_HWNDPREV
            Require(--budget>0,"窗口层级不稳定。");
            if(!Engine.IsWindowVisible(h) || IsIconic(h)) continue;
            Rect r;
            Require(GetWindowRect(h,out r),"窗口发生变化。");
            if(!area.IntersectsWith(Rectangle.FromLTRB(r.Left,r.Top,r.Right,r.Bottom))) continue;
            int cloaked;
            Require(DwmGetWindowAttribute(h,14,out cloaked,4)==0 && cloaked!=0,"目标区域被其他窗口覆盖。");
        }
    }

    static void Send(params Input[] inputs) {
        Require(SendInput((uint)inputs.Length,inputs,Marshal.SizeOf(typeof(Input)))==inputs.Length,
            "输入未完全送达，请先核对界面，不要重放。");
    }

    static void Move(Target w,Rectangle area,int x,int y,bool dragging,Action ensureChild) {
        InputReady(w,dragging,ensureChild);
        Require(Client(w)==area && area.Contains(x,y),"目标位置或窗口尺寸发生变化。");
        CheckHit(w,x,y);
        Uncovered(w,new Rectangle(x,y,1,1));
        Require(SetCursorPos(x,y),"子会话指针无法移动。");
        Engine.Point actual;
        Require(Engine.GetCursorPos(out actual) && actual.X==x && actual.Y==y,"子会话指针位置不符。");
        Require(Client(w)==area,"移动时窗口已变化。");
        CheckHit(w,x,y);
        InputReady(w,dragging,ensureChild);
    }

    internal static void Click(Target w,int x,int y,Action ensureChild) {
        Drag(w,x,y,x,y,ensureChild);
    }

    internal static void Drag(Target w,int x,int y,int endX,int endY,Action ensureChild) {
        Check(w,ensureChild);
        var area=Client(w);
        Require(x>=0 && x<area.Width && y>=0 && y<area.Height && endX>=0 && endX<area.Width
            && endY>=0 && endY<area.Height,"坐标超出客户区。");
        x+=area.X; y+=area.Y; endX+=area.X; endY+=area.Y;
        CheckHit(w,endX,endY);
        Move(w,area,x,y,false,ensureChild);
        Send(new Input { MouseFlags=2 }); // LEFTDOWN
        try {
            int distance=Math.Max(Math.Abs(endX-x),Math.Abs(endY-y));
            int steps=Math.Min((distance+7)/8,48);
            for(int i=1;i<=steps;i++) {
                Thread.Sleep(10);
                Move(w,area,x+(endX-x)*i/steps,y+(endY-y)*i/steps,true,ensureChild);
            }
        } finally {
            // Even when cancellation has fired, release only the button we pressed.
            Send(new Input { MouseFlags=4 }); // LEFTUP
        }
    }

    internal static void Type(Target w,string text,Action ensureChild) {
        InputReady(w,false,ensureChild);
        Require(!string.IsNullOrEmpty(text),"需要输入文本。");
        foreach(char c in text) Require(!char.IsControl(c),"不支持控制字符。");
        new System.Text.UnicodeEncoding(false,false,true).GetByteCount(text);
        var client=(IUIAutomation2)new CUIAutomation8();
        client.AutoSetFocus=0;
        var root=client.ElementFromHandle(w.Handle);
        var walker=client.RawViewWalker;
        var first=client.GetFocusedElement();
        for(int start=0;start<text.Length;) {
            var current=client.GetFocusedElement();
            Require(first!=null && current!=null && client.CompareElements(first,current)!=0
                && current.CurrentProcessId==w.Pid && current.CurrentHasKeyboardFocus!=0
                && current.CurrentIsEnabled!=0 && current.CurrentIsPassword==0,"输入焦点不明、已变化或是密码框。");
            // A nested child can be marked non-password inside a protected editor.
            var parent=current;
            while(parent!=null && client.CompareElements(parent,root)==0) {
                parent=walker.GetParentElement(parent);
                Require(parent!=null && parent.CurrentIsPassword==0,"无法确认输入控件属于目标窗口或其父控件受保护。");
            }
            int end=Math.Min(start+16,text.Length);
            if(char.IsHighSurrogate(text[end-1])) end--;
            var events=new Input[2*(end-start)];
            for(int i=start;i<end;i++) {
                events[2*(i-start)]=new Input {Type=1,Scan=text[i],KeyFlags=4}; // KEYEVENTF_UNICODE
                events[2*(i-start)+1]=new Input {Type=1,Scan=text[i],KeyFlags=6};
            }
            InputReady(w,false,ensureChild);
            Send(events);
            start=end;
        }
    }

    internal static byte[] Screenshot(Target w,Action ensureChild) {
        Check(w,ensureChild);
        var area=Client(w);
        CheckHit(w,area.Left,area.Top);
        CheckHit(w,area.Right-1,area.Bottom-1);
        Uncovered(w,area);
        using(var bitmap=new Bitmap(area.Width,area.Height,PixelFormat.Format24bppRgb))
        using(var stream=new MemoryStream()) {
            using(var g=Graphics.FromImage(bitmap))
                g.CopyFromScreen(area.Location,Point.Empty,area.Size,CopyPixelOperation.SourceCopy);
            Check(w,ensureChild);
            Require(Client(w)==area,"截图期间窗口发生变化。");
            Uncovered(w,area);
            bitmap.Save(stream,ImageFormat.Png);
            return stream.ToArray();
        }
    }
}
