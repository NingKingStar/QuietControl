using System;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;

// One optional producer per running desktop. No screen capture or image
// encoding on the MCP path, including when a watcher is attached.
internal sealed class DesktopWatch {
    sealed class Activity {
        internal IntPtr Window;
        internal string Kind;
        internal DateTime Time,MarkerTime;
        internal int X,Y,EndX,EndY,Trail;
    }
    readonly string id=Guid.NewGuid().ToString("N"),mode;
    readonly object wake=new object();
    volatile Activity latest;
    volatile bool closing;
    Thread producer;
    int sequence;
    internal DesktopWatch(string launch) { mode=launch; }
    internal void Started(LocalDesktop space) {
        if(producer!=null || closing || space.Pid<=0) return;
        try {
            Add("start");
            var thread=new Thread(()=>Stream(space)) {
                IsBackground=true, Name="QuietControl live viewer", Priority=ThreadPriority.BelowNormal
            };
            thread.Start();
            producer=thread;
        } catch(Exception) { /* A viewer cannot be required to start a task. */ }
    }

    // An immutable hint about the current action. Never retain an argument
    // string, control value, screenshot or UI Automation object.
    internal void Add(string kind,Target target=null,int x=-1,int y=-1,int endX=-1,int endY=-1,bool progress=false) {
        var previous=latest;
        int trail=previous==null?0:previous.Trail;
        int action=kind=="type"?1:kind=="click"?2:kind=="drag"?3:0;
        // Eight four-bit action codes cover a full desktop_plan, including
        // operations faster than a compositor refresh. Never delay the AI.
        if(action!=0 && !progress) trail=(trail<<4)|action;
        var next=new Activity { Trail=trail, Kind=kind,Time=DateTime.Now,X=x,Y=y,EndX=endX,EndY=endY,
            Window=target!=null?target.Handle:previous==null?IntPtr.Zero:previous.Window };
        next.MarkerTime=next.Time;
        // A readback immediately after an input must not erase its marker.
        if(previous!=null && previous.Window==next.Window &&
           (kind=="inspect" || kind=="screenshot" || kind=="window")) {
            next.MarkerTime=previous.MarkerTime;
            next.X=previous.X;next.Y=previous.Y;
            next.EndX=previous.EndX;next.EndY=previous.EndY;
        }
        latest=next;
    }
    internal void Stop() {
        lock(wake) { closing=true; Monitor.PulseAll(wake); }
    }
    internal void Release(LocalDesktop space) {
        var thread=producer;
        if(thread==null || thread.Join(200)) space.ReleaseDesktop();
        else ThreadPool.QueueUserWorkItem(_=>{ thread.Join(); space.ReleaseDesktop(); });
    }
    void Wait(int delay) {
        lock(wake) if(!closing) Monitor.Wait(wake,delay);
    }

    void Stream(LocalDesktop space) {
        try {
            if(!space.BindViewer()) return;
            using(var bus=new WatchBus()) {
                var task=new WatchEntry {Task=id,Mode=mode,Pid=space.Pid};
                var heartbeat=Stopwatch.StartNew();
                try {
                    while(!closing && space.LiveProcess()) {
                        var action=latest;
                        if(task.Time!=action.Time || heartbeat.ElapsedMilliseconds>=400) {
                            task.Time=action.Time;
                            bus.Announce(task);
                            heartbeat.Restart();
                        }
                        if(!bus.WantsFrames(id)) { Wait(200); continue; }
                        var frame=new WatchEntry {Task=id,Pid=task.Pid,Mode=mode,Kind=action.Kind,
                            Sequence=++sequence,Time=DateTime.Now,Trail=action.Trail};
                        space.LiveWindow(action.Window,frame);
                        if(closing) break;
                        if(frame.Window==action.Window && frame.Window!=IntPtr.Zero &&
                           (frame.Time-action.MarkerTime).TotalMilliseconds<850) {
                            frame.X=action.X; frame.Y=action.Y;
                            frame.EndX=action.EndX; frame.EndY=action.EndY;
                        }
                        bus.Publish(frame);
                        // Only window identity, size and action markers. DWM presents
                        // continuously, independently of the metadata refresh rate.
                        Wait(frame.Window==IntPtr.Zero?160:frame.X>=0 && frame.Kind=="drag"?30:100);
                    }
                } finally { bus.Retire(id); }
            }
        } catch(Exception) { /* Optional, isolated from input and MCP lifetime. */ }
    }
}

internal sealed partial class LocalDesktop {
    internal bool BindViewer() { return SetThreadDesktop(desk) && OnTestDesktop(); }
    internal bool LiveProcess() {
        return !stopped() && !unresponsive && process!=IntPtr.Zero && WaitForSingleObject(process,0)==258;
    }

    // Enumerate only the job's PID on the non-input desktop. Prefer the
    // window being acted on, or its newly opened dialog. Never mint tokens,
    // call Observed(), alter input permissions, or fall back to the display.
    Target LiveTarget(IntPtr preferred) {
        Check();
        var windows=Engine.Windows(Pid);
        Target first=null,selected=null;
        foreach(var w in windows) {
            // A minimized tool or input overlay must not blank the other
            // windows of an otherwise live task.
            System.Drawing.Rectangle bounds;
            if(!MirrorWindow.Client(w.Handle,Pid,out bounds)) continue;
            if(first==null) first=w;
            if(w.Handle==preferred) selected=w;
            if(preferred!=IntPtr.Zero && Engine.OwnedBy(w.Handle,preferred)) return w;
        }
        return selected??first;
    }

    internal void LiveWindow(IntPtr preferred,WatchEntry frame) {
        frame.Outcome="画面不可用";
        try {
            int revision=Revision;
            if(PauseReason!=null) { frame.Outcome="已暂停";return; }
            var target=LiveTarget(preferred);
            if(target==null) { frame.Outcome="等待应用窗口";return; }
            var size=new DesktopControl(this,target).SizeNow;
            Check(target);
            if(Revision!=revision || PauseReason!=null) { frame.Outcome="已暂停";return; }
            frame.DesktopId=Guid.ParseExact(name.Substring("QuietControl-".Length),"N");
            frame.Window=target.Handle;
            frame.Width=size.Width;
            frame.Height=size.Height;
            frame.Outcome="直播中";
        } catch(Exception) { /* An unavailable client area clears the live view. */ }
    }
}

internal static class DesktopViewer {
    internal static int Run() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using(var bus=new WatchBus())
        using(var form=new ViewerForm())
        using(var mirror=new NativeMirror(form))
        using(var poll=new System.Windows.Forms.Timer{Interval=40}) {
            string selected=null;
            WatchEntry[] tasks=new WatchEntry[0];
            var scan=new Stopwatch();
            var fresh=new Stopwatch();
            bool stale=false;
            Action refresh=()=>{
                if(form.WindowState==FormWindowState.Minimized || !form.Visible) {
                    if(selected!=null) { mirror.Detach();bus.Select(null);selected=null;form.Present(null); }
                    scan.Reset();
                    return;
                }
                if(!scan.IsRunning || scan.ElapsedMilliseconds>=200) {
                    tasks=bus.ReadTasks();
                    form.UpdateTasks(tasks);
                    scan.Restart();
                }
                string key=form.SelectedTask;
                var task=key==null?(tasks.Length>0?tasks[0]:null):Array.Find(tasks,t=>t.Task==key);
                string next=task==null?null:task.Task;
                if(next!=selected) {
                    mirror.Detach();
                    bus.Select(next);
                    selected=next;
                    fresh.Restart();
                    stale=false;
                    form.Present(task==null?null:new WatchEntry { Task=next,Pid=task.Pid,Mode=task.Mode,
                        Kind="start",Time=DateTime.Now,Outcome="等待应用窗口" });
                }
                if(task==null) return;
                var item=bus.ReadFrame();
                if(item!=null && item.Pid==task.Pid && item.Mode==task.Mode &&
                   (DateTime.Now-item.Time).TotalMilliseconds<1500) {
                    if(item.Outcome!="直播中") mirror.Detach();
                    else if(!mirror.Show(item)) item.Outcome="原生画面不可用";
                    form.Present(item);
                    fresh.Restart();
                    stale=false;
                } else if(!stale && fresh.ElapsedMilliseconds>1500) {
                    mirror.Detach();
                    form.Present(new WatchEntry {Task=selected,Pid=task.Pid,Mode=task.Mode,
                        Kind="error",Time=DateTime.Now,Outcome="画面已中断"});
                    stale=true;
                }
            };
            poll.Tick+=(s,e)=>refresh();
            form.Shown+=(s,e)=>{refresh();poll.Start();};
            form.Resize+=(s,e)=>{if(form.WindowState==FormWindowState.Minimized) refresh();};
            Application.Run(form);
        }
        return 0;
    }
}
