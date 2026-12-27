// Used only by a disposable test build. Windows reports no foreground HWND
// on an inactive desktop. Return a real peer fixture HWND without activating
// anything, only on this test's exact non-input desktop. Fail closed elsewhere.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

internal static class ExistingForeground {
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int id);

    internal static IntPtr Read() {
        Guid run;
        if(!LocalDesktop.OnTestDesktop() ||
           !Guid.TryParseExact(Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST"),"N",out run) ||
           run==Guid.Empty || LocalDesktop.NameOf(GetThreadDesktop(GetCurrentThreadId()))!="QuietControl-"+run.ToString("N"))
            return IntPtr.Zero;
        string here=AppDomain.CurrentDomain.BaseDirectory;
        string root=Directory.GetParent(here.TrimEnd('\\')).FullName;
        int pid;
        if(!Int32.TryParse(File.ReadAllText(Path.Combine(here,"foreground.txt")),out pid) || pid<=0)
            return IntPtr.Zero;
        string file=Path.Combine(root,"project","bin","Fixture"+run.ToString("N")+".exe");
        using(var peer=Process.GetProcessById(pid)) {
            DesktopLaunchPolicy.VerifyProcess(peer.Handle,file);
            var windows=Engine.Windows(pid);
            foreach(var w in windows)
                if(w.Title=="AutoSurface "+pid && !peer.HasExited) return w.Handle;
        }
        return IntPtr.Zero;
    }
}
