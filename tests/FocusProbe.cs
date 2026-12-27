// Read-only observer for tests on the user's input desktop. Start with hidden
// stdio pipes: FocusProbe.exe <timeout-seconds> [root-pid ...]. Wait for ready
// before launching children. Commands: pid <id>, verify <ids...>, status, stop.
// EOF also stops.
// Build with Framework csc /target:exe /platform:x64 /r:System.Web.Extensions.dll.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

internal static class FocusProbe {
    // Keep only numeric process relationships in memory. PROCESSENTRY32W's
    // trailing executable name is deliberately not marshalled into a string.
    [StructLayout(LayoutKind.Explicit, Size=568)]
    struct ProcessEntry {
        [FieldOffset(0)] public int size;
        [FieldOffset(8)] public int id;
        [FieldOffset(32)] public int parent;
    }
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags,uint pid);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool Process32FirstW(IntPtr snapshot,ref ProcessEntry entry);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool Process32NextW(IntPtr snapshot,ref ProcessEntry entry);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr p,out long start,out long exit,out long kernel,out long user);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    // Observe new descendants periodically, and on first seeing a window
    // from a new PID. This is not a guarantee of catching short-lived helpers.
    static readonly int self=Process.GetCurrentProcess().Id;
    static readonly HashSet<int> roots=new HashSet<int>();
    static readonly Dictionary<int,IntPtr> live=new Dictionary<int,IntPtr>();
    static readonly HashSet<int> seen=new HashSet<int>();
    static readonly HashSet<int> uncertain=new HashSet<int>();
    // Windows can reuse a PID between workflow runs. Retain only distinct
    // start times for verified descendants, never command lines or titles.
    internal sealed class Lifetimes {
        readonly Dictionary<int,HashSet<long>> starts=new Dictionary<int,HashSet<long>>();
        internal void Record(int id,long birth) {
            HashSet<long> times;
            if(!starts.TryGetValue(id,out times)) starts.Add(id,times=new HashSet<long>());
            times.Add(birth);
        }
        internal int Matched(int id,int expected) {
            HashSet<long> times;
            return starts.TryGetValue(id,out times) ? Math.Min(expected,times.Count) : 0;
        }
    }
    static readonly Lifetimes lifetimes=new Lifetimes();

    internal enum Ancestry { Candidate, PredatesParent, Uncertain, OpenFailed, AlreadyExited, TimeUnavailable }
    internal static Ancestry Lifetime(long birth,long end,long from,long to) {
        if(birth<=0 || end!=0 || from<=0 || (to!=0 && (to<from || birth>to)))
            return Ancestry.Uncertain;
        // Toolhelp retains the creator's numeric PID after it exits. A still
        // running process older than the current holder of that PID cannot be
        // its child. Keep time ties eligible and never infer this on API errors.
        return birth<from ? Ancestry.PredatesParent : Ancestry.Candidate;
    }
    static Ancestry Track(int id,IntPtr parent) {
        if(id==self || id<=0) return Ancestry.Uncertain;
        if(live.ContainsKey(id)) return Ancestry.Candidate;
        IntPtr h=OpenProcess(0x1000,false,id); // PROCESS_QUERY_LIMITED_INFORMATION
        if(h==IntPtr.Zero) return Ancestry.OpenFailed;
        long birth,end,k,u,from,to;
        bool timed=GetProcessTimes(h,out birth,out end,out k,out u);
        if(!timed || birth<=0 || end!=0) {
            CloseHandle(h);
            return timed && end!=0 ? Ancestry.AlreadyExited : Ancestry.TimeUnavailable;
        }
        if(parent!=IntPtr.Zero) {
            var result=GetProcessTimes(parent,out from,out to,out k,out u)
                ? Lifetime(birth,end,from,to) : Ancestry.TimeUnavailable;
            if(result!=Ancestry.Candidate) {
                CloseHandle(h);
                return result;
            }
        }
        live.Add(id,h);
        lifetimes.Record(id,birth);
        data.tracked++;
        return Ancestry.Candidate;
    }
    static bool AddRoot(int id) {
        if(Track(id,IntPtr.Zero)!=Ancestry.Candidate) return false;
        roots.Add(id);
        data.roots=roots.Count;
        return true;
    }
    static void Refresh() {
        IntPtr snap=CreateToolhelp32Snapshot(2,0); // TH32CS_SNAPPROCESS
        if(snap==new IntPtr(-1)) { data.treeErrors++; return; }
        var children=new Dictionary<int,List<int>>();
        try {
            var e=new ProcessEntry {size=Marshal.SizeOf(typeof(ProcessEntry))};
            if(!Process32FirstW(snap,ref e)) { data.treeErrors++; return; }
            seen.Clear();
            uncertain.Clear();
            do {
                seen.Add(e.id);
                List<int> ids;
                if(!children.TryGetValue(e.parent,out ids)) children.Add(e.parent,ids=new List<int>());
                ids.Add(e.id);
            } while(Process32NextW(snap,ref e));
            if(Marshal.GetLastWin32Error()!=18) data.treeErrors++; // ERROR_NO_MORE_FILES
        } finally { CloseHandle(snap); }
        var todo=new Queue<int>(live.Keys);
        while(todo.Count!=0) {
            int parent=todo.Dequeue();
            List<int> ids;
            if(!children.TryGetValue(parent,out ids)) continue;
            foreach(int id in ids) {
                if(id==self || live.ContainsKey(id)) continue;
                var result=Track(id,live[parent]);
                if(result==Ancestry.Candidate) todo.Enqueue(id);
                else if(result==Ancestry.PredatesParent) data.olderProcessSightings++;
                else {
                    uncertain.Add(id);
                    data.missedChildren++;
                    string reason=result.ToString();
                    int count;
                    data.missedReasons.TryGetValue(reason,out count);
                    data.missedReasons[reason]=count+1;
                }
            }
        }
        // Retain a parent handle through discovery so the creation-time check
        // also works for children whose parent exited since the last scan.
        RetireExited();
    }
    static void RetireExited() {
        foreach(int id in new List<int>(live.Keys)) {
            long start,end,k,u;
            if(GetProcessTimes(live[id],out start,out end,out k,out u) && end==0) continue;
            CloseHandle(live[id]);
            live.Remove(id);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Gui {
        public int size,flags;
        public IntPtr active,focus,capture,menu,move,caret;
        public int left,top,right,bottom;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Message {
        public IntPtr hwnd;
        public uint msg;
        public IntPtr wp,lp;
        public uint time;
        public int x,y;
        public uint priv;
    }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(int id,ref Gui info);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool GetCursorPos(out long point);
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll")] static extern bool PeekMessage(out Message msg,IntPtr h,uint min,uint max,uint remove);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref Message msg);
    [DllImport("user32.dll")] static extern uint MsgWaitForMultipleObjectsEx(uint count,IntPtr handles,uint millis,uint mask,uint flags);
    delegate void EventCb(IntPtr hook,uint ev,IntPtr h,int obj,int child,uint thread,uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min,uint max,IntPtr module,EventCb cb,uint process,uint tid,uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr handle);

    public class Count {
        public int total,owned,other,unknown,noWindow,taskMatches;
        // A second check uses the task host's own list of PIDs, including
        // children that might have exited before ancestry could be checked.
        // Keep only numeric IDs in this process, never window names or text.
        readonly HashSet<int> observed=new HashSet<int>();
        internal void Verify(HashSet<int> tasks) {
            taskMatches=0;
            foreach(int id in tasks) if(observed.Contains(id)) taskMatches++;
        }
        internal void Record(IntPtr hwnd,bool sample=false) {
            total++;
            if(sample && hwnd==IntPtr.Zero) { noWindow++; return; }
            int id;
            if(hwnd==IntPtr.Zero || GetWindowThreadProcessId(hwnd,out id)==0 || id<=0) { unknown++; return; }
            observed.Add(id);
            if(!seen.Contains(id) && !live.ContainsKey(id)) Refresh();
            if(live.ContainsKey(id)) owned++;
            else if(!seen.Contains(id) || uncertain.Contains(id)) unknown++;
            else other++;
        }
    }
    public class Data {
        public string phase;
        public bool fgHook,focusHook;
        public long elapsedMs,cpuMs;
        public int roots,tracked,treeErrors,missedChildren,olderProcessSightings;
        public Dictionary<string,int> missedReasons=new Dictionary<string,int>();
        public int taskIds,taskIdsTracked;
        public int taskStarts,taskStartsTracked,uncertainTaskIds;
        public int samples,unavailable,pointerChanges,clipboardChanges,foregroundChanges,focusChanges;
        public Count fgEvents=new Count(),focusEvents=new Count(),fgSamples=new Count(),focusSamples=new Count();
    }
    static readonly Data data=new Data();
    static long previousPoint;
    static uint previousSequence;
    static IntPtr previousForeground,previousFocus;
    static readonly int guiSize=Marshal.SizeOf(typeof(Gui));
    static void Sample() {
        var g=new Gui {size=guiSize};
        var fg=GetForegroundWindow();
        uint seq=GetClipboardSequenceNumber();
        long point;
        if(!GetGUIThreadInfo(0,ref g) || !GetCursorPos(out point)) { data.unavailable++; return; }
        if(data.samples!=0) {
            if(fg!=previousForeground) data.foregroundChanges++;
            if(g.focus!=previousFocus) data.focusChanges++;
            if(point!=previousPoint) data.pointerChanges++;
            if(seq!=previousSequence) data.clipboardChanges++;
        }
        data.fgSamples.Record(fg,true);
        data.focusSamples.Record(g.focus,true);
        previousPoint=point;
        previousSequence=seq;
        previousForeground=fg;
        previousFocus=g.focus;
        data.samples++;
    }
    static void Event(IntPtr hook,uint ev,IntPtr h,int obj,int child,uint thread,uint time) {
        if(ev==3) data.fgEvents.Record(h);
        if(ev==0x8005) data.focusEvents.Record(h);
    }

    static readonly ConcurrentQueue<string> commands=new ConcurrentQueue<string>();
    static readonly HashSet<int> tasks=new HashSet<int>();
    static readonly Dictionary<int,int> requestedStarts=new Dictionary<int,int>();
    static void VerifyTasks() {
        data.taskIds=tasks.Count;
        data.taskIdsTracked=data.taskStarts=data.taskStartsTracked=data.uncertainTaskIds=0;
        foreach(int id in tasks) {
            int count=requestedStarts[id],matched=lifetimes.Matched(id,count);
            if(matched>0) data.taskIdsTracked++;
            if(uncertain.Contains(id)) data.uncertainTaskIds++;
            data.taskStarts+=count;
            data.taskStartsTracked+=matched;
        }
        data.fgEvents.Verify(tasks);
        data.focusEvents.Verify(tasks);
        data.fgSamples.Verify(tasks);
        data.focusSamples.Verify(tasks);
    }
    static readonly Stopwatch clock=new Stopwatch();
    static void ReadCommands() {
        try {
            string line;
            while((line=Console.ReadLine())!=null) commands.Enqueue(line.Trim());
        } catch(System.IO.IOException) { }
        commands.Enqueue("stop");
    }
    static void Report(string phase) {
        data.phase=phase;
        data.elapsedMs=clock.ElapsedMilliseconds;
        using(var p=Process.GetCurrentProcess()) data.cpuMs=(long)p.TotalProcessorTime.TotalMilliseconds;
        Console.WriteLine(new JavaScriptSerializer().Serialize(data));
    }
    static int Main(string[] args) {
        // Losing the pipe owner should shut down quietly like a normal EOF.
        try { return Run(args); }
        catch(System.IO.IOException) { return 1; }
    }
    static int Run(string[] args) {
        int seconds,id;
        if(IntPtr.Size!=8 || args.Length<1 || !int.TryParse(args[0],out seconds) || seconds<1 || seconds>3600) {
            Console.Error.WriteLine("Usage: FocusProbe.exe (x64) <timeout-seconds: 1..3600> [root-pid ...]");
            return 2;
        }
        EventCb cb=Event;
        IntPtr fg=IntPtr.Zero,focus=IntPtr.Zero;
        try {
            for(int i=1;i<args.Length;i++) {
                if(!int.TryParse(args[i],out id) || !AddRoot(id)) { Report("invalid-pid"); return 2; }
            }
            fg=SetWinEventHook(3,3,IntPtr.Zero,cb,0,0,2);
            focus=SetWinEventHook(0x8005,0x8005,IntPtr.Zero,cb,0,0,2);
            data.fgHook=fg!=IntPtr.Zero;
            data.focusHook=focus!=IntPtr.Zero;
            if(!data.fgHook || !data.focusHook) { Report("hook-failed"); return 1; }
            new Thread(ReadCommands) {IsBackground=true}.Start();
            Refresh();
            clock.Start();
            Sample();
            Report("ready");
            long nextSample=12,nextScan=400;
            while(clock.ElapsedMilliseconds<seconds*1000) {
                Message msg;
                for(int i=0;i<100 && PeekMessage(out msg,IntPtr.Zero,0,0,1);i++) DispatchMessage(ref msg);
                long now=clock.ElapsedMilliseconds;
                if(now>=nextScan) { Refresh(); nextScan=now+400; }
                if(now>=nextSample) { Sample(); nextSample=now+12; }
                string line;
                if(commands.TryDequeue(out line)) {
                    if(line=="stop") { Refresh(); Sample(); VerifyTasks(); Report("stopped"); return 0; }
                    if(line=="status") { Refresh(); Report("running"); }
                    else if(line.StartsWith("verify ",StringComparison.Ordinal)) {
                        foreach(var part in line.Substring(7).Split(' ')) {
                            if(!int.TryParse(part,out id) || id<=0) { Report("invalid-pid"); return 2; }
                            tasks.Add(id);
                            int count;
                            requestedStarts.TryGetValue(id,out count);
                            requestedStarts[id]=count+1;
                        }
                    }
                    else if(line.StartsWith("pid ",StringComparison.Ordinal) && int.TryParse(line.Substring(4),out id) && AddRoot(id)) {
                        Refresh();
                        Report("added");
                    } else Report("invalid-command");
                }
                MsgWaitForMultipleObjectsEx(0,IntPtr.Zero,(uint)Math.Max(1,nextSample-clock.ElapsedMilliseconds),0x04ff,4);
            }
            Report("expired");
            return 0;
        } finally {
            if(fg!=IntPtr.Zero) UnhookWinEvent(fg);
            if(focus!=IntPtr.Zero) UnhookWinEvent(focus);
            GC.KeepAlive(cb);
            foreach(IntPtr h in live.Values) CloseHandle(h);
        }
    }
}
