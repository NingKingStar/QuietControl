// In the PowerShell test driver only. No desktop APIs, process control or UI.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public sealed class QuietExperimentLoad : IDisposable {
    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle,out long kernel,out long user);
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags,uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32FirstW(IntPtr h,ref Entry e);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool Process32NextW(IntPtr h,ref Entry e);
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Entry {
        public uint size,usage,id;
        public UIntPtr heap;
        public uint module,threads,parent;
        public int priority;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string image;
    }
    readonly StreamWriter output;
    readonly Thread sampler;
    readonly ManualResetEvent stop=new ManualResetEvent(false);
    readonly int root=Process.GetCurrentProcess().Id;
    volatile string phase="build";
    Exception error;
    public string Phase {set {phase=value;}}
    public QuietExperimentLoad(string file) {
        output=new StreamWriter(new FileStream(file,FileMode.CreateNew,FileAccess.Write,FileShare.Read));
        output.AutoFlush=true;
        output.WriteLine("utc,phase,intervalMs,machinePct,compilerCount,compilerPct,csControllerPct,rustControllerPct,targetPct,otherRustCount,otherRustPct");
        sampler=new Thread(Run){IsBackground=true,Priority=ThreadPriority.BelowNormal};
        sampler.Start();
    }
    static Dictionary<uint,Entry> Snapshot(){
        var map=new Dictionary<uint,Entry>();
        var h=CreateToolhelp32Snapshot(2,0);
        if(h==new IntPtr(-1))throw new InvalidOperationException("No process snapshot");
        try{
            Entry e=new Entry{size=(uint)Marshal.SizeOf(typeof(Entry))};
            if(!Process32FirstW(h,ref e))throw new InvalidOperationException("No process list");
            do{map[e.id]=e;}while(Process32NextW(h,ref e));
        }finally{CloseHandle(h);}
        return map;
    }
    bool Ours(Dictionary<uint,Entry> all,Entry e) {
        for(int i=0;i<32;i++){
            if(e.parent==root)return true;
            if(e.parent==0 || !all.TryGetValue(e.parent,out e))break;
        }
        return false;
    }
    void Run(){
        try{
            long previousTotal=0,previousIdle=0;
            var before=new Dictionary<long,long>();
            DateTime last=DateTime.UtcNow;
            do {
                long idle,kernel,user;
                var now=DateTime.UtcNow;
                if(!GetSystemTimes(out idle,out kernel,out user))throw new InvalidOperationException("No CPU times");
                long total=kernel+user, elapsed=total-previousTotal;
                var next=new Dictionary<long,long>();
                var map=Snapshot();
                var cost=new double[5];
                int own=0,others=0;
                foreach(var e in map.Values){
                    var exe=e.image.ToLowerInvariant();
                    bool compiler=exe=="rustc.exe" || exe=="cargo.exe" || exe=="rust-lld.exe";
                    bool project=exe.StartsWith("qccount",StringComparison.Ordinal) ||
                        exe.StartsWith("qcreview",StringComparison.Ordinal);
                    if(!compiler && !project && exe!="quietdesktop.exe" && exe!="workflowhost.exe" && exe!="quiet-rust.exe")continue;
                    bool ours=Ours(map,e);
                    if(!ours && !compiler)continue;
                    int index;
                    if(compiler){index=ours?0:4;if(ours)own++;else others++;}
                    else if(exe=="quiet-rust.exe")index=2;
                    else {
                        Entry parent;
                        if(!map.TryGetValue(e.parent,out parent))continue;
                        index=parent.image.Equals("node.exe",StringComparison.OrdinalIgnoreCase)?1:3;
                    }
                    try{
                        using(var p=Process.GetProcessById((int)e.id)){
                            var start=p.StartTime.ToUniversalTime();
                            long key=start.Ticks ^ ((long)e.id<<32);
                            long ticks=p.TotalProcessorTime.Ticks,old;
                            next[key]=ticks;
                            if(elapsed>0 && (before.TryGetValue(key,out old) || start>=last))
                                cost[index]+=100.0*Math.Max(0,ticks-old)/elapsed;
                        }
                    }catch(ArgumentException){}catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
                }
                if(previousTotal!=0 && elapsed>0)
                    output.WriteLine(String.Format(CultureInfo.InvariantCulture,
                      "{0:o},{1},{2:F0},{3:F2},{4},{5:F2},{6:F2},{7:F2},{8:F2},{9},{10:F2}",
                      now,phase,(now-last).TotalMilliseconds,100.0*(1.0-(double)(idle-previousIdle)/elapsed),
                      own,cost[0],cost[1],cost[2],cost[3],others,cost[4]));
                before=next;previousTotal=total;previousIdle=idle;last=now;
            }while(!stop.WaitOne(500));
        }catch(Exception e){error=e;}
    }
    public void Dispose(){
        stop.Set();sampler.Join();output.Dispose();stop.Dispose();
        if(error!=null)throw new InvalidOperationException("CPU sampler failed",error);
    }
}
