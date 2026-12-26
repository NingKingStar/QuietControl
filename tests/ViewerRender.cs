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
    // Save the test viewer's client area for layout review only. PrintWindow
    // cannot establish what the compositor presents on a physical display.
    static void Capture(ViewerForm form,string name) {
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
            Require(form.Handle==hwnd && form.ClientSize==size && DesktopControl.HasContent(frame),
                    "Changed or blank viewer frame.");
            using(var file=File.Open(Path.Combine(output,name+".png"),FileMode.CreateNew,FileAccess.Write))
                frame.Save(file,ImageFormat.Png);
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
        internal string Kind;
        internal int Trail,OwnerPid=pid,EndX=240;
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
            var size=Source.ClientSize;
            var handle=Override==IntPtr.Zero?Source.Handle:Override;
            bus.Publish(new WatchEntry {Task=Task,Mode="demo",Pid=OwnerPid,Time=DateTime.Now,Kind=Kind,
                Sequence=++sequence,Outcome=Outcome,Window=handle,Width=size.Width,Height=size.Height,
                DesktopId=DesktopId,Trail=Trail,X=120,Y=285,
                EndX=Kind=="drag"?EndX:-1,EndY=Kind=="drag"?285:-1});
            send=now+80;
        }
        internal void Retire() { bus.Retire(Task); }
        public void Dispose() {
            try { Retire(); }
            finally { Source.Dispose();bus.Dispose(); }
        }
    }

    static void Exercise(ViewerForm form,TextWriter log,Feed first) {
        var tasks=(ComboBox)form.Controls.Find("taskFilter",true).Single();
        var status=(Label)form.Controls.Find("status",true).Single();
        var action=(Label)form.Controls.Find("action",true).Single();
        var owner=(Label)form.Controls.Find("pid",true).Single();
        var mode=(Label)form.Controls.Find("fps",true).Single();
        var preview=(Panel)form.Controls.Find("preview",true).Single();
        Func<string,bool> linked=label=>status.Text=="直播中" && mode.Text=="系统直连" &&
            action.Text.Contains(label) && owner.Text.Contains(pid.ToString());
        Func<string,bool> idle=reason=>status.Text==reason && mode.Text=="";
        // The marker must be click-through, layered and non-activating.
        Func<Form> pointer=()=>form.OwnedForms.SingleOrDefault(f=>f.Visible &&
            (Engine.GetWindowLong(f.Handle,-20)&0x08080020)==0x08080020);
        Feed a=null,b=null;
        Action<string,Func<bool>> until=(step,condition)=>{
            var timeout=Stopwatch.StartNew();
            do {
                VerifyDesktop();
                if(a!=null) a.Pump();
                if(b!=null) b.Pump();
                Application.DoEvents();
                if(condition()) {
                    log.WriteLine("PASS {0} ({1}, {2}, {3})",step,status.Text,action.Text,mode.Text);
                    return;
                }
                Thread.Sleep(15);
            } while(timeout.ElapsedMilliseconds<4500);
            throw new TimeoutException(step+" / "+status.Text+" / "+action.Text+" / "+mode.Text);
        };
        until("empty",()=>idle("等待任务"));
        Capture(form,"empty");
        a=first;
        until("first native link",()=>linked("输入") && tasks.Items.Count==2);
        a.Kind="click";
        a.Trail=0x12;
        until("new action on the same window",()=>linked("点击") && action.Text.Contains("输入") && pointer()!=null);
        Capture(form,"live");
        var normalSize=form.Size;
        form.Size=form.MinimumSize;
        var bounds=form.VideoBounds(a.Source.ClientSize.Width,a.Source.ClientSize.Height);
        Require(!bounds.IsEmpty && preview.Bounds.Contains(bounds),"Video outside compact layout.");
        Capture(form,"compact");
        form.Size=normalSize;
        tasks.SelectedIndex=1;
        until("pin first task",()=>form.SelectedTask==a.Task && linked("点击"));
        using(var second=new Feed("drag",Color.DarkSlateBlue)) {
            b=second;
            until("pinned while second task joins",()=>tasks.Items.Count==3 && form.SelectedTask==a.Task &&
                a.Subscribed && !b.Subscribed && linked("点击"));
            tasks.SelectedIndex=0;
            until("automatic switch to newer task",()=>form.SelectedTask==null && b.Subscribed &&
                !a.Subscribed && linked("拖动") && pointer()!=null);
            int width=pointer().Width;
            b.EndX=475;
            until("drag indicator follows endpoint",()=>pointer()!=null && pointer().Width>width);
            Capture(form,"switched");
            b.Override=form.Handle;
            until("reject viewer as its own source",()=>idle("原生画面不可用") && pointer()==null);
            b.Override=IntPtr.Zero;
            until("restore source",()=>linked("拖动"));
            b.OwnerPid=int.MaxValue;
            until("reject mismatched source PID",()=>idle("原生画面不可用") && pointer()==null);
            b.OwnerPid=pid;
            until("restore source PID",()=>linked("拖动"));
            b.DesktopId=Guid.NewGuid();
            until("reject unrelated desktop ID",()=>idle("原生画面不可用") && pointer()==null);
            b.DesktopId=a.DesktopId;
            until("restore source desktop",()=>linked("拖动"));
            b.Source.Enabled=false;
            until("reject disabled source",()=>idle("原生画面不可用") && pointer()==null);
            b.Source.Enabled=true;
            until("enabled source",()=>linked("拖动"));
            b.Outcome="画面不可用";
            until("unavailable detaches",()=>idle(b.Outcome) && pointer()==null);
            Capture(form,"unavailable");
            b.Outcome="已暂停";
            until("paused",()=>idle(b.Outcome));
            Capture(form,"paused");
            b.Outcome="直播中";
            until("resume",()=>linked("拖动"));
            b.Silent=true;
            until("stalled while task is alive",()=>b.Subscribed && idle("画面已中断"));
            Capture(form,"stalled");
            b.Silent=false;
            until("new link after stall",()=>linked("拖动"));
            form.WindowState=FormWindowState.Minimized;
            until("minimize unsubscribes",()=>form.WindowState==FormWindowState.Minimized &&
                !a.Subscribed && !b.Subscribed);
            form.WindowState=FormWindowState.Normal;
            until("restore resubscribes",()=>b.Subscribed && linked("拖动"));
            Capture(form,"restored");
        }
        b=null;
        until("retirement falls back to active source",()=>tasks.Items.Count==2 && linked("点击"));
        a.Retire();
        a=null;
        until("all tasks retired",()=>idle("等待任务"));
        a=first;
        until("live during close",()=>a.Subscribed && linked("点击"));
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
