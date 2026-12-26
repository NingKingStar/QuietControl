using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Threading;

// The MCP server handles one request at a time. A target-only, out-of-context
// event hook catches short foreground transitions between synchronous UIA calls.
internal sealed class InteractionGuard : IDisposable {
    delegate void EventProc(IntPtr hook, uint type, IntPtr hwnd, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint first,uint last,IntPtr module,
        EventProc callback,uint pid,uint thread,uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
    const uint ForegroundEvent=3;
    static readonly Lazy<Dispatcher> pump=new Lazy<Dispatcher>(StartPump);
    static Dispatcher StartPump() {
        Dispatcher dispatcher=null;
        using(var ready=new ManualResetEventSlim()) {
            var thread=new Thread(()=>{
                dispatcher=Dispatcher.CurrentDispatcher;
                ready.Set();
                Dispatcher.Run();
            });
            thread.IsBackground=true;
            thread.Start();
            ready.Wait();
        }
        return dispatcher;
    }

    readonly Target target;
    readonly IntPtr initial;
    readonly HashSet<IntPtr> existing=new HashSet<IntPtr>();
    readonly EventProc onForeground;
    IntPtr hook;
    volatile bool activated;
    internal bool Changed { get; private set; }
    internal string Reason { get; private set; }

    internal InteractionGuard(Target window) {
        target=window;
        initial=Engine.GetForegroundWindow();
        onForeground=delegate { activated=true; };
        if(!CheckForeground()) return;
        if(Engine.HasNewWindow(target,existing,true)) {
            Reason="popup";
            return;
        }
        pump.Value.Invoke(new Action(delegate {
            hook=SetWinEventHook(ForegroundEvent,ForegroundEvent,IntPtr.Zero,onForeground,(uint)target.Pid,0,0);
        }));
        if(hook==IntPtr.Zero) Reason="monitor_unavailable";
    }

    // A foreground switch between unrelated applications isn't a conflict.
    internal static string Classify(bool activated,int owner,int targetPid,bool enabled) {
        if(activated || owner==targetPid) return "target_foreground";
        if(!enabled) return "target_disabled";
        return owner==0 ? "foreground_unknown" : null;
    }

    bool CheckForeground() {
        if(Reason!=null) return false;
        IntPtr fg=Engine.GetForegroundWindow();
        // A brief null handle is normal while the user switches applications.
        for(int i=0; i<3 && fg==IntPtr.Zero && !activated; i++) {
            Thread.Sleep(10);
            fg=Engine.GetForegroundWindow();
        }
        Changed |= fg!=initial || activated;
        int pid;
        Engine.GetWindowThreadProcessId(fg,out pid);
        Reason=Classify(activated,pid,target.Pid,Engine.IsWindowEnabled(target.Handle));
        return Reason==null;
    }

    internal void Check() {
        if(Reason==null) {
            Engine.Check(target);
            if(Engine.HasNewWindow(target,existing,false)) Reason="popup";
        }
        if(!CheckForeground()) throw new InvalidOperationException("后台操作已暂停。");
    }

    public void Dispose() {
        if(hook!=IntPtr.Zero) {
            pump.Value.Invoke(new Action(delegate { UnhookWinEvent(hook); }));
            hook=IntPtr.Zero;
        }
        GC.KeepAlive(onForeground);
    }
}
