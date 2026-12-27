using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using NativeUIA;
using UIA=System.Windows.Automation;

// For the one local, isolated test instance only. All coordinates are client
// pixels. These methods never address the system pointer, keyboard or clipboard.
internal sealed class DesktopControl {
    internal sealed class InterruptedInput : InvalidOperationException {
        internal readonly string Phase;
        internal InterruptedInput(string phase,string message) : base(message) { Phase=phase; }
    }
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
    readonly DesktopWatch watch;
    internal DesktopControl(LocalDesktop desktop,Target window,DesktopWatch watch=null) {
        this.watch=watch;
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
            if(item.Element.CurrentIsOffscreen!=0) return null;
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
    static bool Deliver(IntPtr h,int msg,IntPtr wp,IntPtr lp) {
        IntPtr result;
        // BM_CLICK can synchronously load a common dialog. ClickButton
        // stops waiting as soon as it detects the owned modal window.
        int timeout=msg==0xf5?3000:1200;
        return SendMessageTimeout(h,msg,wp,lp,0x23,timeout,out result)!=IntPtr.Zero;
    }
    // A common dialog may disable its owner well before its own window
    // becomes visible. Only observe that transition. Never send again.
    bool ModalAfterClick() {
        var wait=System.Diagnostics.Stopwatch.StartNew();
        while(!Engine.IsWindowEnabled(root)) {
            session.Check(target);
            session.ObserveClipboard();
            if(session.PauseReason!=null) return false;
            if(Engine.HasModalChild(target)) return true;
            if(wait.ElapsedMilliseconds>=2000) break;
            Thread.Sleep(40);
        }
        return false;
    }
    void Send(IntPtr h,int msg,IntPtr wp,IntPtr lp) {
        Check(h);
        session.CheckInput(target);
        if(!Deliver(h,msg,wp,lp)) {
            // A nested modal loop keeps BM_CLICK or WM_LBUTTONUP on the
            // stack until the dialog closes. Only retain a verified dialog.
            if(msg==0x202 && Engine.HasModalChild(target)) {
                session.Check(target);
                throw new InterruptedInput("modal","主窗口已禁用，出现同一进程的模态对话框。请重新列出窗口。");
            }
            throw new TimeoutException("应用已超时或退出，本次测试结束。操作可能已生效，勿重试。");
        }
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
    void CheckDrawnCenter(Item item,int x,int y) {
        var center=Center(item);
        Need(center!=null && center[0]==x && center[1]==y && item.Element.CurrentProcessId==target.Pid &&
             item.Element.CurrentIsOffscreen==0,"自绘控件已移动或不可见，请等界面稳定后重新读取。");
    }
    static bool WpfClick(Item item) {
        var e=item.Element;
        return e.CurrentNativeWindowHandle==IntPtr.Zero && e.CurrentFrameworkId=="WPF" &&
               ((item.Action=="切换" && e.CurrentControlType==UIA.ControlType.CheckBox.Id) ||
                (item.Action=="点击" && e.CurrentControlType==UIA.ControlType.Button.Id));
    }
    internal void CheckPlanClick(Item item,HitPoint point,int x,int y) {
        Need(item!=null,"计划点击需要使用最近读取的按钮或复选框 xy。");
        if(point.Handle==root && WpfClick(item)) {
            CheckDrawnCenter(item,x,y);
            CheckUnique(item);
            Need(item.State==Engine.State(item.Element,item.Action),"控件状态已变化，请重新读取。");
        } else {
            Need(point.Handle!=root && item.Action=="点击" && item.Element.CurrentNativeWindowHandle==point.Handle,
                 "计划点击仅支持原生按钮和可核实的 WPF 按钮或复选框。");
        }
        Engine.Validate(target,item);
    }
    internal void Drag(int x,int y,int endX,int endY,HitPoint expected=null,Item observed=null) {
        var point=expected??PreflightDrag(x,y,endX,endY);
        IntPtr h=point.Handle;
        int distance=Math.Max(Math.Abs(endX-x),Math.Abs(endY-y));
        Recheck(point,x,y);
        if(watch!=null) watch.Add(distance==0?"click":"drag",target,x,y);
        if(distance==0 && (point.ClassName=="Button" || point.ClassName.StartsWith("WindowsForms10.BUTTON."))) {
            if(!session.ClickButton(target,()=>Recheck(point,x,y),()=>Deliver(h,0xf5,IntPtr.Zero,IntPtr.Zero))) {
                if(ModalAfterClick())
                    throw new InterruptedInput("modal","主窗口出现模态对话框，请用 list_windows 核实。");
                throw new TimeoutException("应用未响应，已结束测试。操作可能已生效，勿重试。");
            }
            return;
        }
        int steps=Math.Min(48,(distance+7)/8);
        // An animated flyout may move under a constant top-level HWND.
        // Check its own UIA geometry just before pressing the button.
        if(observed!=null && h==root) {
            if(distance==0 && WpfClick(observed)) {
                // WPF hit testing may ignore background mouse messages.
                // Execute the observed pattern once, never replay as a click.
                bool sent=false;
                try {
                    Engine.Run(target,observed,null,()=>{
                        if(expected!=null) CheckUnique(observed);
                        CheckDrawnCenter(observed,x,y);
                        Recheck(point,x,y);
                        sent=true;
                    });
                } catch(COMException) {
                    if(sent) throw new InterruptedInput("pattern","控件操作已调用，结果未知。");
                    throw;
                }
                return;
            }
            Need(expected==null,"计划中的自绘控件已变化，请重新检查。");
            Engine.Validate(target,observed);
            CheckDrawnCenter(observed,x,y);
        }
        Mouse(h,0x200,0,x,y);
        Recheck(point,x,y);
        if(observed!=null && h==root) CheckDrawnCenter(observed,x,y);
        Mouse(h,0x201,1,x,y);
        try {
            for(int i=1;i<=steps;i++) {
                Thread.Sleep(4);
                int a=x+(endX-x)*i/steps,b=y+(endY-y)*i/steps;
                Need(Hit(a,b)==h && Client(root)==point.RootSize && Client(h)==point.ControlSize,"拖动时控件发生变化。");
                Mouse(h,0x200,1,a,b);
                if(watch!=null) watch.Add("drag",target,x,y,a,b,true);
            }
            Recheck(point,x,y);
            Need(Hit(endX,endY)==h,"拖动终点已变化。");
            Mouse(h,0x202,0,endX,endY);
            if(watch!=null && distance!=0) watch.Add("drag",target,x,y,endX,endY,true);
        } catch(TimeoutException) { throw; }
        catch(InterruptedInput) { throw; }
        catch(Exception e) {
            // Cancel capture instead of sending a click after a stop or popup.
            Check(h);
            IntPtr unused;
            if(SendMessageTimeout(h,0x1f,IntPtr.Zero,IntPtr.Zero,0x23,200,out unused)==IntPtr.Zero)
                throw new TimeoutException("无法核实拖动取消，已结束测试。");
            throw new InterruptedInput("pressed","已按下，后续操作已取消。"+e.Message);
        }
    }
    internal string ValidateText(string text,HitPoint point) {
        if(text.IndexOf('\r')>=0 || text.IndexOf('\n')>=0) {
            // Only a native ES_MULTILINE edit can accept line breaks. Set
            // its entire value via UIA, never translate newlines to keys.
            Need(!session.CharacterMap && point.Handle!=root &&
                 (point.ClassName=="Edit" || point.ClassName.StartsWith("WindowsForms10.EDIT.",StringComparison.Ordinal)) &&
                 (Engine.GetWindowLong(point.Handle,-16)&4)!=0,"此控件仅支持普通单行文本。");
            text=text.Replace("\r\n","\n").Replace('\r','\n').Replace("\n","\r\n");
        }
        Need(text.Length<=2048,"单次最多写入 2048 个字符。");
        foreach(char c in text) Need(!char.IsControl(c) || c=='\r' || c=='\n',"文本含不支持的控制字符。");
        new UnicodeEncoding(false,false,true).GetByteCount(text);
        return text;
    }
    // A custom-drawn edit may have no HWND. Only use the exact UIA element
    // previously returned by this window, never a global point lookup.
    internal void CheckEditor(Item item,HitPoint point,int x,int y) {
        var e=item.Element;
        var handle=e.CurrentNativeWindowHandle;
        if(handle!=IntPtr.Zero) {
            Need(handle==point.Handle,"编辑框位置已经变化。");
            return;
        }
        CheckDrawnCenter(item,x,y);
        Need(point.Handle==root && e.CurrentIsPassword==0 &&
             e.CurrentIsEnabled!=0 && e.CurrentControlType==UIA.ControlType.Edit.Id,
             "无法核实自绘输入框，请重新读取。");
        CheckUnique(item);
    }
    void CheckUnique(Item item) {
        var e=item.Element;
        Need(!String.IsNullOrWhiteSpace(item.Id) && e.CurrentAutomationId==item.Id,"缺少有效的自绘控件标识。");
        var client=item.Client;
        var matches=client.ElementFromHandle(root).FindAll(TreeScope.TreeScope_Descendants,
            client.CreatePropertyCondition(UIA.AutomationElementIdentifiers.AutomationIdProperty.Id,item.Id));
        Need(matches.Length==1 && client.CompareElements(e,matches.GetElement(0))!=0,
             "自绘控件标识不唯一或已变化，请重新读取。");
    }
    internal void Type(int x,int y,string text,HitPoint expected=null,Item editor=null) {
        var point=expected??Locate(x,y);
        text=ValidateText(text,point);
        IntPtr h=point.Handle;
        var item=editor??Editor(h);
        var e=item.Element;
        Engine.Run(target,item,text,()=>{
            if(editor!=null) CheckEditor(item,point,x,y);
            if(text.IndexOf('\n')>=0) {
                Need(e.CurrentNativeWindowHandle==point.Handle,"多行输入框身份发生变化。");
                ValidateText(text,point);
            }
            Recheck(point,x,y);
            if(watch!=null) watch.Add("type",target,x,y);
        });
        string actual=Engine.State(e,"写入");
        // RichEdit exposes the mandatory final paragraph mark through UIA.
        bool finalParagraph=(e.CurrentClassName??"").StartsWith("RichEdit",StringComparison.OrdinalIgnoreCase)
            && actual==text+"\r";
        Need(actual==text || finalParagraph,"无法核实文本写入结果，请检查控件。");
    }
    internal Item Editor(IntPtr h) {
        var client=(IUIAutomation2)new CUIAutomation8();
        client.AutoSetFocus=0;
        Need(client.AutoSetFocus==0,"无法禁用自动聚焦。");
        var e=client.ElementFromHandle(h);
        Need(e!=null && e.CurrentProcessId==target.Pid && e.CurrentControlType==UIA.ControlType.Edit.Id
            && e.CurrentIsPassword==0 && e.CurrentIsEnabled!=0,"该位置没有可确认的普通编辑框。");
        return new Item { Client=client,Element=e,Name=e.CurrentName,Id=e.CurrentAutomationId,
            Action="写入",State=Engine.State(e,"写入") };
    }
    // Some GPU windows paint only a border around a solid client area.
    // Sample a bounded grid inside that border before paying for PNG encoding.
    internal static bool HasContent(Bitmap bitmap) {
        bool large=bitmap.Width>=128 && bitmap.Height>=96;
        int left=large?bitmap.Width/16:0,top=large?bitmap.Height/16:0;
        int dx=Math.Max(1,bitmap.Width/96),dy=Math.Max(1,bitmap.Height/72);
        var first=bitmap.GetPixel(left,top);
        for(int y=top;y<bitmap.Height-top;y+=dy)
            for(int x=left;x<bitmap.Width-left;x+=dx)
                if(bitmap.GetPixel(x,y)!=first) return true;
        return false;
    }
    // Only the explicit screenshot tool uses this. Live viewing uses DWM.
    internal byte[] Screenshot() {
        Check(root);
        var size=Client(root);
        Need((long)size.Width*size.Height<=4000000,"窗口过大，请缩小窗口后重试。");
        using(var bitmap=new Bitmap(size.Width,size.Height,PixelFormat.Format24bppRgb))
        using(var stream=new MemoryStream()) {
            using(var g=Graphics.FromImage(bitmap)) {
                IntPtr dc=g.GetHdc();
                try {
                    // PW_CLIENTONLY | PW_RENDERFULLCONTENT. Never read the display.
                    if(!PrintWindow(root,dc,3)) return null;
                }
                finally { g.ReleaseHdc(dc); }
            }
            Check(root);
            Need(size==Client(root),"截图时窗口大小改变。");
            if(!HasContent(bitmap)) return null;
            bitmap.Save(stream,ImageFormat.Png);
            Need(stream.Length<=5*1024*1024,"PNG 超出大小限制。");
            return stream.ToArray();
        }
    }
}
