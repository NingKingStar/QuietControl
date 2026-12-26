using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

internal static class DesktopGuardTests {
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int thread);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(
        IntPtr desk,int index,out int value,int size,out int length);

    // Only the test executable's own child can show a window, and only on
    // the non-input QuietControl desktop created for this test.
    static int Surface() {
        var desk=GetThreadDesktop(GetCurrentThreadId());
        int input,length;
        if(!GetUserObjectInformationW(desk,6,out input,4,out length) || length!=4 || input!=0 ||
           !LocalDesktop.NameOf(desk).StartsWith("QuietControl-",StringComparison.Ordinal)) return 3;
        using(var form=new Form { AutoScaleMode=AutoScaleMode.None,ClientSize=new Size(340,80) }) {
            for(int i=0;i<3;i++) {
                int index=i;
                var button=new Button { Bounds=new Rectangle(10+i*110,15,100,45),
                    FlatStyle=FlatStyle.System,Text=new[]{"Normal","Popup","Slow"}[i] };
                button.Click+=(s,e)=>{
                    if(index==0) form.Text="Clicked";
                    if(index==1) new Form {Text="Guard popup"}.Show(form);
                    if(index==2) Thread.Sleep(8000);
                };
                form.Controls.Add(button);
            }
            form.Shown+=(s,e)=>form.Text="Guard ready";
            Application.Run(form);
        }
        return 0;
    }
    static void Assert(bool value,string what) {
        if(!value) throw new Exception(what);
    }
    static void Reject(Action action,string reason) {
        try { action(); }
        catch(InvalidOperationException e) {
            if(e.Message.Contains(reason)) return;
            throw;
        }
        throw new Exception("Expected refusal: "+reason);
    }
    static void SyntheticSequences() {
        var watch=new ClipboardWatch(uint.MaxValue);
        watch.Observe(uint.MaxValue,true,true);
        Assert(!watch.Tripped,"Unchanged sequence");
        watch.Observe(0,false,false);
        Assert(!watch.Tripped && watch.Same(0),"Idle external change / wraparound");
        watch.Observe(1,true,false);
        watch.Observe(2,false,false);
        Assert(watch.Tripped,"In-action change must latch");
        watch=new ClipboardWatch(10);
        watch.Observe(11,false,true);
        Assert(watch.Tripped,"Delayed change owned by the test instance");
    }
    static void ImageContent() {
        using(var frame=new Bitmap(640,400))
        using(var g=Graphics.FromImage(frame)) {
            g.Clear(Color.Black);
            Assert(!DesktopControl.HasContent(frame),"Solid frame accepted");
            g.DrawRectangle(Pens.White,0,0,639,399);
            Assert(!DesktopControl.HasContent(frame),"Border-only frame accepted");
            g.FillRectangle(Brushes.White,260,160,120,80);
            Assert(DesktopControl.HasContent(frame),"Two-color content rejected");
        }
        using(var small=new Bitmap(32,12)) {
            small.SetPixel(31,11,Color.Red);
            Assert(DesktopControl.HasContent(small),"Small window lost edge content");
        }
    }
    static Target Find(LocalDesktop space,string title) {
        var timer=Stopwatch.StartNew();
        while(timer.ElapsedMilliseconds<5000) {
            space.Check();
            var t=Engine.Windows().SingleOrDefault(w=>w.Pid==space.Pid && w.Title==title);
            if(t!=null) { space.Check(t); return t; }
            Thread.Sleep(25);
        }
        throw new Exception("Missing test window: "+title);
    }
    static void PauseCycles(LocalDesktop space,DesktopPanel ui,Target window) {
        for(int n=0;n<2;n++) {
            int old=space.Revision;
            space.BeginInput(window);
            try {
                space.CheckInput(window);
                ui.Paused=true;
                ui.PauseRevision++;
                Reject(()=>space.CheckInput(window),"暂停");
                space.Observed(window,space.Revision);
                ui.PauseRevision++;
                ui.Paused=false;
                Reject(()=>space.CheckInput(window),"重新读取");
            } finally { space.EndInput(); }
            space.Observed(window,old); // A read that started before pause cannot unlock input.
            Reject(()=>space.BeginInput(window),"重新读取");
            int current=space.Revision;
            Assert(Find(space,"Guard ready").Handle==window.Handle,"Window changed");
            space.Observed(window,current);
        }
    }
    static void Exercise(LocalDesktop space,DesktopPanel ui,bool timeout,Action stop) {
        Assert(space.Ready(),space.Note);
        var w=Find(space,"Guard ready");
        var controls=new DesktopControl(space,w);
        if(timeout) {
            space.BeginInput(w);
            try {
                controls.Drag(280,35,280,35);
                throw new Exception("Slow button accepted");
            } catch(TimeoutException) { return; }
            finally { space.EndInput(); }
        }
        PauseCycles(space,ui,w);
        space.BeginInput(w);
        try {
            var seen=Engine.Scan(w).Single(i=>i.Name=="Normal");
            Reject(()=>controls.Drag(330,5,330,5,null,seen),"已移动");
            Assert(Find(space,"Guard ready").Handle==w.Handle,"Stale center was clicked");
            controls.Drag(60,35,60,35);
            space.CheckInput(w);
            Assert(Find(space,"Clicked").Handle==w.Handle,"Normal click failed");
            controls.Drag(170,35,170,35);
            Find(space,"Guard popup");
            Reject(()=>space.CheckInput(w),"对话框");
        } finally { space.EndInput(); }
        Reject(()=>space.BeginInput(w),"对话框");
        stop();
        Reject(()=>space.Check(w),"停止");
    }
    static void Run(bool timeout) {
        using(var ui=new DesktopPanel { ApprovedPath=Application.ExecutablePath }) {
            bool stopped=false;
            var space=new LocalDesktop("demo",ui,()=>stopped);
            Exception failure=null;
            var worker=new Thread(()=>{
                try { Exercise(space,ui,timeout,()=>stopped=true); }
                catch(Exception e) { failure=e; }
                finally { space.StopProcess(); }
            }) { IsBackground=true };
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
            worker.Join(); // The parent script also bounds overall test time.
            space.ReleaseDesktop();
            if(failure!=null) throw new Exception("Desktop guard test failed",failure);
        }
    }
    [STAThread] static int Main(string[] args) {
        if(args.Length==1 && args[0]=="--child-surface") return Surface();
        if(args.Length!=0) return 2;
        using(var log=new StreamWriter(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"guards.log")) { AutoFlush=true }) {
            try {
                SyntheticSequences();
                log.WriteLine("PASS synthetic clipboard sequence changes");
                ImageContent();
                log.WriteLine("PASS solid, border-only, two-color and small frame checks");
                Run(false);
                log.WriteLine("PASS repeated pause, stale read, resume, click, popup and stop");
                Run(true);
                log.WriteLine("PASS unresponsive button rejected by message timeout");
                return 0;
            } catch(Exception e) { log.WriteLine(e); return 1; }
        }
    }
}
