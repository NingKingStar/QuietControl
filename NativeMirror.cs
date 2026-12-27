using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

internal sealed partial class LocalDesktop {
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]
    static extern IntPtr OpenDesktop(string name,int flags,bool inherit,int access);

    // A thread on the source desktop makes that desktop's HWNDs addressable
    // from the viewing process. Never switch the input desktop. Only request
    // DESKTOP_READOBJECTS | DESKTOP_ENUMERATE, not input or creation rights.
    internal sealed class ViewBinding : IDisposable {
        readonly Thread thread;
        readonly object sync=new object();
        readonly string expected;
        readonly int pid;
        readonly Guid desktopId;
        IntPtr handle;
        bool verified,finished,closing,owned;
        internal ViewBinding(WatchEntry entry) {
            expected="QuietControl-"+entry.DesktopId.ToString("N");
            pid=entry.Pid;
            desktopId=entry.DesktopId;
            thread=new Thread(Bind) {IsBackground=true,Name="QuietControl window verification"};
            thread.Start();
        }
        void Bind() {
            bool valid=false;
            try {
                var current=GetThreadDesktop(GetCurrentThreadId());
                if(NameOf(current)==expected) handle=current;
                else {
                    handle=OpenDesktop(expected,0,false,0x41);
                    owned=handle!=IntPtr.Zero;
                    if(!owned || !Input(handle,false) || !SetThreadDesktop(handle)) return;
                }
                valid=OnTestDesktop() && NameOf(GetThreadDesktop(GetCurrentThreadId()))==expected;
            } catch(Exception) { valid=false; }
            finally {
                lock(sync) {
                    verified=valid;
                    finished=true;
                    Monitor.PulseAll(sync);
                    while(valid && !closing) Monitor.Wait(sync);
                }
            }
        }
        internal bool Matches(WatchEntry item) { return pid==item.Pid && desktopId==item.DesktopId; }
        // Keep the verification thread bound for the life of this subscription.
        // Enumerate only its explicit desktop handle, never the caller's desktop.
        internal bool Read(WatchEntry item,List<MirrorWindow> result) {
            lock(sync) {
                if(!finished) Monitor.Wait(sync,250);
                if(!verified || closing || !Matches(item) || !Input(handle,false)) return false;
            }
            bool found=false;
            bool complete=EnumDesktopWindows(handle,delegate(IntPtr h,IntPtr unused) {
                try {
                    Rectangle client;
                    if(!MirrorWindow.Client(h,pid,out client)) return true;
                    if(h==item.Window) {
                        if(client.Width!=item.Width || client.Height!=item.Height) return false;
                        found=true;
                    }
                    result.Add(new MirrorWindow {Handle=h,Bounds=client});
                    return true;
                } catch(Exception) { return false; }
            },IntPtr.Zero);
            return complete && found && Input(handle,false);
        }
        public void Dispose() {
            lock(sync) { closing=true; Monitor.PulseAll(sync); }
            if(thread.Join(250)) Release();
            else ThreadPool.QueueUserWorkItem(_=>{ thread.Join(); Release(); });
        }
        void Release() {
            if(owned) CloseDesktop(handle);
        }
    }
}

// Geometry in the isolated desktop's coordinate system. Message-only
// windows are absent from EnumDesktopWindows, which returns top-level HWNDs.
internal struct MirrorWindow {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L,T,R,B; }
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window,out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window,ref Engine.Point origin);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window,int attr,out int value,int size);
    internal IntPtr Handle;
    internal Rectangle Bounds;
    internal static bool Client(IntPtr h,int pid,out Rectangle bounds) {
        bounds=Rectangle.Empty;
        int owner,cloaked;
        if(Engine.GetWindowThreadProcessId(h,out owner)==0 || owner!=pid ||
           !Engine.IsWindowVisible(h) || !Engine.IsWindowEnabled(h) || IsIconic(h) ||
           (Engine.GetWindowLong(h,-16)&0x40000000)!=0 || // WS_CHILD
           (Engine.GetWindowLong(h,-20)&0x08000080)==0x08000080 || // non-activating tools
           Engine.InputIndicator(h) || // IME overlays can be visible in the application's PID
           DwmGetWindowAttribute(h,14,out cloaked,4)!=0 || cloaked!=0) return false;
        Rect r;
        var point=new Engine.Point();
        if(!GetClientRect(h,out r) || r.R<=0 || r.B<=0 || r.R>=32768 || r.B>=32768 ||
           !ClientToScreen(h,ref point)) return false;
        // Recheck the owner and exclude locally protected UI (including
        // marked owner windows) after querying geometry.
        try { Engine.Check(new Target {Handle=h,Pid=pid}); }
        catch(InvalidOperationException) { return false; }
        bounds=new Rectangle(point.X,point.Y,r.R,r.B);
        return true;
    }
}

// DWM composites all verified client areas. The sender's HWND determines
// the marker's coordinate system, never which other process may be viewed.
internal sealed class NativeMirror : IDisposable {
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L,T,R,B; }
    [StructLayout(LayoutKind.Sequential)] struct Thumbnail {
        public uint Flags;
        public Rect Destination,Source;
        public byte Opacity;
        public int Visible,ClientOnly;
    }
    [DllImport("dwmapi.dll")] static extern int DwmRegisterThumbnail(IntPtr dest,IntPtr src,out IntPtr id);
    [DllImport("dwmapi.dll")] static extern int DwmQueryThumbnailSourceSize(IntPtr id,out Size size);
    [DllImport("dwmapi.dll")] static extern int DwmUpdateThumbnailProperties(IntPtr id,ref Thumbnail props);
    [DllImport("dwmapi.dll")] static extern int DwmUnregisterThumbnail(IntPtr id);
    sealed class Layer {
        internal IntPtr Window,Thumbnail;
        internal Rectangle Destination;
    }
    readonly ViewerForm form;
    readonly PointerLayer pointer=new PointerLayer();
    readonly List<MirrorWindow> windows=new List<MirrorWindow>();
    readonly List<Layer> layers=new List<Layer>();
    LocalDesktop.ViewBinding binding;
    WatchEntry active;
    internal NativeMirror(ViewerForm viewer) {
        form=viewer;
        form.LocationChanged+=Reposition;
        form.ClientSizeChanged+=Reposition;
        form.HandleDestroyed+=Destroyed;
    }
    internal bool Connected { get { return active!=null && layers.Count>0; } }

    internal bool Show(WatchEntry next) {
        try {
            if(next==null || next.Outcome!="直播中" || next.Window==IntPtr.Zero ||
               next.DesktopId==Guid.Empty || next.Window==form.Handle || next.Pid<=0 ||
               !form.Visible || form.WindowState==FormWindowState.Minimized) return Fail();
            double age=(DateTime.UtcNow-next.Time.ToUniversalTime()).TotalMilliseconds;
            if(age<0 || age>=1500) return Fail();
            if(binding==null || !binding.Matches(next)) {
                Detach();
                binding=new LocalDesktop.ViewBinding(next);
            }
            windows.Clear();
            // An unavailable client (for example during a resize) must
            // disappear immediately. Keep only the idle desktop binding
            // until the subscription changes, rather than starting a new
            // verifier for each invalid sample.
            if(!binding.Read(next,windows) || !LinkWindows(next.Pid)) {
                ClearDisplay();
                return false;
            }
            active=next;
            return Position() || Fail();
        } catch(Exception) { return Fail(); }
    }

    bool LinkWindows(int pid) {
        bool same=layers.Count==windows.Count;
        for(int i=0;same && i<windows.Count;i++) same=layers[i].Window==windows[i].Handle;
        if(same) return true;
        ClearLayers();
        // Enumeration is front to back. Register back to front so later
        // thumbnails cover earlier ones where client rectangles overlap.
        for(int i=windows.Count-1;i>=0;i--) {
            var layer=new Layer {Window=windows[i].Handle};
            if(DwmRegisterThumbnail(form.Handle,layer.Window,out layer.Thumbnail)!=0 ||
               layer.Thumbnail==IntPtr.Zero) return false;
            layers.Add(layer);
            Size size;
            if(DwmQueryThumbnailSourceSize(layer.Thumbnail,out size)!=0 || size.Width<=0 || size.Height<=0)
                return false;
        }
        layers.Reverse();
        // Registration does not make a thumbnail visible. Check all
        // sources again before publishing a newly assembled stack.
        foreach(var layer in layers) {
            Rectangle client;
            if(!MirrorWindow.Client(layer.Window,pid,out client)) return false;
        }
        return true;
    }
    bool Fail() { Detach(); return false; }
    void Reposition(object sender,EventArgs args) {
        if(active!=null) Show(active);
    }
    static Rectangle Map(Rectangle source,Rectangle canvas,Rectangle area) {
        // Map shared edges using the same rounding, including negative origins.
        double sx=(double)area.Width/canvas.Width,sy=(double)area.Height/canvas.Height;
        int l=(int)Math.Round((source.Left-canvas.Left)*sx);
        int t=(int)Math.Round((source.Top-canvas.Top)*sy);
        int r=(int)Math.Round((source.Right-canvas.Left)*sx);
        int b=(int)Math.Round((source.Bottom-canvas.Top)*sy);
        return Rectangle.FromLTRB(area.Left+l,area.Top+t,area.Left+r,area.Top+b);
    }
    bool Position() {
        var canvas=windows[0].Bounds;
        for(int i=1;i<windows.Count;i++) canvas=Rectangle.Union(canvas,windows[i].Bounds);
        if(canvas.Width<=0 || canvas.Height<=0) return false;
        var area=form.VideoBounds(canvas.Width,canvas.Height);
        if(area.IsEmpty || !form.Visible) return false;
        var primary=Rectangle.Empty;
        for(int i=0;i<windows.Count;i++) {
            var layer=layers[i];
            var target=windows.Count==1?area:Map(windows[i].Bounds,canvas,area);
            if(target.Width<=0 || target.Height<=0 || !area.Contains(target)) return false;
            if(layer.Window==active.Window) primary=target;
            if(layer.Destination==target) continue;
            // DESTINATION | VISIBLE | SOURCECLIENTAREAONLY
            var config=new Thumbnail { Flags=0x19,Visible=1,ClientOnly=1,
                Destination=new Rect {L=target.Left,T=target.Top,R=target.Right,B=target.Bottom} };
            if(DwmUpdateThumbnailProperties(layer.Thumbnail,ref config)!=0) return false;
            layer.Destination=target;
        }
        if(primary.IsEmpty) return false;
        pointer.Mark(form,primary,active);
        return true;
    }
    void Destroyed(object sender,EventArgs args) { Detach(); }
    void ClearLayers() {
        foreach(var layer in layers) DwmUnregisterThumbnail(layer.Thumbnail);
        layers.Clear();
    }
    void ClearDisplay() {
        if(!pointer.IsDisposed) pointer.Hide();
        active=null;
        ClearLayers();
        windows.Clear();
    }
    internal void Detach() {
        ClearDisplay();
        if(binding!=null) { binding.Dispose();binding=null; }
    }
    public void Dispose() {
        form.LocationChanged-=Reposition;
        form.ClientSizeChanged-=Reposition;
        form.HandleDestroyed-=Destroyed;
        Detach();
        pointer.Dispose();
    }

    // DWM draws above child controls. A non-activating, click-through owned
    // layer marks only the AI's client coordinates, never the system pointer.
    sealed class PointerLayer : Form {
        Point start,end;
        bool drag;
        internal PointerLayer() {
            FormBorderStyle=FormBorderStyle.None;
            ShowInTaskbar=false;
            StartPosition=FormStartPosition.Manual;
            BackColor=TransparencyKey=Color.Magenta;
            DoubleBuffered=true;
            AutoScaleMode=AutoScaleMode.None;
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override void WndProc(ref Message m) {
            if(m.Msg==0x84) { m.Result=new IntPtr(-1);return; } // HTTRANSPARENT
            if(m.Msg==0x21) { m.Result=new IntPtr(3);return; }  // MA_NOACTIVATE
            base.WndProc(ref m);
        }
        protected override CreateParams CreateParams {
            get {
                var p=base.CreateParams;
                // WS_EX_NOACTIVATE | LAYERED | TOOLWINDOW | TRANSPARENT
                p.ExStyle|=0x080800a0;
                return p;
            }
        }
        protected override void OnHandleCreated(EventArgs e) {
            base.OnHandleCreated(e);
            Engine.MarkLocal(Handle,true);
        }
        protected override void OnHandleDestroyed(EventArgs e) {
            Engine.MarkLocal(Handle,false);
            base.OnHandleDestroyed(e);
        }
        internal void Mark(Form host,Rectangle area,WatchEntry item) {
            if((uint)item.X>=item.Width || (uint)item.Y>=item.Height ||
               host.WindowState==FormWindowState.Minimized) { if(Visible) Hide();return; }
            var initial=new Point((int)((item.X+.5)*area.Width/item.Width),(int)((item.Y+.5)*area.Height/item.Height));
            bool line=(uint)item.EndX<item.Width && (uint)item.EndY<item.Height;
            var last=line?new Point((int)((item.EndX+.5)*area.Width/item.Width),(int)((item.EndY+.5)*area.Height/item.Height)):initial;
            var box=Rectangle.FromLTRB(Math.Min(initial.X,last.X)-19,Math.Min(initial.Y,last.Y)-19,
                Math.Max(initial.X,last.X)+20,Math.Max(initial.Y,last.Y)+20);
            box.Intersect(new Rectangle(Point.Empty,area.Size));
            initial.Offset(-box.Left,-box.Top);
            last.Offset(-box.Left,-box.Top);
            box.Offset(host.PointToScreen(area.Location));
            if(Visible && box==Bounds && initial==start && last==end && line==drag) return;
            start=initial;end=last;drag=line;
            Bounds=box;
            if(!Visible) Show(host);
            Invalidate();
        }
        protected override void OnPaint(PaintEventArgs e) {
            var g=e.Graphics;
            // Avoid pink fringes on the color-keyed overlay.
            g.SmoothingMode=SmoothingMode.None;
            using(var halo=new Pen(Color.White,6))
            using(var stroke=new Pen(Color.FromArgb(234,76,28),3)) {
                if(drag && start!=end) {
                    g.DrawLine(halo,start,end);
                    g.DrawLine(stroke,start,end);
                }
                var ring=new Rectangle(end.X-11,end.Y-11,22,22);
                g.DrawEllipse(halo,ring);
                g.DrawEllipse(stroke,ring);
                g.FillEllipse(stroke.Brush,end.X-3,end.Y-3,6,6);
            }
        }
    }
}
