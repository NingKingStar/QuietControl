using System;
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
        readonly Target source;
        IntPtr handle;
        bool verified,finished,closing,owned;
        internal ViewBinding(WatchEntry entry) {
            expected="QuietControl-"+entry.DesktopId.ToString("N");
            source=new Target {Pid=entry.Pid,Handle=entry.Window};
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
                    if(!owned || !SetThreadDesktop(handle)) return;
                }
                if(!OnTestDesktop() || NameOf(GetThreadDesktop(GetCurrentThreadId()))!=expected) return;
                bool found=false;
                if(!EnumDesktopWindows(handle,delegate(IntPtr window,IntPtr unused) {
                    if(window==source.Handle) found=true;
                    return true;
                },IntPtr.Zero) || !found) return;
                Engine.Check(source);
                valid=Engine.IsWindowEnabled(source.Handle);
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
        internal bool Valid() {
            lock(sync) {
                if(!finished) Monitor.Wait(sync,250);
                if(!verified || closing || !Input(handle,false)) return false;
            }
            Engine.Check(source);
            return Engine.IsWindowEnabled(source.Handle);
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

// Windows composites the source client area directly into the viewer.
// A binding stays live until the HWND changes or viewing is suspended.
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
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);

    readonly ViewerForm form;
    readonly PointerLayer pointer=new PointerLayer();
    LocalDesktop.ViewBinding binding;
    IntPtr id;
    WatchEntry active;
    Rectangle bounds;
    internal NativeMirror(ViewerForm viewer) {
        form=viewer;
        form.LocationChanged+=Reposition;
        form.ClientSizeChanged+=Reposition;
        form.HandleDestroyed+=Destroyed;
    }
    internal bool Connected { get { return id!=IntPtr.Zero; } }

    internal bool Show(WatchEntry next) {
        try {
            if(next==null || next.Outcome!="直播中" || next.Window==IntPtr.Zero ||
               next.DesktopId==Guid.Empty || next.Window==form.Handle ||
               next.Pid<=0 || !form.Visible || form.WindowState==FormWindowState.Minimized) return Fail();
            if(active==null || next.Task!=active.Task || next.Window!=active.Window ||
               next.Pid!=active.Pid || next.DesktopId!=active.DesktopId) {
                Detach();
                binding=new LocalDesktop.ViewBinding(next);
                if(!binding.Valid() || DwmRegisterThumbnail(form.Handle,next.Window,out id)!=0 ||
                   id==IntPtr.Zero) return Fail();
                Size size;
                if(DwmQueryThumbnailSourceSize(id,out size)!=0 || size.Width<=0 || size.Height<=0) return Fail();
            }
            if(!binding.Valid() || IsIconic(next.Window)) return Fail();
            active=next;
            return Position() || Fail();
        } catch(Exception) { return Fail(); }
    }
    bool Fail() { Detach(); return false; }
    void Reposition(object sender,EventArgs args) {
        if(active==null) return;
        try { if(!Position()) Detach(); }
        catch(Exception) { Detach(); }
    }
    bool Position() {
        var area=form.VideoBounds(active.Width,active.Height);
        if(area.IsEmpty || !form.Visible) return false;
        if(bounds!=area) {
            // DESTINATION | VISIBLE | SOURCECLIENTAREAONLY
            var config=new Thumbnail { Flags=0x19,Visible=1,ClientOnly=1,
                Destination=new Rect {L=area.Left,T=area.Top,R=area.Right,B=area.Bottom} };
            if(DwmUpdateThumbnailProperties(id,ref config)!=0) return false;
            bounds=area;
        }
        pointer.Mark(form,area,active);
        return true;
    }
    void Destroyed(object sender,EventArgs args) { Detach(); }
    internal void Detach() {
        if(!pointer.IsDisposed) pointer.Hide();
        active=null;
        bounds=Rectangle.Empty;
        if(id!=IntPtr.Zero) { DwmUnregisterThumbnail(id);id=IntPtr.Zero; }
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
