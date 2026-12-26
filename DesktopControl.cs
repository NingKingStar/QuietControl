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
    void Send(IntPtr h,int msg,IntPtr wp,IntPtr lp) {
        Check(h);
        IntPtr result;
        Need(SendMessageTimeout(h,msg,wp,lp,0x23,1200,out result)!=IntPtr.Zero,
            "测试程序已超时或退出，可能已部分执行，请勿重发。");
    }
    void Mouse(IntPtr h,int msg,int buttons,int x,int y) {
        var pt=Local(root,h,new Engine.Point{X=x,Y=y});
        Send(h,msg,new IntPtr(buttons),new IntPtr((pt.Y<<16)|pt.X));
    }
    internal void Drag(int x,int y,int endX,int endY) {
        IntPtr h=Hit(x,y);
        Need(Hit(endX,endY)==h,"仅支持在同一控件内拖动。");
        if(session.CharacterMap) {
            // On Windows 11 even Select may change the clipboard sequence.
            int id=GetDlgCtrlID(h);
            Need(id!=102 && id!=103,"为保护主桌面剪贴板，已禁用字符映射表的选择和复制按钮。");
        }
        int distance=Math.Max(Math.Abs(endX-x),Math.Abs(endY-y));
        var cls=new StringBuilder(128);
        Need(GetClassName(h,cls,128)>0,"无法读取控件类型。");
        if(distance==0 && (cls.ToString()=="Button" || cls.ToString().StartsWith("WindowsForms10.BUTTON."))) {
            Send(h,0xf5,IntPtr.Zero,IntPtr.Zero); // BM_CLICK
            return;
        }
        int steps=Math.Min(48,(distance+7)/8);
        for(int i=1;i<steps;i++)
            Need(Hit(x+(endX-x)*i/steps,y+(endY-y)*i/steps)==h,"拖动路径经过其他控件。");
        Mouse(h,0x200,0,x,y);
        Mouse(h,0x201,1,x,y);
        int lastX=x,lastY=y;
        try {
            for(int i=1;i<=steps;i++) {
                Thread.Sleep(4);
                int a=x+(endX-x)*i/steps,b=y+(endY-y)*i/steps;
                Need(Hit(a,b)==h,"拖动时控件发生变化。");
                Mouse(h,0x200,1,a,b);
                lastX=a; lastY=b;
            }
        } finally { Mouse(h,0x202,0,lastX,lastY); }
    }
    internal void Type(int x,int y,string text) {
        Need(text.Length<=2048,"单次最多写入 2048 个字符。");
        foreach(char c in text) Need(!char.IsControl(c),"仅支持普通单行文本。");
        new UnicodeEncoding(false,false,true).GetByteCount(text);
        IntPtr h=Hit(x,y);
        var client=(IUIAutomation2)new CUIAutomation8();
        client.AutoSetFocus=0;
        var e=client.ElementFromHandle(h);
        Need(e!=null && e.CurrentProcessId==target.Pid && e.CurrentControlType==UIA_ControlTypeIds.UIA_EditControlTypeId
            && e.CurrentIsPassword==0 && e.CurrentIsEnabled!=0,"该位置没有可确认的普通编辑框。");
        var item=new Item { Client=client,Element=e,Name=e.CurrentName,Id=e.CurrentAutomationId,
            Action="写入",State=Engine.State(e,"写入") };
        Engine.Run(target,item,text,()=>Need(Hit(x,y)==h,"控件发生变化。"));
        string actual=Engine.State(e,"写入");
        // RichEdit exposes the mandatory final paragraph mark through UIA.
        bool finalParagraph=(e.CurrentClassName??"").StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase)
            && actual==text+"\r";
        Need(actual==text || finalParagraph,"无法核实文本写入结果，请检查控件。");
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
