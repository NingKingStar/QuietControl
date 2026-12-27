// Test-only adapter. Both ends of the live path stay off the input desktop.
// Compile alongside the project's real DesktopViewer, NativeMirror and WatchBus.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed partial class LocalDesktop {
    // STA initialization can create a hidden COM window before desktop binding.
    // The test viewer does not use drag/drop, OLE or clipboard services.
    internal static void PilotObserver(Action test) {
        var name="QuietControl-"+Guid.NewGuid().ToString("N");
        var desk=CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0xc7,IntPtr.Zero);
        Require(desk!=IntPtr.Zero,"No private viewer desktop.");
        try {
            Exception failure=null;
            var thread=new Thread(()=>{
                try {
                    Require(Input(desk,false),"Unsafe viewer desktop.");
                    Win(SetThreadDesktop(desk),"Cannot bind private viewer.");
                    Require(OnTestDesktop() && NameOf(GetThreadDesktop(GetCurrentThreadId()))==name,
                        "Wrong viewer desktop.");
                    test();
                } catch(Exception e) { failure=e; }
            });
            thread.SetApartmentState(ApartmentState.MTA);
            thread.IsBackground=true;
            thread.Start();
            Require(thread.Join(26000+PilotViewer.Soak),"Viewer timed out.");
            if(failure!=null) throw failure;
        } finally { CloseDesktop(desk); }
    }
}

internal static class PilotViewer {
    internal static readonly int Soak=Environment.GetEnvironmentVariable("QC_PILOT_SOAK")=="1"?120000:0;
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window,IntPtr dc,int flags);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("kernel32.dll")] static extern uint SetErrorMode(uint mode);
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    static readonly string root=AppDomain.CurrentDomain.BaseDirectory;
    static readonly JavaScriptSerializer json=new JavaScriptSerializer();
    static readonly string task=Guid.NewGuid().ToString("N");
    static readonly int self=Process.GetCurrentProcess().Id;
    static readonly bool Managed=Environment.GetEnvironmentVariable("QC_PILOT_HOST")=="cs";
    static Process source;
    static WatchEntry frame;
    static void Require(bool ok,string reason) { LocalDesktop.Require(ok,reason); }

    public sealed class Reply {
        public int pid { get; set; }
        public int count { get; set; }
        public int width { get; set; }
        public int height { get; set; }
        public bool ok { get; set; }
        public bool ready { get; set; }
        public bool isolated { get; set; }
        public bool paused { get; set; }
        public bool open { get; set; }
        public long background { get; set; }
        public long window { get; set; }
        public string desktopId { get; set; }
    }

    static void Command(string action,bool open,int count) {
        Require(LocalDesktop.OnTestDesktop(),"Viewer is not isolated.");
        if(action!=null) source.StandardInput.WriteLine(action);
        var read=source.StandardOutput.ReadLineAsync();
        Require(read.Wait(3000) && read.Result!=null,"Desktop source stopped responding.");
        var s=json.Deserialize<Reply>(read.Result);
        Require(s.ok && s.pid==source.Id && !s.paused && s.count==count && s.open==open &&
                open==(s.window!=0),"Invalid counter reply.");
        if(action=="exit") {
            Require(!s.ready && !s.isolated && s.background==0,"Unexpected live desktop.");
            return;
        }
        Require(s.ready && s.isolated && s.background!=0 && s.width>0 && s.height>0,"No background.");
        var id=Guid.ParseExact(s.desktopId,"N");
        if(frame==null) {
            frame=new WatchEntry {Task=task, Kind="window", Mode="demo", Outcome="直播中", Pid=s.pid,
                Window=new IntPtr(s.background), DesktopId=id, Width=s.width, Height=s.height};
        }
        Require(frame.Window.ToInt64()==s.background && frame.DesktopId==id &&
            frame.Width==s.width && frame.Height==s.height,"Background identity changed.");
    }

    // Used only in this test. Sample our own isolated viewer client to verify
    // actual pixels after DWM composition, never capture a screen or other app.
    static Bitmap Sample(ViewerForm form,string name) {
        Require(LocalDesktop.OnTestDesktop() && form.DisplayPid==source.Id &&
                form.DisplayState=="直播中" && form.Visible,"Live view lost at "+name+": "+form.DisplayState);
        form.Refresh();
        var handle=form.Handle;
        int owner;
        Require(Engine.GetWindowThreadProcessId(handle,out owner)==GetCurrentThreadId() &&
                owner==self && Engine.IsWindowVisible(handle),"Lost viewer identity.");
        var b=new Bitmap(form.ClientSize.Width,form.ClientSize.Height,PixelFormat.Format24bppRgb);
        using(var g=Graphics.FromImage(b)) {
            var dc=g.GetHdc();
            try { Require(PrintWindow(handle,dc,3),"Viewer render failed."); }
            finally { g.ReleaseHdc(dc); }
        }
        Require(LocalDesktop.OnTestDesktop() && handle==form.Handle,"Viewer changed.");
        b.Save(Path.Combine(root,(Managed?"cs-":"")+name+".png"),ImageFormat.Png);
        return b;
    }

    static int Difference(Bitmap a,Bitmap b) {
        Require(a.Size==b.Size,"Viewer resized unexpectedly.");
        int changed=0;
        for(int y=0;y<a.Height;y++)
        for(int x=0;x<a.Width;x++) {
            Color s=a.GetPixel(x,y),t=b.GetPixel(x,y);
            if(Math.Abs(s.R-t.R)+Math.Abs(s.G-t.G)+Math.Abs(s.B-t.B)>30) changed++;
        }
        return changed;
    }

    static void Exercise(ViewerForm form,WatchBus bus) {
        Command(null,false,0);
        // Feed metadata only. No action is sent during the idle spans.
        Action<int,bool> pump=(ms,requireLive)=>{
            var watch=Stopwatch.StartNew();
            long next=0;
            long sample=0;
            while(watch.ElapsedMilliseconds<ms) {
                if(ms>=60000 && watch.ElapsedMilliseconds>=sample) {
                    using(var me=Process.GetCurrentProcess()) {
                        Console.WriteLine("Health s={0} gc0={1} heapBytes={2} handles={3} commitBytes={4}",
                            watch.ElapsedMilliseconds/1000,GC.CollectionCount(0),GC.GetTotalMemory(false),
                            me.HandleCount,me.PrivateMemorySize64);
                    }
                    sample+=10000;
                }
                Require(LocalDesktop.OnTestDesktop() && !source.HasExited,"Source unavailable.");
                if(watch.ElapsedMilliseconds>=next) {
                    frame.Time=DateTime.Now;
                    frame.Sequence++;
                    bus.Announce(frame);
                    if(bus.WantsFrames(task)) bus.Publish(frame);
                    next=watch.ElapsedMilliseconds+100;
                }
                Application.DoEvents();
                if(requireLive) Require(form.DisplayState=="直播中" && form.DisplayPid==source.Id,"Live view interrupted.");
                Thread.Sleep(15);
            }
        };
        pump(1200,false);
        using(var idle=Sample(form,"empty")) {
            int blue=0;
            for(int y=0;y<idle.Height;y+=8)
            for(int x=0;x<idle.Width;x+=8) {
                var c=idle.GetPixel(x,y);
                if(c.B>c.R+30 && c.B>80) blue++;
            }
            Require(blue>idle.Width*idle.Height/256,"No desktop pixels.");
            using(var viewer=Process.GetCurrentProcess()) {
                var t0=viewer.TotalProcessorTime;
                var r0=source.TotalProcessorTime;
                var watch=Stopwatch.StartNew();
                pump(Math.Max(3600,Soak),true);
                watch.Stop();
                Console.WriteLine("Idle ms={0} viewerCPUms={1} sourceCPUms={2} logicalCPUs={3}",
                    watch.ElapsedMilliseconds,(viewer.TotalProcessorTime-t0).TotalMilliseconds,
                    (source.TotalProcessorTime-r0).TotalMilliseconds,Environment.ProcessorCount);
            }
            using(var quiet=Sample(form,"idle"))
                Require(Difference(idle,quiet)<100,"Idle desktop changed.");
            Command("open",true,0);
            pump(700,true);
            using(var app=Sample(form,"open")) {
                int coverage=Difference(idle,app);
                Require(coverage>1000 && coverage<idle.Width*idle.Height/2,"Expected one window over the desktop.");
                Command("click",true,1);
                pump(550,true);
                using(var clicked=Sample(form,"clicked")) {
                    int delta=Difference(app,clicked);
                    Require(delta>1 && delta<2000,"Expected changed counter.");
                    Console.WriteLine("Verified rendered window pixels={0} counter delta={1}",coverage,delta);
                }
            }
            Command("close",false,0);
            pump(3300,true);
            using(var after=Sample(form,"closed"))
                Require(Difference(idle,after)<100,"Did not return to desktop.");
        }
        Command("status",false,0);
        bus.Retire(task);
        WaitForRetirement(form);
        Command("exit",false,0);
        Require(source.WaitForExit(3500) && source.ExitCode==0,"Bad desktop exit.");
    }
    static void WaitForRetirement(ViewerForm form) {
        var timer=Stopwatch.StartNew();
        while(form.DisplayPid!=0 && timer.ElapsedMilliseconds<1800) {
            Application.DoEvents();
            Thread.Sleep(20);
        }
        Require(form.DisplayPid==0,"Stopped source still displayed.");
    }

    static void RunViewer() {
        Require(LocalDesktop.OnTestDesktop(),"Refusing to create a viewer on input desktop.");
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        using(var feed=new WatchBus()) {
            Exception failure=null;
            bool passed=false;
            EventHandler start=null;
            start=(s,e)=>{
                Application.Idle-=start;
                var form=Application.OpenForms.OfType<ViewerForm>().Single();
                form.BeginInvoke(new Action(()=>{
                    try { Exercise(form,feed); passed=true; }
                    catch(Exception ex) { failure=ex; }
                    finally { form.Close(); }
                }));
            };
            Application.Idle+=start;
            int result=DesktopViewer.Run();
            if(failure!=null) throw failure;
            Require(passed && result==0 && !feed.WantsFrames(task),"Unclean viewer shutdown.");
        }
    }

    static int Main() {
        SetErrorMode(0x8003);
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Environment.SetEnvironmentVariable("QUIETCONTROL_WATCH_TEST",Guid.NewGuid().ToString("N"));
        Environment.SetEnvironmentVariable("LOCALAPPDATA",Path.Combine(root,"profile"));
        try {
            var info=new ProcessStartInfo(Path.Combine(root,Managed?"desktop-cs.exe":"desktop-probe.exe")) {
                WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,
                RedirectStandardInput=true,RedirectStandardOutput=true
            };
            using(source=Process.Start(info)) {
                Console.WriteLine("Tasks {0} {1}",self,source.Id);
                try { LocalDesktop.PilotObserver(RunViewer); }
                finally {
                    source.StandardInput.Close();
                    if(!source.WaitForExit(3000)) source.Kill();
                }
            }
            Console.WriteLine("PASS real viewer, persistent idle desktop, open, click, close, retire");
            return 0;
        } catch(Exception ex) { Console.Error.WriteLine(ex);return 1; }
    }
}
