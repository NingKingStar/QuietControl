// Standalone experiment. Only the pinned, private ChildSurface is addressable.
// No attach, app picker, external window handle, free-form text or global input.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class CsCore {
    const string User="user32.dll",Kernel="kernel32.dll";
    static readonly IntPtr Zero=IntPtr.Zero;

    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Startup {
        internal int size;
        internal string reserved,desktop,title;
        internal int x,y,w,h,cols,rows,fill,flags;
        internal short show,length;
        internal IntPtr extra,stdin,stdout,stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Launch { internal IntPtr process,thread; internal int pid,tid; }
    delegate bool EnumProc(IntPtr h,IntPtr unused);
    [DllImport(Kernel)] static extern IntPtr GetStdHandle(int which);
    [DllImport(Kernel)] static extern int GetFileType(IntPtr h);
    [DllImport(Kernel)] static extern int GetCurrentThreadId();
    [DllImport(Kernel)] static extern uint SetErrorMode(uint mode);
    [DllImport(Kernel,CharSet=CharSet.Unicode)] static extern bool CreateProcess(
        string file,StringBuilder args,IntPtr p,IntPtr t,bool inherit,int flags,
        IntPtr env,string cwd,ref Startup startup,out Launch result);
    [DllImport(Kernel)] static extern IntPtr CreateJobObject(IntPtr security,string name);
    [DllImport(Kernel)] static extern bool SetInformationJobObject(IntPtr job,int type,byte[] bytes,int size);
    [DllImport(Kernel)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport(Kernel)] static extern uint ResumeThread(IntPtr thread);
    [DllImport(Kernel)] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport(Kernel)] static extern int WaitForSingleObject(IntPtr h,int ms);
    [DllImport(Kernel)] static extern bool CloseHandle(IntPtr h);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern IntPtr CreateDesktop(
        string name,IntPtr device,IntPtr mode,int flags,int access,IntPtr security);
    [DllImport(User)] static extern bool CloseDesktop(IntPtr d);
    [DllImport(User)] static extern bool SetThreadDesktop(IntPtr d);
    [DllImport(User)] static extern IntPtr GetThreadDesktop(int tid);
    [DllImport(User)] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport(User,EntryPoint="GetUserObjectInformationW",ExactSpelling=true)]
    static extern bool GetInput(IntPtr d,int index,out int value,int size,out int used);
    [DllImport(User,CharSet=CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr d,int index,StringBuilder value,int size,out int used);
    [DllImport(User)] static extern uint GetClipboardSequenceNumber();
    [DllImport(User)] static extern bool EnumDesktopWindows(IntPtr d,EnumProc callback,IntPtr state);
    [DllImport(User)] static extern bool EnumChildWindows(IntPtr h,EnumProc callback,IntPtr state);
    [DllImport(User)] static extern int GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport(User)] static extern IntPtr GetAncestor(IntPtr h,int kind);
    [DllImport(User)] static extern IntPtr GetWindow(IntPtr h,int kind);
    [DllImport(User)] static extern bool IsWindowVisible(IntPtr h);
    [DllImport(User)] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport(User)] static extern bool IsIconic(IntPtr h);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern int GetWindowLong(IntPtr h,int index);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int size);
    [DllImport(User,CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(
        IntPtr h,int msg,IntPtr wp,IntPtr lp,int flags,int timeout,out IntPtr result);

    static IntPtr original,desk,job,process;
    static int pid,tid,count;
    static string desktopName;
    static uint clipboard;
    static readonly StringBuilder deskBuffer=new StringBuilder(96);
    static readonly IntPtr buffer=Marshal.AllocHGlobal(512);
    static StreamWriter output;

    static void Need(bool ok,string message) {
        if(!ok) throw new InvalidOperationException(message);
    }
    static bool Input(IntPtr d,bool expected) {
        int value,used;
        return d!=Zero && GetInput(d,6,out value,4,out used) && used==4 && (value!=0)==expected;
    }
    static void CheckDesk() {
        int used;
        deskBuffer.Length=0;
        Need(Input(original,true) && Input(desk,false) &&
             GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()),2,deskBuffer,192,out used) &&
             deskBuffer.ToString()==desktopName && GetClipboardSequenceNumber()==clipboard,"desktop");
    }
    static void CheckProcess() {
        CheckDesk();
        Need(process!=Zero && WaitForSingleObject(process,0)==258,"process");
    }
    static void Start() {
        string dir=AppDomain.CurrentDomain.BaseDirectory;
        string file=Path.Combine(dir,"QuietDesktop.exe");
        using(var stream=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read))
        using(var image=typeof(CsCore).Assembly.GetManifestResourceStream("demo")) {
            Need(image!=null && image.Length==stream.Length,"image size");
            using(var fileReader=new BinaryReader(stream,Encoding.UTF8,true))
            using(var imageReader=new BinaryReader(image,Encoding.UTF8,true)) {
                var data=fileReader.ReadBytes((int)image.Length);
                var originalBytes=imageReader.ReadBytes((int)image.Length);
                Need(data.Length==image.Length && originalBytes.Length==image.Length,"image read");
                for(int i=0;i<data.Length;i++) Need(data[i]==originalBytes[i],"image");
            }
            original=GetThreadDesktop(GetCurrentThreadId());
            Need(Input(original,true),"input-desktop");
            clipboard=GetClipboardSequenceNumber();
            desktopName="QuietControl-"+Guid.NewGuid().ToString("N");
            desk=CreateDesktop(desktopName,Zero,Zero,0,0xc7,Zero);
            Need(desk!=Zero && Input(desk,false) && SetThreadDesktop(desk),"bind");
            CheckDesk();
            job=CreateJobObject(Zero,null);
            var limits=new byte[144];
            BitConverter.GetBytes(0x2008).CopyTo(limits,16);
            BitConverter.GetBytes(1).CopyTo(limits,40);
            var ui=BitConverter.GetBytes(1|6|8|16|64|128);
            Need(job!=Zero && SetInformationJobObject(job,9,limits,limits.Length) &&
                 SetInformationJobObject(job,4,ui,ui.Length),"job");
            var startup=new Startup { size=Marshal.SizeOf(typeof(Startup)), desktop=@"WinSta0\"+desktopName };
            Launch info;
            Need(CreateProcess(file,new StringBuilder("\""+file+"\" --child-surface"),
                Zero,Zero,false,4,Zero,dir,ref startup,out info),"launch");
            bool assigned=false;
            try {
                process=info.process; pid=info.pid; tid=info.tid;
                assigned=AssignProcessToJobObject(job,process);
                Need(assigned,"assign");
                CheckProcess();
                Need(ResumeThread(info.thread)==1,"resume");
            } finally {
                if(!assigned) TerminateProcess(info.process,1);
                CloseHandle(info.thread);
            }
        }
    }
    static void Stop() {
        if(job!=Zero) {
            Need(CloseHandle(job),"close-job");
            job=Zero;
        }
        if(process!=Zero) {
            bool exited=WaitForSingleObject(process,2000)==0;
            CloseHandle(process);
            process=Zero;
            Need(exited,"release");
        }
        pid=tid=count=0;
    }
    static bool Owned(IntPtr h) {
        int owner;
        return h!=Zero && GetWindowThreadProcessId(h,out owner)==tid && owner==pid &&
               IsWindowVisible(h) && IsWindowEnabled(h);
    }
    static void Check(IntPtr root,IntPtr h) {
        CheckProcess();
        Need(Owned(root) && !IsIconic(root) && Owned(h) && GetAncestor(h,2)==root,"window");
    }
    static IntPtr Send(IntPtr root,IntPtr h,int message,IntPtr w,IntPtr l) {
        Check(root,h);
        IntPtr result;
        Need(SendMessageTimeout(h,message,w,l,0x23,1200,out result)!=Zero,"send");
        return result;
    }
    static string Text(IntPtr root,IntPtr h) {
        long n=Send(root,h,0x0d,new IntPtr(256),buffer).ToInt64();
        Need(n>=0 && n<255,"read");
        return Marshal.PtrToStringUni(buffer,(int)n);
    }
    static string ClassName(IntPtr h) {
        var cls=new StringBuilder(128);
        Need(GetClassName(h,cls,cls.Capacity)>0,"class");
        return cls.ToString();
    }
    // Same narrow exception as Engine.InputIndicator. A dialog always blocks.
    static bool IsIndicator(IntPtr h) {
        if((GetWindowLong(h,-20)&0x08000008)!=0x08000008 || GetWindow(h,4)!=Zero) return false;
        string cls=ClassName(h);
        return cls=="UAC Input Indicator" || cls=="UAC_InputIndicatorOverlayWnd" ||
               cls=="Shell_InputSwitchTopLevelWindow";
    }
    static IntPtr FindRoot(bool starting=false) {
        CheckProcess();
        var list=new List<IntPtr>();
        bool complete=EnumDesktopWindows(desk,delegate(IntPtr h,IntPtr unused) {
            int owner;
            if(GetWindowThreadProcessId(h,out owner)!=0 && owner==pid && IsWindowVisible(h)) list.Add(h);
            return true;
        },Zero);
        if(starting && list.Count==0) return Zero;
        Need(complete,"incomplete desktop enumeration");
        list.RemoveAll(IsIndicator);
        if(list.Count>1) throw new InvalidOperationException("extra test windows: "+
            string.Join(", ",list.ConvertAll(h=>ClassName(h)).ToArray()));
        return list.Count==0 ? Zero : list[0];
    }
    struct Page {
        internal IntPtr root,edit,button,label;
    }
    static Page Read(int expected) {
        var page=new Page { root=FindRoot() };
        Need(page.root!=Zero && Text(page.root,page.root)=="QuietControl · 子会话实测","title");
        var children=new List<IntPtr>();
        EnumChildWindows(page.root,delegate(IntPtr h,IntPtr unused){
            if(IsWindowVisible(h)) children.Add(h);
            return true;
        },Zero);
        foreach(IntPtr h in children) {
            Check(page.root,h);
            string cls=ClassName(h);
            if(cls.StartsWith("WindowsForms10.EDIT.",StringComparison.Ordinal)) {
                Need(page.edit==Zero && (GetWindowLong(h,-16)&0x20)==0,"edit");
                page.edit=h;
            } else if(cls.StartsWith("WindowsForms10.BUTTON.",StringComparison.Ordinal)) {
                Need(page.button==Zero && Text(page.root,h)=="计数加一","button");
                page.button=h;
            } else if(cls.StartsWith("WindowsForms10.STATIC.",StringComparison.Ordinal)) {
                string value=Text(page.root,h);
                if(value.StartsWith("已点击 ",StringComparison.Ordinal)) {
                    string label=expected==0 ? "已点击 0 次，请点击一次" : "已点击 "+expected+" 次";
                    Need(page.label==Zero && value==label,"counter");
                    page.label=h;
                }
            }
        }
        Need(page.edit!=Zero && page.button!=Zero && page.label!=Zero &&
             Text(page.root,page.edit)==Value(expected),"readback");
        return page;
    }
    static string Value(int n) { return n==0?"":"QC-"+n; }
    static void Step(Page previous) {
        var p=Read(count);
        Need(previous.root==p.root && previous.edit==p.edit && previous.button==p.button &&
             previous.label==p.label,"stale");
        Need(count<1000 && FindRoot()==p.root,"pre-write");
        int next=checked(count+1);
        string text=Value(next);
        IntPtr utf16=Marshal.StringToHGlobalUni(text);
        try {
            Need(Send(p.root,p.edit,0x0c,Zero,utf16)!=Zero,"write");
        } finally { Marshal.FreeHGlobal(utf16); }
        Need(Text(p.root,p.edit)==text && FindRoot()==p.root && Text(p.root,p.button)=="计数加一","pre-click");
        Send(p.root,p.button,0xf5,Zero,Zero);
        var after=Read(next);
        Need(after.root==p.root && after.edit==p.edit && after.button==p.button &&
             after.label==p.label,"readback identity");
        count=next;
    }
    static void Reply() {
        bool active=process!=Zero;
        if(active) CheckProcess();
        string ready=active?"true":"false";
        output.WriteLine("{\"ok\":true,\"mode\":\""+(active?"demo":"idle")+"\",\"pid\":"+pid+
            ",\"ready\":"+ready+",\"isolated\":"+ready+",\"paused\":false,\"count\":"+count+
            ",\"text\":\""+Value(count)+"\"}");
    }
    static void Run() {
        Reply();
        Page? previous=null;
        for(;;) {
            string cmd=Console.ReadLine();
            if(cmd==null) return;
            if(cmd=="start" && process==Zero) {
                Start();
                var timer=Stopwatch.StartNew();
                while(FindRoot(true)==Zero) {
                    Need(timer.ElapsedMilliseconds<5000,"startup-timeout");
                    Thread.Sleep(10);
                }
                Read(0);
            } else if(cmd=="inspect" && process!=Zero) {
                previous=Read(count);
            } else if(cmd=="step" && previous.HasValue) {
                Step(previous.Value);
                previous=null;
            } else if(cmd=="stop" && process!=Zero) {
                Stop();
                Reply();
                return;
            } else throw new InvalidOperationException("protocol");
            Reply();
        }
    }
    [MTAThread] static int Main(string[] args) {
        SetErrorMode(0x8003);
        Guid key;
        if(args.Length!=0 || IntPtr.Size!=8 ||
           !Guid.TryParseExact(Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST"),"N",out key) ||
           key==Guid.Empty || GetFileType(GetStdHandle(-10))!=3 || GetFileType(GetStdHandle(-11))!=3) return 2;
        Thread.CurrentThread.CurrentCulture=CultureInfo.InvariantCulture;
        try {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)) {AutoFlush=true};
            try { Run(); }
            finally { Stop(); }
            return 0;
        } catch(Exception ex) {
            Console.Error.WriteLine("CsCore failed: "+ex.Message);
            return 1;
        } finally {
            Marshal.FreeHGlobal(buffer);
            if(desk!=Zero) CloseDesktop(desk);
        }
    }
}
