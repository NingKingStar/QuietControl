using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// In-process UI regression. The test never opens a viewer channel, enumerates
// unrelated windows, or sends input. All navigation is via this form's controls.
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

    static void Exercise(ViewerForm form,TextWriter log) {
        var image=File.ReadAllBytes(Path.Combine(output,"demo.png"));
        using(var stream=new MemoryStream(image))
        using(var frame=Image.FromStream(stream,false,true)) {
            Require(frame.RawFormat.Guid==ImageFormat.Png.Guid && frame.Size==new Size(640,400),
                    "Pass a 640x400 demo client PNG.");
        }
        var timeline=(ListBox)form.Controls.Find("timeline",true).Single();
        var title=(Label)form.Controls.Find("stepTitle",true).Single();
        var tasks=(ComboBox)form.Controls.Find("taskFilter",true).Single();
        var play=(Button)form.Controls.Find("play",true).Single();
        Action<string> press=name=>{
            VerifyDesktop();
            var button=(Button)form.Controls.Find(name,true).Single();
            Require(button.Enabled && button.Visible,"Unavailable control: "+name);
            button.PerformClick();
        };
        form.UpdateEntries(new WatchEntry[0]);
        Require(timeline.Items.Count==0,"Expected empty state.");
        Capture(form,"empty");
        // These are synthetic timeline events. Only the click and screenshot
        // entries carry the matching demo frame supplied by the test runner.
        var kinds=new[]{"start","inspect","type","click","drag","screenshot","stop"};
        var outcomes=new[]{"已启动","已读取","已核验","已核验","待核实","已截图","已结束"};
        string task=Guid.NewGuid().ToString("N");
        var start=DateTime.Now.AddSeconds(-8);
        var entries=kinds.Select((k,i)=>new WatchEntry {
            Task=task,Sequence=i+1,Kind=k,Mode="demo",Time=start.AddSeconds(i),
            Pid=pid,Outcome=outcomes[i],Frame=k=="click" || k=="screenshot"?image:null,
            X=k=="drag"?120:k=="click" || k=="type"?150:-1,
            Y=k=="drag"?285:k=="click"?155:k=="type"?81:-1,
            EndX=k=="drag"?475:-1,EndY=k=="drag"?285:-1
        }).ToArray();
        form.UpdateEntries(entries.Take(4).ToArray());
        Require(timeline.SelectedIndex==3 && title.Text.Contains("点击"),"Expected live click.");
        Capture(form,"click");
        press("previous");
        Require(timeline.SelectedIndex==2 && title.Text.Contains("输入"),"Previous step failed.");
        form.UpdateEntries(entries);
        Require(timeline.Items.Count==7 && timeline.SelectedIndex==2,"Incoming events moved history.");
        press("next");
        Require(timeline.SelectedIndex==3,"Next step failed.");
        Capture(form,"history");
        press("live");
        Require(timeline.SelectedIndex==5 && title.Text.Contains("截"),"Expected last frame after stop.");
        Capture(form,"latest");
        press("next");
        Require(timeline.SelectedIndex==6 && title.Text.Contains("结束"),"Stop step unavailable.");
        press("play");
        Require(timeline.SelectedIndex==0 && play.Text.Contains("暂停"),"Replay did not restart.");
        var timer=Stopwatch.StartNew();
        while(timeline.SelectedIndex==0 && timer.ElapsedMilliseconds<4000) {
            Thread.Sleep(20);
            Application.DoEvents();
        }
        Require(timeline.SelectedIndex==1,"Replay did not advance.");
        press("play");
        Require(timeline.SelectedIndex==1 && play.Text.Contains("播放"),"Pause failed.");
        var second=new WatchEntry { Task=Guid.NewGuid().ToString("N"),Sequence=1,Kind="stop",
            Mode="demo",Time=DateTime.Now,Pid=pid,Outcome="已结束",X=-1,Y=-1,EndX=-1,EndY=-1 };
        form.UpdateEntries(entries.Concat(new[]{second}).ToArray());
        press("live");
        Require(tasks.Items.Count==3 && timeline.SelectedIndex==7,"Follow crossed task boundaries.");
        Require(timeline.Bottom<=timeline.Parent.ClientSize.Height,"Timeline extends past the panel.");
        Require(timeline.GetItemRectangle(7).Bottom<=timeline.ClientSize.Height,"Selected step partially clipped.");
        tasks.SelectedIndex=2;
        Require(timeline.Items.Count==7 && timeline.SelectedIndex==5,"Task history filter failed.");
        tasks.SelectedIndex=1;
        Require(timeline.Items.Count==1 && !play.Enabled,"Single-step task filter failed.");
        bool cleared=false;
        form.ClearRequested+=()=>{ cleared=true; form.UpdateEntries(new WatchEntry[0]); };
        press("clear");
        Require(cleared && timeline.Items.Count==0 && tasks.Items.Count==1,"Clear did not reset filters.");
        log.WriteLine("PASS empty, follow, previous, pinned history, next, live, replay, pause, task filter and clear");
    }

    static int Surface() {
        desktopName=LocalDesktop.NameOf(GetThreadDesktop(GetCurrentThreadId()));
        VerifyDesktop();
        using(var log=new StreamWriter(Path.Combine(output,"viewer.log")) { AutoFlush=true }) {
            log.WriteLine("Viewer test PID {0}, isolated desktop {1}",pid,desktopName);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            Application.EnableVisualStyles();
            using(var viewer=new ViewerForm()) {
                bool passed=false;
                viewer.Shown+=(s,e)=>viewer.BeginInvoke(new Action(()=>{
                    try { Exercise(viewer,log); passed=true; }
                    catch(Exception err) { log.WriteLine(err); }
                    finally { viewer.Close(); }
                }));
                VerifyDesktop();
                Application.Run(viewer);
                return passed?0:1;
            }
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
                        Require(child.WaitForExit(15000),"Viewer child timed out.");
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
