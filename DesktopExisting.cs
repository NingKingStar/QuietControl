using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Mcp {
    // Borrow a specific process. This branch never creates a desktop, owns
    // a job, captures pixels, sends coordinates or closes the application.
    sealed class ExistingTarget : IDisposable {
        [DllImport("advapi32.dll",SetLastError=true)]
        static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr value);
        readonly Process subject;
        internal readonly string File;
        internal readonly int Pid;
        internal readonly long Birth;
        internal string Paused,View;
        internal InteractionGuard Guard;
        internal ExistingTarget(string file,int pid,long expected=0) {
            File=file;
            Pid=pid;
            subject=Process.GetProcessById(pid);
            try {
                using(var self=Process.GetCurrentProcess()) {
                    if(pid==self.Id || subject.SessionId!=self.SessionId) throw new InvalidOperationException("目标进程不属于本次登录。");
                }
                // Keep the process handle alive across the entire attachment.
                DesktopLaunchPolicy.VerifyProcess(subject.Handle,file);
                Birth=subject.StartTime.ToUniversalTime().Ticks;
                if(expected!=0 && expected!=Birth) throw new InvalidOperationException("进程在确认期间已更换。");
                IntPtr token;
                if(!OpenProcessToken(subject.Handle,8,out token)) throw new InvalidOperationException("无法核实进程用户。");
                try {
                    using(var owner=new WindowsIdentity(token))
                    using(var user=WindowsIdentity.GetCurrent()) {
                        if(user.User==null || !user.User.Equals(owner.User)) throw new InvalidOperationException("进程用户不匹配。");
                    }
                } finally { CloseHandle(token); }
                CheckIdentity();
                if(Engine.Windows(pid).Count==0) throw new InvalidOperationException("当前桌面没有与该进程匹配的窗口。");
            } catch { subject.Dispose(); throw; }
        }
        void CheckIdentity() {
            if(subject.HasExited) throw new InvalidOperationException("目标进程已退出。");
            DesktopLaunchPolicy.VerifyProcess(subject.Handle,File);
            int foreground;
            Engine.GetWindowThreadProcessId(Engine.GetForegroundWindow(),out foreground);
            if(foreground<=0 || foreground==Pid) throw new InvalidOperationException("无法确认目标在后台。");
        }
        internal void Check() {
            if(Paused!=null) throw new InvalidOperationException(Paused);
            try {
                CheckIdentity();
                if(!DesktopLaunchPolicy.Read().AllowsExisting(File)) throw new InvalidOperationException("没有此项目的已有窗口权限。");
                if(Guard!=null) Guard.Check();
            } catch(Exception e) { Paused=e.Message; throw; }
        }
        internal void ClearPage() {
            View=null;
            if(Guard!=null) { Guard.Dispose(); Guard=null; }
        }
        public void Dispose() { ClearPage(); subject.Dispose(); }
    }
    ExistingTarget existing;

    static int ExistingPid(Map args) {
        object pid;
        if(args.Count!=3 || !args.TryGetValue("pid",out pid) || !(pid is int) || (int)pid<1)
            throw new ArgumentException("已有窗口仅接受 mode、path 和正整数 pid。");
        return (int)pid;
    }
    object AttachExisting(Map args,long expected) {
        string file=DesktopLaunchPolicy.Candidate(Field(args,"path"));
        int pid=ExistingPid(args);
        if(!DesktopLaunchPolicy.Read().AllowsExisting(file))
            throw new InvalidOperationException("该项目尚未授权操作已有窗口。");
        using(DesktopLaunchPolicy.CheckCandidate(file,false)) existing=new ExistingTarget(file,pid,expected);
        return ExistingStatus();
    }
    object ExistingStatus() {
        try { existing.Check(); } catch { /* Return the latched pause reason. */ }
        return Message(json.Serialize(new {mode="existing",isolated=false,ready=existing.Paused==null,
            pid=existing.Pid,path=existing.File,paused=existing.Paused!=null,
            status=existing.Paused??"已关联用户指定的后台窗口。仅限控件操作，停止时解除关联。"}),false);
    }
    static int InspectOffset(Map args,out string[] ids) {
        object offset,requested;
        if(!args.TryGetValue("offset",out offset)) offset=0;
        if(!(offset is int) || (int)offset<0) throw new ArgumentException("offset 必须为非负整数。");
        ids=null;
        if(args.TryGetValue("ids",out requested)) {
            var list=requested as IList;
            if(list==null || list.Count<1 || list.Count>16) throw new ArgumentException("ids 应为包含 1 至 16 项的数组。");
            ids=list.Cast<object>().Select(v=>v as string).ToArray();
            if(ids.Any(id=>String.IsNullOrWhiteSpace(id) || id.Length>256 || id.Any(char.IsControl)) ||
               ids.Distinct().Count()!=ids.Length) throw new ArgumentException("控件 id 无效或重复。");
        }
        return (int)offset;
    }
    object ExistingCall(string name,Map args) {
        if(name=="desktop_status") return ExistingStatus();
        existing.Check();
        if(name=="list_windows") {
            ForgetWindows();
            var found=Engine.Windows(existing.Pid);
            foreach(var w in found) windows.Add(Token(),w);
            existing.Check();
            return Message(json.Serialize(windows.Select(e=>new {window=e.Key,pid=e.Value.Pid,title=e.Value.Title,
                enabled=Engine.IsWindowEnabled(e.Value.Handle)}).ToArray()),false);
        }
        if(name!="inspect_window" && name!="desktop_plan")
            throw new InvalidOperationException("已有窗口只允许读取控件及按控件令牌操作，不支持截图或坐标输入。");
        Target target;
        if(!windows.TryGetValue(Field(args,"window"),out target) || target.Pid!=existing.Pid)
            throw new InvalidOperationException("窗口标识已失效。");
        if(name=="inspect_window") {
            existing.ClearPage();
            controls.Clear();
            current=null;
            string[] ids;
            int offset=InspectOffset(args,out ids);
            existing.Guard=new InteractionGuard(target);
            existing.Check();
            var items=Engine.Scan(target,offset,true,ids);
            var rows=new List<object>();
            foreach(var item in items.Take(100)) {
                string token=null;
                if(item.Action!=null) { token=Token(); controls.Add(token,item); }
                rows.Add(new {id=Limit(item.Id),name=Limit(item.Name),kind=item.Kind,state=Limit(item.State),action=item.Action,token});
            }
            existing.Check();
            current=target;
            existing.View=Token();
            return Message(json.Serialize(new {view=existing.View,items=rows,nextOffset=items.Count>100?(int?)items[100].Index:null}),false);
        }
        object steps;
        if(current!=target || existing.View==null || Field(args,"view")!=existing.View ||
           args.Count!=3 || !args.TryGetValue("steps",out steps) || !(steps is IList) || ((IList)steps).Count>8)
            throw new ArgumentException("已有窗口需要最近一次读取的 window、view 和 1 至 8 个控件步骤。");
        existing.View=null;
        try {
            var result=ExecutePlan(new Map {{"window",Field(args,"window")},{"steps",steps}});
            return Message(json.Serialize(result),false);
        } finally { controls.Clear(); }
    }
}
