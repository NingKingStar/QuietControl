using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// The real --viewer UI and simulated feeds share an isolated test namespace.
// No input, external control, or main desktop capture.
internal static class ViewerRender {
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int thread);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window,IntPtr dc,int flags);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern uint SetErrorMode(uint mode);

    static readonly string output=AppDomain.CurrentDomain.BaseDirectory;
    static string desktopName;
    static readonly int pid=Process.GetCurrentProcess().Id;
    static void Require(bool ok,string message) {
        if(!ok) throw new InvalidOperationException(message);
    }
    static void VerifyDesktop() {
        Require(LocalDesktop.OnTestDesktop() &&
                LocalDesktop.NameOf(GetThreadDesktop(GetCurrentThreadId()))==desktopName,
                "Expected this test's private, non-input desktop.");
    }
    // Only the isolated viewer's own client area. This exercises its rendered
    // thumbnails, without claiming to inspect a physical display.
    static bool Capture(ViewerForm form,string name,Func<Bitmap,bool> check=null) {
        VerifyDesktop();
        form.Refresh();
        var hwnd=form.Handle;
        int owner;
        Require(Engine.GetWindowThreadProcessId(hwnd,out owner)==GetCurrentThreadId() &&
                owner==pid && Engine.IsWindowVisible(hwnd),"Expected our visible viewer.");
        var size=form.ClientSize;
        using(var frame=new Bitmap(size.Width,size.Height,PixelFormat.Format24bppRgb)) {
            using(var g=Graphics.FromImage(frame)) {
                IntPtr dc=g.GetHdc();
                try { Require(PrintWindow(hwnd,dc,3),"Viewer client did not render."); }
                finally { g.ReleaseHdc(dc); }
            }
            VerifyDesktop();
            // A live single-color source can legitimately fill every pixel.
            Require(form.Handle==hwnd && form.ClientSize==size,"Viewer changed during capture.");
            if(form.DisplayState!="直播中") Require(DesktopControl.HasContent(frame),"Blank placeholder.");
            if(check!=null && !check(frame)) return false;
            if(name!=null) {
                using(var file=File.Open(Path.Combine(output,name+".png"),FileMode.CreateNew,FileAccess.Write))
                    frame.Save(file,ImageFormat.Png);
            }
            return true;
        }
    }

    sealed class TestWindow : Form {
        protected override bool ShowWithoutActivation { get { return true; } }
        internal TestWindow(Color color) {
            AutoScaleMode=AutoScaleMode.None;
            ClientSize=new Size(640,400);
            ShowInTaskbar=false;
            BackColor=color;
        }
    }

    sealed class Feed : IDisposable {
        readonly WatchBus bus=new WatchBus();
        readonly DateTime started=DateTime.Now;
        internal Guid DesktopId=Guid.ParseExact(desktopName.Substring("QuietControl-".Length),"N");
        internal readonly TestWindow Source;
        internal TestWindow Active;
        internal string Kind;
        internal int OwnerPid=pid,MarkerX=120,EndX=240;
        internal IntPtr Override;
        readonly Stopwatch cadence=Stopwatch.StartNew();
        int sequence;
        long announce,send;
        internal readonly string Task=Guid.NewGuid().ToString("N");
        internal string Outcome="直播中";
        internal bool Silent;
        internal bool Subscribed { get { return bus.WantsFrames(Task); } }

        internal Feed(string kind,Color color) {
            VerifyDesktop();
            Kind=kind;
            Source=new TestWindow(color);
            Source.Show();
        }
        internal void Pump() {
            long now=cadence.ElapsedMilliseconds;
            if(now>=announce) {
                bus.Announce(new WatchEntry {Task=Task,Mode="demo",Pid=OwnerPid,Time=started,Kind=Kind,DesktopId=DesktopId});
                announce=now+250;
            }
            if(now<send || Silent || !Subscribed) return;
            var target=Active??Source;
            var size=target.ClientSize;
            var handle=Override==IntPtr.Zero?target.Handle:Override;
            bus.Publish(new WatchEntry {Task=Task,Mode="demo",Pid=OwnerPid,Time=DateTime.Now,Kind=Kind,
                Sequence=++sequence,Outcome=Outcome,Window=handle,Width=size.Width,Height=size.Height,
                DesktopId=DesktopId,X=MarkerX,Y=285,
                EndX=Kind=="drag"?EndX:-1,EndY=Kind=="drag"?285:-1});
            send=now+80;
        }
        internal void Retire() { bus.Retire(Task); }
        public void Dispose() {
            try { Retire(); }
            finally { Source.Dispose();bus.Dispose(); }
        }
    }

    // Project the actual clients as one desktop. Windows are supplied back
    // to front. Sample the overlaps and the uncovered black space too, so a
    // single stretched window or an unrelated thumbnail fails the check.
    static Rectangle[] Project(ViewerForm form,TestWindow[] windows) {
        var source=windows.Select(w=>w.RectangleToScreen(w.ClientRectangle)).ToArray();
        var union=source.Aggregate(Rectangle.Union);
        var video=form.VideoBounds(union.Width,union.Height);
        Func<int,int> x=p=>video.Left+(int)Math.Round((double)(p-union.Left)*video.Width/union.Width);
        Func<int,int> y=p=>video.Top+(int)Math.Round((double)(p-union.Top)*video.Height/union.Height);
        return source.Select(r=>Rectangle.FromLTRB(x(r.Left),y(r.Top),x(r.Right),y(r.Bottom))).ToArray();
    }
    static bool Scene(ViewerForm form,TestWindow[] windows,string save=null) {
        if(form.DisplayState!="直播中" || form.DisplayPid!=pid) return false;
        var boxes=Project(form,windows);
        var seen=new int[windows.Length];
        return Capture(form,save,frame=>{
            for(int y=8;y<frame.Height;y+=Math.Max(8,frame.Height/22))
            for(int x=8;x<frame.Width;x+=Math.Max(8,frame.Width/30)) {
                // Allow for the compositor rounding at scaled client edges.
                if(boxes.Any(r=>Math.Abs(x-r.Left)<4 || Math.Abs(x-r.Right)<4 ||
                    Math.Abs(y-r.Top)<4 || Math.Abs(y-r.Bottom)<4)) continue;
                int i=Array.FindLastIndex(boxes,r=>r.Contains(x,y));
                if(i>=0) seen[i]++;
                var expected=i<0?Color.Black:windows[i].BackColor;
                var actual=frame.GetPixel(x,y);
                if(Math.Abs(actual.R-expected.R)+Math.Abs(actual.G-expected.G)+
                   Math.Abs(actual.B-expected.B)>12) return false;
            }
            return seen.All(n=>n>10);
        });
    }

    static void MultipleWindows(ViewerForm form,Feed feed,Func<Form> pointer,Action<string,Func<bool>> until) {
        VerifyDesktop();
        var main=feed.Source;
        var original=main.Bounds;
        var marker=feed.MarkerX;
        main.Location=new Point(30,36);
        main.ClientSize=new Size(410,340);
        feed.MarkerX=154;
        using(var other=new TestWindow(Color.Teal) { StartPosition=FormStartPosition.Manual,
            Location=new Point(512,96),ClientSize=new Size(360,320) })
        using(var excluded=new TestWindow(Color.Crimson) { StartPosition=FormStartPosition.Manual,
            Location=new Point(160,502),ClientSize=main.ClientSize }) {
            // A protected local UI shares the test PID and desktop, but must
            // never enter either the thumbnail set or the scene's extent.
            // Match the primary's size so a geometry mismatch cannot mask it.
            Engine.MarkLocal(excluded.Handle,true);
            try {
                excluded.Show();
                other.Show(main); // owned top-level window, above its owner
                var both=new[] {main,other};
                var single=new[] {main};
                Func<int,bool> onWindow=i=>{
                    var p=pointer();
                    if(p==null) return false;
                    var location=form.PointToClient(new Point(p.Left+p.Width/2,p.Top+p.Height/2));
                    var area=Project(form,both)[i];
                    var size=both[i].ClientSize;
                    return Math.Abs(location.X-area.Left-(feed.MarkerX+.5)*area.Width/size.Width)<3 &&
                        Math.Abs(location.Y-area.Top-285.5*area.Height/size.Height)<3;
                };
                until("two clients at their relative positions, no local UI",
                    ()=>onWindow(0) && Scene(form,both,"dual"));
                feed.Active=other;
                until("pointer switches clients without losing either one",()=>onWindow(1) && Scene(form,both));
                other.Location=new Point(302,116);
                until("owned client moves over owner in front",()=>onWindow(1) && Scene(form,both,"overlap"));
                feed.Active=null;
                until("return to owner, preserve stacking order",()=>onWindow(0) && Scene(form,both));
                other.Enabled=false;
                until("disabled sibling leaves the scene",()=>Scene(form,single));
                other.Enabled=true;
                until("enabled sibling returns",()=>Scene(form,both));
                other.WindowState=FormWindowState.Minimized;
                until("minimized sibling leaves the scene",()=>Scene(form,single));
                other.WindowState=FormWindowState.Normal;
                until("restored sibling returns",()=>Scene(form,both));
                other.Hide();
                until("hidden sibling removed, primary expands",()=>Scene(form,single));
                other.Location=new Point(512,96);
                other.Show(main);
                until("shown sibling restored",()=>Scene(form,both));
                feed.Override=excluded.Handle;
                until("reject protected local UI as primary",()=>form.DisplayState=="原生画面不可用" && pointer()==null);
                feed.Override=IntPtr.Zero;
                feed.MarkerX=-1;
                until("idle has both sources and no marker",()=>pointer()==null && Scene(form,both));

                // Change the clients without publishing any new metadata.
                // DWM should update before the 1.5-second disconnect timeout.
                feed.Silent=true;
                main.BackColor=Color.MediumPurple;
                other.BackColor=Color.ForestGreen;
                until("both clients repaint without a feed update",()=>Scene(form,both));
                feed.Silent=false;
                // Only the normal heartbeat continues, with no input or change
                // in action. Cover both the stale deadline and the task lease.
                var elapsed=Stopwatch.StartNew();
                int paints=0;
                until("continuous idle updates across the task lease",()=>{
                    Require(feed.Subscribed && form.DisplayState=="直播中" && pointer()==null,
                        "Idle stream interrupted or an old input marker returned.");
                    if(paints<5 && elapsed.ElapsedMilliseconds>=500*(paints+1)) {
                        main.BackColor=paints%2==0?Color.SteelBlue:Color.MediumPurple;
                        other.BackColor=paints%2==0?Color.DarkOrange:Color.ForestGreen;
                        if(Scene(form,both)) paints++;
                    }
                    return paints==5 && elapsed.ElapsedMilliseconds>=2900 && Scene(form,both,"idle");
                });
                other.Close();
                until("closed sibling removed without another action",()=>Scene(form,single,"remaining"));
            } finally {
                if(excluded.IsHandleCreated) Engine.MarkLocal(excluded.Handle,false);
                main.Bounds=original;
                main.BackColor=Color.RoyalBlue;
                feed.MarkerX=marker;
            }
        }
    }

    static bool HasVisibleLabel(Control parent) {
        foreach(Control child in parent.Controls)
            if(child.Visible && (child is Label || HasVisibleLabel(child))) return true;
        return false;
    }
    static void VerifyLayout(ViewerForm form,ComboBox tasks,bool multiple) {
        Require(!HasVisibleLabel(form),"Unexpected text overlay in live view.");
        Require(form.SelectorVisible==multiple && tasks.Visible==multiple,"Wrong task selector visibility.");
        var client=form.ClientRectangle;
        var surface=form.Controls.Find("preview",true).Single().Bounds;
        var video=form.VideoBounds(640,400);
        Require(surface.Width==client.Width && surface.Left==0 && surface.Bottom==client.Bottom,
            "Unexpected side or footer space.");
        Require(!video.IsEmpty && surface.Contains(video),"Source must fit inside the viewer.");
        if(!multiple) {
            // An aspect-matched source should use every pixel, including the
            // space formerly taken by the toolbar and action footer.
            Require(form.VideoBounds(client.Width,client.Height)==client,"Single-task viewer reserved space.");
        } else {
            var selector=form.RectangleToClient(tasks.RectangleToScreen(tasks.ClientRectangle));
            Require(client.Contains(selector) && selector.Bottom<=surface.Top,"Selector overlaps live content.");
        }
    }
    static void Exercise(ViewerForm form,TextWriter log,Feed first) {
        var tasks=(ComboBox)form.Controls.Find("taskFilter",true).Single();
        // The marker must be click-through, layered and non-activating.
        Func<Form> pointer=()=>form.OwnedForms.SingleOrDefault(f=>f.Visible &&
            (Engine.GetWindowLong(f.Handle,-20)&0x08080020)==0x08080020);
        Func<Feed,bool> linked=feed=>{
            var marker=pointer();
            return form.DisplayState=="直播中" && form.DisplayPid==pid && feed.Subscribed && marker!=null &&
                (feed.Kind=="drag"?marker.Width>marker.Height:marker.Width==marker.Height);
        };
        Func<string,bool> idle=reason=>form.DisplayState==reason && pointer()==null;
        Feed a=null,b=null;
        Action<string,Func<bool>> until=(step,condition)=>{
            var timeout=Stopwatch.StartNew();
            do {
                VerifyDesktop();
                if(a!=null) a.Pump();
                if(b!=null) b.Pump();
                Application.DoEvents();
                if(condition()) {
                    log.WriteLine("PASS {0} ({1}, PID {2}, selector={3})",step,
                        form.DisplayState,form.DisplayPid,form.SelectorVisible);
                    return;
                }
                Thread.Sleep(15);
            } while(timeout.ElapsedMilliseconds<4500);
            foreach(var client in Application.OpenForms.OfType<TestWindow>())
                log.WriteLine("Fixture {0}: visible={1}, enabled={2}, state={3}, bounds={4}",
                    client.BackColor,client.Visible,client.Enabled,client.WindowState,client.Bounds);
            Capture(form,"timeout");
            throw new TimeoutException(step+" / "+form.DisplayState+" / PID "+form.DisplayPid);
        };
        until("empty",()=>idle("等待任务") && !form.SelectorVisible && !tasks.Visible);
        Capture(form,"empty");
        a=first;
        until("first native link",()=>linked(a) && !form.SelectorVisible);
        VerifyLayout(form,tasks,false);
        int initialLeft=pointer().Left;
        a.Kind="click";
        a.MarkerX=360;
        until("same-window click moves the marker",()=>linked(a) && pointer().Left>initialLeft);
        VerifyLayout(form,tasks,false);
        Capture(form,"live");
        var normalSize=form.Size;
        form.Size=form.MinimumSize;
        VerifyLayout(form,tasks,false);
        Capture(form,"compact");
        form.Size=normalSize;
        MultipleWindows(form,a,pointer,until);
        until("restore single-client feed",()=>linked(a) && Scene(form,new[] {a.Source}));
        using(var second=new Feed("drag",Color.DarkSlateBlue)) {
            b=second;
            until("second task reveals selector",()=>form.SelectorVisible && tasks.Visible &&
                tasks.Items.Count==3 && form.SelectedTask==null && !a.Subscribed && linked(b));
            VerifyLayout(form,tasks,true);
            // Choose the first task only after the selector becomes available.
            tasks.SelectedIndex=1;
            if(form.SelectedTask!=a.Task) tasks.SelectedIndex=2;
            until("pin first task",()=>form.SelectedTask==a.Task && !b.Subscribed && linked(a));
            VerifyLayout(form,tasks,true);
            tasks.SelectedIndex=0;
            until("automatic switch to newer task",()=>form.SelectedTask==null && !a.Subscribed && linked(b));
            int width=pointer().Width;
            b.EndX=475;
            until("drag indicator follows endpoint",()=>linked(b) && pointer().Width>width);
            VerifyLayout(form,tasks,true);
            Capture(form,"switched");
            b.Override=form.Handle;
            until("reject viewer as its own source",()=>idle("原生画面不可用"));
            b.Override=IntPtr.Zero;
            until("restore source",()=>linked(b));
            b.OwnerPid=int.MaxValue;
            until("reject mismatched source PID",()=>idle("原生画面不可用"));
            b.OwnerPid=pid;
            until("restore source PID",()=>linked(b));
            b.DesktopId=Guid.NewGuid();
            until("reject unrelated desktop ID",()=>idle("原生画面不可用"));
            b.DesktopId=a.DesktopId;
            until("restore source desktop",()=>linked(b));
            b.Source.Enabled=false;
            until("reject disabled source",()=>idle("原生画面不可用"));
            b.Source.Enabled=true;
            until("enabled source",()=>linked(b));
            b.Outcome="画面不可用";
            until("unavailable detaches",()=>idle(b.Outcome));
            Capture(form,"unavailable");
            b.Outcome="已暂停";
            until("paused",()=>idle(b.Outcome));
            Capture(form,"paused");
            b.Outcome="直播中";
            until("resume",()=>linked(b));
            b.Silent=true;
            until("stalled while task is alive",()=>b.Subscribed && idle("画面已中断"));
            Capture(form,"stalled");
            b.Silent=false;
            until("new link after stall",()=>linked(b));
            form.WindowState=FormWindowState.Minimized;
            until("minimize unsubscribes",()=>form.WindowState==FormWindowState.Minimized &&
                !a.Subscribed && !b.Subscribed);
            form.WindowState=FormWindowState.Normal;
            until("restore resubscribes",()=>linked(b));
            VerifyLayout(form,tasks,true);
            Capture(form,"restored");
        }
        b=null;
        until("retirement hides selector and restores first task",()=>!form.SelectorVisible && linked(a));
        VerifyLayout(form,tasks,false);
        a.Retire();
        a=null;
        until("all tasks retired",()=>idle("等待任务") && !form.SelectorVisible && !tasks.Visible);
        a=first;
        until("live during close",()=>linked(a));
    }

    static int Surface() {
        desktopName=LocalDesktop.NameOf(GetThreadDesktop(GetCurrentThreadId()));
        VerifyDesktop();
        using(var log=new StreamWriter(Path.Combine(output,"viewer.log")) { AutoFlush=true }) {
            log.WriteLine("Viewer test PID {0}, isolated desktop {1}",pid,desktopName);
            Console.SetError(log);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            // Let the real entry point initialize WinForms before creating any
            // handles. Pump the production refresh timer while checking frames.
            Feed first=null;
            bool passed=false;
            ViewerForm form=null;
            EventHandler idle=null;
            idle=(s,e)=>{
                Application.Idle-=idle;
                VerifyDesktop();
                form=Application.OpenForms.OfType<ViewerForm>().Single();
                form.BeginInvoke(new Action(()=>{
                    try {
                        first=new Feed("type",Color.RoyalBlue);
                        Exercise(form,log,first);
                        passed=true;
                    }
                    catch(Exception ex) { log.WriteLine(ex); }
                    finally { form.Close(); }
                }));
            };
            Application.Idle+=idle;
            var main=typeof(Program).GetMethod("Main",BindingFlags.Static|BindingFlags.NonPublic);
            try {
                int result=(int)main.Invoke(null,new object[]{new[]{"--viewer"}});
                Require(result==0 && passed && form!=null && form.IsDisposed,
                    "Viewer entry point failed, exit="+result);
                Require(!first.Subscribed,"Viewer kept a subscription after close.");
            } finally { if(first!=null) first.Dispose(); }
            Require(Application.OpenForms.Count==0,"Test windows still open.");
            log.WriteLine("PASS --viewer clean close and unsubscribe");
            return 0;
        }
    }

    [STAThread] static int Main(string[] args) {
        SetErrorMode(0x8003);
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Environment.SetEnvironmentVariable("QUIETCONTROL_WATCH_TEST",Guid.NewGuid().ToString("N"));
        try {
            if(args.Length==1 && args[0]=="--child-surface") return Surface();
            if(args.Length!=0) return 2;
            // Bind before COM can create hidden STA windows. The production
            // launcher gives our child its own non-input desktop and kill job.
            var space=new LocalDesktop("demo",null,()=>false);
            int result=1;
            Exception failure=null;
            var worker=new Thread(()=>{
                try {
                    Require(space.Ready() && space.Pid>0,space.Note);
                    using(var child=Process.GetProcessById(space.Pid)) {
                        Require(child.Handle!=IntPtr.Zero,"No child process handle.");
                        Require(child.WaitForExit(30000),"Viewer child timed out.");
                        result=child.ExitCode;
                    }
                } catch(Exception err) { failure=err; }
                finally { space.StopProcess(); }
            }) { IsBackground=true };
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
            worker.Join();
            space.ReleaseDesktop();
            if(failure!=null) throw failure;
            return result;
        } catch(Exception e) {
            File.AppendAllText(Path.Combine(output,"viewer.log"),e.ToString()+Environment.NewLine);
            return 1;
        }
    }
}
