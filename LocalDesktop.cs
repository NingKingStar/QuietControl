using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

// Owns one disposable GUI process. The MCP worker and optional renderers
// run on the private desktop. The authorization panel stays on the user's desktop.
internal sealed partial class LocalDesktop {
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Startup {
        internal int size;
        internal string reserved, desktop, title;
        internal int x,y,w,h,cols,rows,fill,flags;
        internal short show, length;
        internal IntPtr extra,stdin,stdout,stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct LaunchInfo { internal IntPtr process, thread; internal int pid,tid; }
    [DllImport("user32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,int flags,int access,IntPtr security);
    [DllImport("user32.dll",SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desk);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int tid);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desk);
    delegate bool WindowProc(IntPtr window,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desk,WindowProc callback,IntPtr data);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr desk,int index,IntPtr data,int size,out int len);
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern bool CreateProcess(string path,StringBuilder cmd,IntPtr procSec,IntPtr threadSec,bool inherit,
        int flags,IntPtr env,string dir,ref Startup startup,out LaunchInfo info);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr sa,string name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,byte[] data,int length);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll")] static extern int WaitForSingleObject(IntPtr handle,int ms);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    readonly string mode;
    internal readonly string AppPath;
    internal string Mode { get { return mode; } }
    readonly DesktopPanel panel;
    IntPtr original,desk,job,process;
    [DllImport("user32.dll")] internal static extern uint GetClipboardSequenceNumber();
    internal bool CharacterMap {get;private set;}
    string name;
    bool attempted;
    volatile bool unresponsive;
    internal int Pid { get; private set; }
    internal string Note { get; private set; }

    internal LocalDesktop(string option,DesktopPanel ui,Func<bool> cancelled,string appPath=null) {
        Require(option=="app" ? !String.IsNullOrEmpty(appPath) : appPath==null,"自动模式需要已授权的程序路径。");
        mode=option;
        AppPath=appPath;
        panel=ui;
        stopped=cancelled;
        Note=panel==null?"等待创建临时桌面。":"等待用户在本机选择并批准程序。";
    }
    internal static void Require(bool condition,string reason) {
        if(!condition) throw new InvalidOperationException(reason);
    }
    static void Win(bool success,string message) {
        if(!success) throw new Win32Exception(Marshal.GetLastWin32Error(),message+" ("+Marshal.GetLastWin32Error()+")");
    }
    internal static bool OnTestDesktop() {
        var desk=GetThreadDesktop(GetCurrentThreadId());
        return Input(desk,false) && NameOf(desk).StartsWith("QuietControl-",StringComparison.Ordinal);
    }
    static bool Input(IntPtr handle,bool expected) {
        int len;
        var p=Marshal.AllocHGlobal(4);
        try { return handle!=IntPtr.Zero && GetUserObjectInformation(handle,6,p,4,out len) &&
            len==4 && (Marshal.ReadInt32(p)!=0)==expected; }
        finally { Marshal.FreeHGlobal(p); }
    }
    internal static string NameOf(IntPtr handle) {
        int len;
        var p=Marshal.AllocHGlobal(512);
        try {
            Require(handle!=IntPtr.Zero && GetUserObjectInformation(handle,2,p,512,out len),"无法核实线程所在桌面。");
            return Marshal.PtrToStringUni(p);
        } finally { Marshal.FreeHGlobal(p); }
    }
    void CheckDesktop() {
        Require(!stopped() && (panel==null || !panel.Stopped),"已停止控制。");
        Require(desk!=IntPtr.Zero && Input(original,true) && Input(desk,false)
            && NameOf(GetThreadDesktop(GetCurrentThreadId()))==name,
            "桌面已切换、锁定或无法核实，已暂停。");
    }
    internal void Check(Target target=null) {
        CheckDesktop();
        Require(process!=IntPtr.Zero && WaitForSingleObject(process,0)==258,"测试实例已退出。请重新启动服务。");
        if(target==null) return;
        int pid;
        var tid=Engine.GetWindowThreadProcessId(target.Handle,out pid);
        bool found=false;
        EnumDesktopWindows(desk,delegate(IntPtr h,IntPtr unused) {
            if(h!=target.Handle) return true;
            found=true;
            return false;
        },IntPtr.Zero);
        Require(tid>0 && pid==Pid && target.Pid==Pid && found,
            "窗口不属于本次启动的隔离实例。");
        Engine.Check(target);
    }
    // Native buttons may enter a nested message loop and wait for the user.
    // Keep one bounded send in flight while the session checks for an actual
    // modal child. No second delivery, even if the sender returns late.
    internal bool ClickButton(Target target,Action validate,Func<bool> send) {
        bool complete=false;
        int started=0;
        Exception failure=null;
        var sender=new Thread(()=>{
            try {
                Win(SetThreadDesktop(desk),"无法核实按钮所在桌面");
                validate();
                Volatile.Write(ref started,1);
                complete=send(); // no session or UIA access after this point
            } catch(Exception e) { failure=e; }
        }) { IsBackground=true };
        sender.Start();
        while(!sender.Join(40)) {
            if(Volatile.Read(ref started)==1 && Engine.HasModalChild(target)) {
                Check(target);
                return false;
            }
        }
        if(failure!=null) throw failure;
        return complete;
    }

    // PrintWindow is synchronous and may block in the application's renderer.
    // Never reuse a thread that has already been bound to a different desktop.
    internal byte[] Capture(Func<byte[]> render) {
        Check();
        byte[] data=null;
        Exception failure=null;
        var renderer=new Thread(()=>{
            try {
                Win(SetThreadDesktop(desk),"无法核验绘图桌面");
                data=render();
            } catch(Exception e) { failure=e; }
        }) { IsBackground=true };
        renderer.Start();
        if(!renderer.Join(3000)) {
            unresponsive=true;
            Note="应用绘图超时，已停止后续操作。请结束本次测试。";
            throw new TimeoutException(Note);
        }
        if(failure!=null) throw failure;
        return data;
    }
    internal static void CheckFile(string file,bool requireNew=true) {
        Require(Path.IsPathRooted(file) && !file.StartsWith(@"\\") &&
            String.Equals(Path.GetExtension(file),".exe",StringComparison.OrdinalIgnoreCase) &&
            new DriveInfo(Path.GetPathRoot(file)).DriveType==DriveType.Fixed,
            "仅支持本地固定磁盘上的传统 GUI 程序。");
        using(var reader=new BinaryReader(File.OpenRead(file))) {
            var stream=reader.BaseStream;
            stream.Position=60;
            int header=reader.ReadInt32();
            Require(header>0 && header<=stream.Length-94,"不是有效的 Windows 应用。");
            stream.Position=header;
            Require(reader.ReadUInt32()==0x4550,"不是 Windows 应用。");
            stream.Position=header+24+68; // IMAGE_OPTIONAL_HEADER.Subsystem, PE32 and PE32+
            Require(reader.ReadUInt16()==2,"只接受 Windows GUI 应用。");
        }
        if(!requireNew) return;
        var peers=Process.GetProcessesByName(Path.GetFileNameWithoutExtension(file));
        foreach(var peer in peers) peer.Dispose();
        Require(peers.Length==0,"已有同名应用正在运行。为避免转回原窗口，未启动。");
    }
    void Launch(string file,bool demo) {
        Require(Environment.Is64BitProcess,"请使用 x64 版本。");
        if(!demo) CheckFile(file);
        original=GetThreadDesktop(GetCurrentThreadId());
        Require(Input(original,true),"当前桌面不可用，请在 Windows 解锁后再试。");
        name="QuietControl-"+Guid.NewGuid().ToString("N");
        // READOBJECTS | CREATEWINDOW | CREATEMENU | ENUMERATE | WRITEOBJECTS.
        // No desktop switching or hook permissions requested.
        CharacterMap=String.Equals(Path.GetFileName(file),"charmap.exe",StringComparison.OrdinalIgnoreCase);
        desk=CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0xc7,IntPtr.Zero);
        Win(desk!=IntPtr.Zero,"创建临时桌面失败");
        Win(SetThreadDesktop(desk),"无法绑定临时桌面");
        CheckDesktop();
        job=CreateJobObject(IntPtr.Zero,null);
        Win(job!=IntPtr.Zero,"无法创建本地任务");
        // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION. Only one process, killed
        // on the last job handle close (including abnormal server exits).
        var limits=new byte[144];
        BitConverter.GetBytes(0x2008).CopyTo(limits,16);
        BitConverter.GetBytes(1).CopyTo(limits,40);
        Win(SetInformationJobObject(job,9,limits,limits.Length),"设置进程范围失败");
        // JobObjectBasicUIRestrictions: also restrict USER handles from
        // outside this job (including broadcasts to unrelated windows).
        const int handles=1,clipboardAccess=6,systemParameters=8,display=16,desktops=64,logoff=128;
        byte[] restrictions=BitConverter.GetBytes(handles|clipboardAccess|systemParameters|display|desktops|logoff);
        Win(SetInformationJobObject(job,4,restrictions,restrictions.Length),"限制系统交互失败");
        var start=new Startup { size=Marshal.SizeOf(typeof(Startup)), desktop=@"WinSta0\"+name };
        LaunchInfo info;
        var cmd=new StringBuilder("\""+file+"\""+(demo?" --child-surface":""));
        Win(CreateProcess(file,cmd,IntPtr.Zero,IntPtr.Zero,false,4,IntPtr.Zero,Path.GetDirectoryName(file),ref start,out info),
            "启动测试程序失败");
        bool owned=false;
        try {
            process=info.process;
            Pid=info.pid;
            owned=AssignProcessToJobObject(job,process);
            Win(owned,"无法限制测试进程，已取消");
            if(mode=="app") DesktopLaunchPolicy.VerifyProcess(process,file);
            CheckDesktop();
            StartObserving();
            Win(ResumeThread(info.thread)!=uint.MaxValue,"启动测试进程失败");
        } finally {
            if(!owned) TerminateProcess(info.process,1);
            CloseHandle(info.thread);
        }
    }

    internal bool Ready() {
        if(unresponsive) return false;
        if(!attempted) {
            string file=mode=="app" ? AppPath : panel!=null ? panel.ApprovedPath : mode=="charmap" ?
                Path.Combine(Environment.SystemDirectory,"charmap.exe") : Application.ExecutablePath;
            if(file==null) return false;
            attempted=true;
            try {
                using(var image=mode=="app"?DesktopLaunchPolicy.OpenImage(file):null) {
                    Launch(file,mode=="demo");
                }
                Note="临时桌面已启动，仅允许本次测试进程。";
            } catch(Exception e) { Note=e.Message; StopProcess(); }
        }
        if(process!=IntPtr.Zero) {
            try {
                Check();
                ObserveClipboard();
                Note=PauseReason ?? ("临时桌面运行中，测试进程 "+Pid+"。");
            }
            catch(Exception e) { Note=e.Message; if(panel!=null) panel.Status=Note; return false; }
        }
        if(panel!=null) panel.Status=Note;
        return process!=IntPtr.Zero;
    }

    internal void StopProcess() {
        if(job!=IntPtr.Zero) { CloseHandle(job); job=IntPtr.Zero; }
        if(process!=IntPtr.Zero) {
            WaitForSingleObject(process,1500);
            CloseHandle(process);
            process=IntPtr.Zero;
        }
    }

    internal void ReleaseDesktop() {
        if(desk!=IntPtr.Zero) CloseDesktop(desk);
    }
}
