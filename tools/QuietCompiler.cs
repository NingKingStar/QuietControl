using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

// Loaded only by the local build script. Compilers can spawn linkers and build
// scripts, so this job has no single-process limit. Use trusted projects only.
public sealed class QuietCompiler : IDisposable {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct StartupEx {
        internal int size;
        internal string reserved,desktop,title;
        internal int x,y,w,h,cols,rows,fill,flags;
        internal short show,length;
        internal IntPtr extra,stdin,stdout,stderr,attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Launch { internal IntPtr process,thread; internal int pid,tid; }
    [DllImport("user32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,int flags,int access,IntPtr security);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr handle);
    [DllImport("user32.dll",SetLastError=true)] static extern bool GetUserObjectInformationW(IntPtr desk,int index,out int value,int size,out int length);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security,string name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,byte[] data,int length);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,int flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr prev,IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern bool CreateProcess(string file,StringBuilder command,IntPtr procSec,IntPtr threadSec,bool inherit,int flags,IntPtr env,string dir,ref StartupEx startup,out Launch info);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll",SetLastError=true)] static extern int WaitForSingleObject(IntPtr handle,int ms);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out int code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    // Slow log consumers must not allow an unbounded queue or starve timeouts.
    readonly BlockingCollection<string> lines=new BlockingCollection<string>(512);
    readonly CancellationTokenSource cancel=new CancellationTokenSource();
    readonly Stopwatch clock=new Stopwatch();
    IntPtr job,desk,process;
    Task reader;
    int timeout;
    public int ExitCode { get;private set; }
    public bool TimedOut { get;private set; }
    public int Pid { get;private set; }

    static void Check(bool ok) { if(!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    // Quote each argument for the Windows C runtime. No cmd.exe or shell parsing.
    static void Append(StringBuilder cmd,string value) {
        if(value==null || value.IndexOf('\0')>=0) throw new ArgumentException("Invalid compiler argument.");
        if(cmd.Length!=0) cmd.Append(' ');
        cmd.Append('"');
        int slashes=0;
        foreach(char c in value) {
            if(c=='\\') { slashes++; continue; }
            cmd.Append('\\',c=='"' ? 2*slashes+1 : slashes).Append(c);
            slashes=0;
        }
        cmd.Append('\\',2*slashes).Append('"');
    }
    public static QuietCompiler Start(string file,string[] args,string directory,int seconds) {
        if(!Environment.Is64BitProcess || seconds<1) throw new ArgumentException("Use x64 with a positive timeout.");
        var cmd=new StringBuilder();
        Append(cmd,file);
        foreach(string arg in args) Append(cmd,arg);
        var build=new QuietCompiler { timeout=seconds };
        try { build.LaunchCompiler(file,cmd,directory); return build; }
        catch { build.Dispose(); throw; }
    }
    void LaunchCompiler(string file,StringBuilder cmd,string directory) {
        string name="QuietBuild-"+Guid.NewGuid().ToString("N");
        desk=CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0xc7,IntPtr.Zero);
        Check(desk!=IntPtr.Zero);
        int active,length;
        Check(GetUserObjectInformationW(desk,6,out active,4,out length));
        if(active!=0 || length!=4) throw new InvalidOperationException("Build desktop is not isolated.");
        job=CreateJobObject(IntPtr.Zero,null);
        Check(job!=IntPtr.Zero);
        var limits=new byte[144]; // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        BitConverter.GetBytes(0x2000).CopyTo(limits,16); // KILL_ON_JOB_CLOSE
        Check(SetInformationJobObject(job,9,limits,limits.Length));
        Check(SetInformationJobObject(job,4,BitConverter.GetBytes(0xdf),4)); // restrict UI and clipboard
        using(var input=new AnonymousPipeServerStream(PipeDirection.Out,HandleInheritability.Inheritable)) {
            var output=new AnonymousPipeServerStream(PipeDirection.In,HandleInheritability.Inheritable);
            try {
                var startup=new StartupEx {
                    size=Marshal.SizeOf(typeof(StartupEx)),desktop=@"WinSta0\"+name,flags=0x101,
                    stdin=input.ClientSafePipeHandle.DangerousGetHandle(),
                    stdout=output.ClientSafePipeHandle.DangerousGetHandle()
                };
                startup.stderr=startup.stdout;
                var pi=Spawn(file,cmd,directory,ref startup);
                process=pi.process;
                Pid=pi.pid;
                try {
                    input.DisposeLocalCopyOfClientHandle();
                    output.DisposeLocalCopyOfClientHandle();
                    reader=Task.Run(()=>{
                        using(var text=new StreamReader(output,Encoding.UTF8)) {
                            string line;
                            while((line=text.ReadLine())!=null) lines.Add(line,cancel.Token);
                        }
                    });
                    clock.Start();
                    Check(ResumeThread(pi.thread)!=uint.MaxValue);
                } finally { CloseHandle(pi.thread); }
            } catch { if(reader==null) output.Dispose(); throw; }
        } // no interactive input
    }
    Launch Spawn(string file,StringBuilder cmd,string directory,ref StartupEx startup) {
        // Assign the job at creation, before resume, even if this host is
        // interrupted. Only the two pipe handles may cross into the child.
        IntPtr size=IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
        Check(size!=IntPtr.Zero);
        IntPtr list=Marshal.AllocHGlobal(size);
        try {
            Check(InitializeProcThreadAttributeList(list,2,0,ref size));
            startup.attributes=list;
            IntPtr handles=Marshal.AllocHGlobal(3*IntPtr.Size);
            try {
                Marshal.WriteIntPtr(handles,startup.stdin);
                Marshal.WriteIntPtr(handles,IntPtr.Size,startup.stdout);
                Marshal.WriteIntPtr(handles,2*IntPtr.Size,job);
                Check(UpdateProcThreadAttribute(list,0,(IntPtr)0x20002,handles,(IntPtr)(2*IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
                Check(UpdateProcThreadAttribute(list,0,(IntPtr)0x2000d,handles+2*IntPtr.Size,(IntPtr)IntPtr.Size,IntPtr.Zero,IntPtr.Zero));
                Launch pi;
                // CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED
                Check(CreateProcess(file,cmd,IntPtr.Zero,IntPtr.Zero,true,0x08080004,IntPtr.Zero,directory,ref startup,out pi));
                return pi;
            } finally {
                DeleteProcThreadAttributeList(list);
                Marshal.FreeHGlobal(handles);
            }
        } finally { Marshal.FreeHGlobal(list); }
    }
    // Short waits let PowerShell run its finally block promptly on cancellation.
    public bool Poll() {
        if(process!=IntPtr.Zero) {
            int wait=WaitForSingleObject(process,lines.Count==0 ? 100 : 0);
            if(wait==258 && clock.Elapsed.TotalSeconds<timeout) return false;
            Check(wait==0 || wait==258);
            int code;
            Check(GetExitCodeProcess(process,out code));
            TimedOut=wait==258;
            ExitCode=TimedOut ? 124 : code;
            CloseHandles();
            clock.Restart();
        }
        // Let PowerShell drain any buffered output before waiting for EOF.
        if(lines.Count>0) { clock.Restart(); return false; }
        if(reader.Wait(50)) return lines.Count==0;
        if(clock.ElapsedMilliseconds>2000) throw new TimeoutException("Compiler output did not close.");
        return false;
    }
    public IEnumerable<string> ReadBatch() {
        string line;
        for(int i=0;i<256 && lines.TryTake(out line);i++) yield return line;
    }
    public void Dispose() {
        CloseHandles();
        cancel.Cancel();
    }
    void CloseHandles() {
        if(job!=IntPtr.Zero) { CloseHandle(job); job=IntPtr.Zero; }
        if(process!=IntPtr.Zero) { CloseHandle(process); process=IntPtr.Zero; }
        if(desk!=IntPtr.Zero) { CloseDesktop(desk); desk=IntPtr.Zero; }
    }
}
