using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;
using Map=System.Collections.Generic.Dictionary<string,object>;

// A single local controller and a single user-level worker. No TCP listener.
internal sealed class ChildLink : IDisposable {
    [DllImport("wtsapi32.dll",SetLastError=true)] static extern bool WTSGetChildSessionId(out uint child);
    [DllImport("wtsapi32.dll")] static extern bool WTSIsChildSessionsEnabled(out bool enabled);
    [DllImport("wtsapi32.dll")] static extern bool WTSQuerySessionInformationW(IntPtr server,int session,
        int info,out IntPtr buffer,out int size);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buffer);
    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint threadId);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(IntPtr obj,int index,out int result,int size,out int length);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out int pid);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeClientSessionId(SafePipeHandle pipe,out int session);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out int pid);
    [DllImport("kernel32.dll")] static extern bool GetNamedPipeServerSessionId(SafePipeHandle pipe,out int session);
    [DllImport("kernel32.dll")] static extern bool PeekNamedPipe(SafePipeHandle pipe,IntPtr buf,int size,
        IntPtr read,IntPtr total,IntPtr remaining);
    static readonly UTF8Encoding Utf8=new UTF8Encoding(false);
    internal static readonly int Self=Process.GetCurrentProcess().Id;
    internal static readonly int Session=Process.GetCurrentProcess().SessionId;
    static string PipeName(int pid) { return "QuietControl.child.v1."+pid; }
    internal static JavaScriptSerializer Serializer() { return new JavaScriptSerializer { MaxJsonLength=12*1024*1024 }; }
    static void Require(bool ok,string error) { if(!ok) throw new InvalidOperationException(error); }

    internal static int ChildId() {
        uint id;
        if(!WTSGetChildSessionId(out id)) {
            int reason=Marshal.GetLastWin32Error();
            if(reason==1168) return -1; // ERROR_NOT_FOUND is never an authorization to send input.
            throw new InvalidOperationException("无法确认子会话编号，错误 "+reason);
        }
        return unchecked((int)id);
    }
    internal static void Preflight() {
        bool enabled;
        Require(Session>0 && Environment.UserInteractive,"需要交互式用户桌面。");
        Require(WTSIsChildSessionsEnabled(out enabled) && enabled,"子会话未开启，请检查系统设置。");
        Require(ChildId()==-1,"已有子会话，不自动接管。请先在原子会话中保存工作并注销。");
    }
    static bool Active(int session) {
        IntPtr ptr;
        int size;
        if(!WTSQuerySessionInformationW(IntPtr.Zero,session,8,out ptr,out size)) return false;
        try { return size>=4 && Marshal.ReadInt32(ptr)==0; } // WTSActive
        finally { WTSFreeMemory(ptr); }
    }
    static bool InputDesktopActive() {
        int value,length;
        return GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()),6,out value,4,out length)
            && value!=0;
    }
    static void VerifyPeer(int pid,int session) {
        Require(pid>0 && session>0 && session!=Session,"进程不属于独立会话。");
        using(var p=Process.GetProcessById(pid))
            Require(p.SessionId==session && String.Equals(p.MainModule.FileName,Application.ExecutablePath,
                StringComparison.OrdinalIgnoreCase),"拒绝非本应用的连接。");
    }
    readonly NamedPipeServerStream pipe;
    readonly string application;
    StreamReader reader;
    StreamWriter writer;
    int child=-1;
    internal volatile bool Ready;
    internal volatile bool Connected;
    internal volatile string Error;
    int stopped;
    internal ChildLink(string app) {
        application=app;
        var security=new PipeSecurity();
        security.SetAccessRuleProtection(true,false);
        using(var identity=WindowsIdentity.GetCurrent())
            security.AddAccessRule(new PipeAccessRule(identity.User,PipeAccessRights.FullControl,AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),
            PipeAccessRights.FullControl,AccessControlType.Deny));
        pipe=new NamedPipeServerStream(PipeName(Self),PipeDirection.InOut,1,PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous,4096,4096,security);
    }
    internal void Listen() {
        Task.Run(()=> {
            try {
                pipe.WaitForConnection();
                int pid,session;
                Require(GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid),"无法核实工作进程。");
                Require(GetNamedPipeClientSessionId(pipe.SafePipeHandle,out session),"无法核实工作会话。");
                VerifyPeer(pid,session);
                child=session;
                for(int i=0;i<200 && !Connected && stopped==0;i++) Thread.Sleep(100);
                Check();
                writer=new StreamWriter(pipe,Utf8){AutoFlush=true};
                reader=new StreamReader(pipe,Utf8);
                writer.WriteLine(Serializer().Serialize(new {app=application,session=child}));
                Require(Read(10000)=="ready","工作端握手失败。");
                Check();
                Ready=true;
            } catch(Exception e) {
                if(stopped==0) Error=e.Message;
                Dispose();
            }
        });
    }
    void Check() {
        Require(stopped==0 && Connected && child>0 && child!=Session && ChildId()==child
            && child!=WTSGetActiveConsoleSessionId() && Active(child) && pipe.IsConnected,
            "子会话未连接或编号改变，已停止。");
        Require(Active(Session) && InputDesktopActive(),"主会话已锁定、断开或切换到安全桌面。");
    }
    string Read(int ms) {
        var read=reader.ReadLineAsync();
        if(!read.Wait(ms)) throw new TimeoutException("子会话响应超时，请核对已执行结果。");
        if(read.Result==null) throw new EndOfStreamException("工作端已关闭。");
        return read.Result;
    }
    internal Map Request(string name,Map args) {
        Require(Ready,"工作端尚未就绪。");
        try {
            Check();
            var js=Serializer();
            writer.WriteLine(js.Serialize(new {name,args}));
            var response=js.Deserialize<Map>(Read(10000));
            Check();
            return response;
        } catch(Exception ex) { Error=ex.Message; Dispose(); throw; }
    }
    public void Dispose() {
        if(Interlocked.Exchange(ref stopped,1)!=0) return;
        Ready=false;
        Connected=false;
        pipe.Dispose();
    }

    // The controller never forwards shell commands or chooses a worker executable.
    internal static int Worker(int host) {
        if(Session<=0 || Session==WTSGetActiveConsoleSessionId() || host<=0) return 3;
        using(var channel=new NamedPipeClientStream(".",PipeName(host),PipeDirection.InOut,
            PipeOptions.None,TokenImpersonationLevel.Identification)) {
            channel.Connect(10000);
            int actual,parent;
            Require(GetNamedPipeServerProcessId(channel.SafePipeHandle,out actual) && actual==host,"控制端身份不符。");
            Require(GetNamedPipeServerSessionId(channel.SafePipeHandle,out parent),"无法确认控制端会话。");
            VerifyPeer(host,parent);
            var reader=new StreamReader(channel,Utf8);
            var writer=new StreamWriter(channel,Utf8){AutoFlush=true};
            var js=Serializer();
            var hello=js.Deserialize<Map>(reader.ReadLine());
            Require((int)hello["session"]==Session,"控制端指定的子会话不匹配。");
            Action check=()=>{
                Require(Session!=WTSGetActiveConsoleSessionId() && Active(Session) && Active(parent) &&
                    PeekNamedPipe(channel.SafePipeHandle,IntPtr.Zero,0,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero),
                    "工作端已停止或已离开子会话。");
            };
            check();
            string app=(string)hello["app"];
            var service=new Mcp();
            using(var demo=String.Equals(app,"QuietControl",StringComparison.OrdinalIgnoreCase)
                ? Process.Start(Application.ExecutablePath,"--child-surface") : null) {
                try {
                    writer.WriteLine("ready");
                    string line;
                    while((line=reader.ReadLine())!=null) {
                        check();
                        var request=js.Deserialize<Map>(line);
                        object output;
                        try {
                            output=service.ChildCall(app,(string)request["name"],(Map)request["args"],check,
                                demo==null ? 0 : demo.Id);
                        } catch(Exception e) {output=Mcp.Message(e.Message,true);}
                        writer.WriteLine(js.Serialize(output));
                    }
                } finally {
                    if(demo!=null && !demo.HasExited) demo.CloseMainWindow();
                }
            }
            return 0;
        }
    }
}
