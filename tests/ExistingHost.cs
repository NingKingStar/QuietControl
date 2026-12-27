// Only run as a hidden child of test-desktop-existing.mjs. The fixtures and
// the server inherit separate jobs, so an MCP EOF cannot close the fixtures.
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class ExistingHost {
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Startup {
        internal int size;
        internal string reserved,desktop,title;
        internal int x,y,w,h,cols,rows,fill,flags;
        internal short show,length;
        internal IntPtr extra,stdin,stdout,stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Child { internal IntPtr process,thread; internal int pid,tid; }
    [DllImport("user32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,int flags,int access,IntPtr security);
    [DllImport("user32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern IntPtr OpenDesktop(string name,int flags,bool inherit,int access);
    [DllImport("user32.dll",SetLastError=true)] static extern bool SetThreadDesktop(IntPtr desk);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int tid);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(IntPtr h,int n,out int v,int bytes,out int len);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(
        IntPtr h,int n,StringBuilder v,int bytes,out int len);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    delegate bool WindowProc(IntPtr window,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desk,WindowProc callback,IntPtr data);
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int index);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)]
    static extern bool CreateProcess(string path,StringBuilder cmd,IntPtr procSec,IntPtr threadSec,bool inherit,
        int flags,IntPtr env,string dir,ref Startup startup,out Child info);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr sa,string name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,byte[] data,int length);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll")] static extern int WaitForSingleObject(IntPtr handle,int ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out int code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    static IntPtr desk,job;
    static string name;
    static void Require(bool ok) {
        if(!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    static void Verify(IntPtr desktop) {
        int input,len;
        var actual=new StringBuilder(128);
        if(desktop==IntPtr.Zero || !GetUserObjectInformationW(desktop,6,out input,4,out len) ||
           len!=4 || input!=0 || !GetUserObjectInformation(desktop,2,actual,actual.Capacity*2,out len) ||
           actual.ToString()!=name) throw new InvalidOperationException("Expected a private non-input test desktop");
    }
    static Child Start(string file,bool server) {
        Verify(GetThreadDesktop(GetCurrentThreadId()));
        var startup=new Startup {size=Marshal.SizeOf(typeof(Startup)),desktop=@"WinSta0\"+name};
        if(server) {
            startup.flags=0x100;
            startup.stdin=GetStdHandle(-10);
            startup.stdout=GetStdHandle(-11);
            startup.stderr=GetStdHandle(-12);
        }
        var command=new StringBuilder("\""+file+"\""+(server?" --mcp-desktop --interactive":""));
        Child child;
        Require(CreateProcess(file,command,IntPtr.Zero,IntPtr.Zero,server,0x08000004,
            IntPtr.Zero,Path.GetDirectoryName(file),ref startup,out child));
        try {
            Require(AssignProcessToJobObject(job,child.process));
            Require(ResumeThread(child.thread)!=uint.MaxValue);
            return child;
        } catch {
            TerminateProcess(child.process,1);
            throw;
        } finally { CloseHandle(child.thread); }
    }
    static bool Visible(Child child) {
        Verify(desk);
        if(WaitForSingleObject(child.process,0)!=258) throw new InvalidOperationException("Fixture exited");
        bool found=false;
        EnumDesktopWindows(desk,delegate(IntPtr window,IntPtr unused) {
            int pid;
            if(GetWindowThreadProcessId(window,out pid)!=0 && pid==child.pid && IsWindowVisible(window))
                found=true;
            return !found;
        },IntPtr.Zero);
        return found;
    }
    static Child Fixture(string path) {
        var child=Start(path,false);
        for(int i=0;i<200;i++) {
            if(Visible(child)) return child;
            Thread.Sleep(30);
        }
        throw new TimeoutException("No private fixture window");
    }
    static int Main(string[] args) {
        try { return Run(args); }
        catch(Exception e) { Console.Error.WriteLine(e); return 1; }
        finally { if(job!=IntPtr.Zero) CloseHandle(job); }
    }
    static int Run(string[] args) {
        Guid run;
        bool simulated=args.Length==1 && args[0]=="--simulated";
        bool server=simulated || (args.Length==1 && args[0]=="--server");
        string root=AppDomain.CurrentDomain.BaseDirectory;
        if((args.Length!=0 && !server) || !Environment.Is64BitProcess ||
           !Guid.TryParseExact(Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST"),"N",out run) ||
           run==Guid.Empty || Environment.GetEnvironmentVariable("LOCALAPPDATA")!=Path.Combine(root,"profile")) return 2;
        name="QuietControl-"+run.ToString("N");
        // No DESKTOP_SWITCHDESKTOP. The bound desktop is released on thread exit.
        desk=server?OpenDesktop(name,0,false,0xc7):CreateDesktop(name,IntPtr.Zero,IntPtr.Zero,0,0xc7,IntPtr.Zero);
        Verify(desk);
        Require(SetThreadDesktop(desk));
        job=CreateJobObject(IntPtr.Zero,null);
        Require(job!=IntPtr.Zero);
        var limits=new byte[144]; // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        BitConverter.GetBytes(0x2000).CopyTo(limits,16); // kill on last handle close
        Require(SetInformationJobObject(job,9,limits,limits.Length));
        if(server) {
            string build=simulated?"simulated":"server";
            var worker=Start(Path.Combine(root,build,"QuietDesktop.exe"),true);
            Console.WriteLine(worker.pid);
            Require(WaitForSingleObject(worker.process,60000)==0);
            int code;
            Require(GetExitCodeProcess(worker.process,out code));
            return code;
        }
        string file=Path.Combine(root,"project","bin","Fixture"+run.ToString("N")+".exe");
        var first=Fixture(file);
        var second=Fixture(file);
        do {
            Require(Visible(first) && Visible(second));
            int pid;
            GetWindowThreadProcessId(GetForegroundWindow(),out pid);
            // Do not report unrelated PIDs or inspect any other window.
            Console.WriteLine("[{0},{1},{2}]",first.pid,second.pid,
                pid==first.pid?1:pid==second.pid?2:pid>0?3:0);
        } while(Console.ReadLine()=="check");
        CloseHandle(job);
        job=IntPtr.Zero;
        Require(WaitForSingleObject(first.process,3000)==0 && WaitForSingleObject(second.process,3000)==0);
        return 0;
    }
}
