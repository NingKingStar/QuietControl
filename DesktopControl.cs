using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using NativeUIA;

// For the one local, isolated test instance only. All coordinates are client
// pixels. These methods never address the system pointer, keyboard or clipboard.
internal sealed class DesktopControl {
    [StructLayout(LayoutKind.Sequential)] struct Rect { internal int left,top,right,bottom; }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w,out Rect r);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr w,IntPtr dc,uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w,int kind);
    [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr w,Engine.Point pt,int flags);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr w,ref Engine.Point p);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr w,ref Engine.Point p);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr w,StringBuilder name,int n);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(
        IntPtr w,int msg,IntPtr wp,IntPtr lp,int flags,int timeout,out IntPtr result);
    readonly LocalDesktop session;
    readonly Target target;
    readonly IntPtr root;
    internal DesktopControl(LocalDesktop desktop,Target window) {
        session=desktop;
        target=window;
        root=window.Handle;
    }
    static void Need(bool ok,string reason) { LocalDesktop.Require(ok,reason); }
    void Check(IntPtr h) {
        session.Check(target);
        int pid;
        Need(Engine.IsWindowEnabled(root) && !IsIconic(root) && h!=IntPtr.Zero &&
            (h==root || GetAncestor(h,2)==root) && Engine.IsWindowVisible(h) && Engine.IsWindowEnabled(h)
            && Engine.GetWindowThreadProcessId(h,out pid)!=0 && pid==target.Pid,
            "窗口或控件不可用。若出现对话框，请重新列出窗口。");
    }
    static Size Client(IntPtr h) {
        Rect r;
        Need(GetClientRect(h,out r) && r.right>0 && r.bottom>0 && r.right<32768 && r.bottom<32768,
            "无法确定窗口客户区。");
        return new Size(r.right,r.bottom);
    }
    internal int[] Center(Item item) {
        if(item.Action==null) return null;
        try {
            var r=item.Element.CurrentBoundingRectangle;
            if(r.right<=r.left || r.bottom<=r.top) return null;
            var p=new Engine.Point { X=r.left+(r.right-r.left)/2,Y=r.top+(r.bottom-r.top)/2 };
            if(!ScreenToClient(root,ref p)) return null;
            Size size=Client(root);
            return p.X>=0 && p.Y>=0 && p.X<size.Width && p.Y<size.Height ? new[]{p.X,p.Y}:null;
        } catch(COMException) { return null; }
    }
    static Engine.Point Local(IntPtr from,IntPtr to,Engine.Point p) {
        if(from!=to) Need(ClientToScreen(from,ref p) && ScreenToClient(to,ref p),"坐标换算失败。");
        var size=Client(to);
        Need(p.X>=0 && p.Y>=0 && p.X<size.Width && p.Y<size.Height,"坐标超出客户区。");
        return p;
    }
    IntPtr Hit(int x,int y) {
        var p=new Engine.Point{X=x,Y=y};
        var h=root;
        for(int i=0;i<32;i++) {
            Check(h);
            var next=ChildWindowFromPointEx(h,Local(root,h,p),1|4); // skip invisible and transparent
            if(next==h) return h;
            h=next;
        }
        throw new InvalidOperationException("无法确定控件层级。");
    }
    internal Size SizeNow { get { return Client(root); } }
    internal sealed class HitPoint {
        internal IntPtr Handle;
        internal int Id;
        internal string ClassName;
        internal Size RootSize,ControlSize;
        internal Engine.Point Point;
    }
    internal HitPoint Locate(int x,int y) {
        IntPtr h=Hit(x,y);
        var cls=new StringBuilder(128);
        Need(GetClassName(h,cls,128)>0,"无法读取控件类型。");
        return new HitPoint { Handle=h,Id=GetDlgCtrlID(h),ClassName=cls.ToString(),
            RootSize=Client(root),ControlSize=Client(h),Point=Local(root,h,new Engine.Point{X=x,Y=y}) };
    }
    internal void Recheck(HitPoint old,int x,int y) {
        var now=Locate(x,y);
        Need(old.Handle==now.Handle && old.Id==now.Id && old.ClassName==now.ClassName &&
             old.RootSize==now.RootSize && old.ControlSize==now.ControlSize &&
             old.Point.Equals(now.Point),"目标位置或控件已改变，请重新读取。");
        session.CheckInput(target);
    }
    void Send(IntPtr h,int msg,IntPtr wp,IntPtr lp) {
        Check(h);
        session.CheckInput(target);
        IntPtr result;
        if(SendMessageTimeout(h,msg,wp,lp,0x23,1200,out result)==IntPtr.Zero)
            throw new TimeoutException("应用已超时或退出，本次测试结束。操作可能已生效，勿重试。");
    }
    void Mouse(IntPtr h,int msg,int buttons,int x,int y) {
        var pt=Local(root,h,new Engine.Point{X=x,Y=y});
        Send(h,msg,new IntPtr(buttons),new IntPtr((pt.Y<<16)|pt.X));
    }
    internal HitPoint PreflightDrag(int x,int y,int endX,int endY) {
        var point=Locate(x,y);
        IntPtr h=point.Handle;
        Need(Hit(endX,endY)==h,"仅支持在同一控件内拖动。");
        if(session.CharacterMap) {
            // On Windows 11 even Select may change the clipboard sequence.
            int id=GetDlgCtrlID(h);
            Need(id!=102 && id!=103,"为保护主桌面剪贴板，已禁用字符映射表的选择和复制按钮。");
        }
        int distance=Math.Max(Math.Abs(endX-x),Math.Abs(endY-y));
        int steps=Math.Min(48,(distance+7)/8);
        for(int i=1;i<steps;i++)
            Need(Hit(x+(endX-x)*i/steps,y+(endY-y)*i/steps)==h,"拖动路径经过其他控件。");
        return point;
    }
    internal void Drag(int x,int y,int endX,int endY,HitPoint expected=null) {
        var point=expected??PreflightDrag(x,y,endX,endY);
        IntPtr h=point.Handle;
        int distance=Math.Max(Math.Abs(endX-x),Math.Abs(endY-y));
        Recheck(point,x,y);
        if(distance==0 && (point.ClassName=="Button" || point.ClassName.StartsWith("WindowsForms10.BUTTON."))) {
            Send(h,0xf5,IntPtr.Zero,IntPtr.Zero); // BM_CLICK
            return;
        }
        int steps=Math.Min(48,(distance+7)/8);
        Mouse(h,0x200,0,x,y);
        Recheck(point,x,y);
        Mouse(h,0x201,1,x,y);
        try {
            for(int i=1;i<=steps;i++) {
                Thread.Sleep(4);
                int a=x+(endX-x)*i/steps,b=y+(endY-y)*i/steps;
                Need(Hit(a,b)==h && Client(root)==point.RootSize && Client(h)==point.ControlSize,"拖动时控件发生变化。");
                Mouse(h,0x200,1,a,b);
            }
            Recheck(point,x,y);
            Need(Hit(endX,endY)==h,"拖动终点已变化。");
            Mouse(h,0x202,0,endX,endY);
        } catch(TimeoutException) { throw; }
        catch {
            // Cancel capture instead of sending a click after a stop or popup.
            Check(h);
            IntPtr unused;
            if(SendMessageTimeout(h,0x1f,IntPtr.Zero,IntPtr.Zero,0x23,200,out unused)==IntPtr.Zero)
                throw new TimeoutException("无法核实拖动取消，已结束测试。");
            throw;
        }
    }
    internal static void ValidateText(string text) {
        Need(text.Length<=2048,"单次最多写入 2048 个字符。");
        foreach(char c in text) Need(!char.IsControl(c),"仅支持普通单行文本。");
        new UnicodeEncoding(false,false,true).GetByteCount(text);
    }
    internal void Type(int x,int y,string text,HitPoint expected=null,Item editor=null) {
        ValidateText(text);
        var point=expected??Locate(x,y);
        IntPtr h=point.Handle;
        var item=editor??Editor(h);
        var e=item.Element;
        Engine.Run(target,item,text,()=>Recheck(point,x,y));
        string actual=Engine.State(e,"写入");
        // RichEdit exposes the mandatory final paragraph mark through UIA.
        bool finalParagraph=(e.CurrentClassName??"").StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase)
            && actual==text+"\r";
        Need(actual==text || finalParagraph,"无法核实文本写入结果，请检查控件。");
    }
    internal Item Editor(IntPtr h) {
        var client=(IUIAutomation2)new CUIAutomation8();
        client.AutoSetFocus=0;
        var e=client.ElementFromHandle(h);
        Need(e!=null && e.CurrentProcessId==target.Pid && e.CurrentControlType==UIA_ControlTypeIds.UIA_EditControlTypeId
            && e.CurrentIsPassword==0 && e.CurrentIsEnabled!=0,"该位置没有可确认的普通编辑框。");
        return new Item { Client=client,Element=e,Name=e.CurrentName,Id=e.CurrentAutomationId,
            Action="写入",State=Engine.State(e,"写入") };
    }
    internal byte[] Screenshot() {
        Check(root);
        var size=Client(root);
        Need((long)size.Width*size.Height<=4000000,"窗口过大，请缩小窗口后重试。");
        using(var bitmap=new Bitmap(size.Width,size.Height,PixelFormat.Format24bppRgb))
        using(var stream=new MemoryStream()) {
            using(var g=Graphics.FromImage(bitmap)) {
                IntPtr dc=g.GetHdc();
                try { Need(PrintWindow(root,dc,1),"应用不支持客户区绘制。"); }
                finally { g.ReleaseHdc(dc); }
            }
            Check(root);
            Need(size==Client(root),"截图时窗口大小改变。");
            bool varied=false;
            var first=bitmap.GetPixel(0,0);
            for(int y=0;y<size.Height && !varied;y+=7)
                for(int x=0;x<size.Width;x+=7)
                    if(bitmap.GetPixel(x,y)!=first) { varied=true; break; }
            Need(varied,"应用没有绘制有效图像。请用 inspect_window 查询。");
            bitmap.Save(stream,ImageFormat.Png);
            Need(stream.Length<=5*1024*1024,"PNG 超出大小限制。");
            return stream.ToArray();
        }
    }
}
