using System;
using System.Threading;
using System.Windows.Forms;

// One stream per isolated task, even when several clients share a Windows login.
// Publishing is best effort. It must not change a tool result or grant input.
internal sealed class DesktopWatch {
    static readonly Lazy<WatchBus> journal=new Lazy<WatchBus>(()=>new WatchBus(false));
    readonly string id=Guid.NewGuid().ToString("N"),mode;
    int sequence, pid;
    internal DesktopWatch(string launch) { mode=launch; }
    internal void Started(int process) {
        if(process>0 && Interlocked.CompareExchange(ref pid,process,0)==0) Add("start","已启动");
    }
    internal void Add(string kind,string outcome,Func<byte[]> image=null,int x=-1,int y=-1,int endX=-1,int endY=-1) {
        if(pid<=0) return;
        try {
            var entry=new WatchEntry {Task=id,Sequence=Interlocked.Increment(ref sequence),Time=DateTime.Now,
                Mode=mode,Pid=pid,Kind=kind,Outcome=outcome,X=x,Y=y,EndX=endX,EndY=endY};
            journal.Value.Publish(entry,image);
        } catch(Exception) { /* optional viewer unavailable */ }
    }
}

internal sealed partial class LocalDesktop {
    // Do not let an optional frame trip the MCP screenshot timeout, refresh
    // observation tokens, or accumulate renderer threads on a hung application.
    bool skipPreviews;
    internal byte[] Preview(Target target,DesktopControl control,System.Collections.Generic.HashSet<IntPtr> listed) {
        if(skipPreviews || UserPaused || PauseReason!=null) return null;
        var windows=new System.Collections.Generic.HashSet<IntPtr>(listed);
        int revision=Revision;
        var handle=desk;
        byte[] bytes=null;
        var previewRenderer=new Thread(()=>{
            try {
                if(!SetThreadDesktop(handle)) return;
                Check(target);
                if(Engine.HasNewWindow(target,windows,false,true)) return;
                var frame=control.PreviewFrame();
                Check(target);
                if(Revision==revision && !UserPaused && !Engine.HasNewWindow(target,windows,false,true)) bytes=frame;
            } catch(Exception) { /* no fallback to screen capture */ }
        }) { IsBackground=true };
        previewRenderer.Start();
        if(!previewRenderer.Join(120)) {
            skipPreviews=true;
            return null;
        }
        return bytes;
    }
}

internal static class DesktopViewer {
    internal static int Run() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using(var bus=new WatchBus(true))
        using(var form=new ViewerForm())
        using(var poll=new System.Windows.Forms.Timer{Interval=200}) {
            Action refresh=()=>{
                WatchEntry[] entries=bus.Read();
                if(entries!=null) form.UpdateEntries(entries);
            };
            form.ClearRequested+=()=>{bus.Clear();refresh();};
            poll.Tick+=(s,e)=>refresh();
            form.Load+=(s,e)=>{refresh();poll.Start();};
            Application.Run(form);
        }
        return 0;
    }
}
