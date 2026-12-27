using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Mcp {
    // There is no tool for writing a grant. A server-to-client form suspends
    // only the original start request. No desktop or process exists meanwhile.
    sealed class LaunchQuestion {
        internal string Id="qc-"+Guid.NewGuid().ToString("N");
        internal readonly Stopwatch Elapsed=Stopwatch.StartNew();
        internal object Call;
        internal string File,Project,Workspace;
        internal int Pid;
        internal long Birth;
        internal DesktopLaunchPolicy Prior;
        internal Mutex Prompt;
        internal bool ClaimPrompt() {
            // One live form per profile/project, including separate MCP processes.
            // No record on disk and no grant inferred from the mutex itself.
            var key=Environment.GetEnvironmentVariable("LOCALAPPDATA")+"\n"+Project;
            bool created;
            using(var hash=SHA256.Create()) {
                var id=BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(key.ToUpperInvariant())));
                Prompt=new Mutex(false,@"Local\QuietControl.Project."+id,out created);
            }
            if(!created) ReleasePrompt();
            return created;
        }
        internal void ReleasePrompt() {
            if(Prompt!=null) { Prompt.Dispose(); Prompt=null; }
        }
    }
    const int QuestionTimeoutMs=120000;
    bool hasForm,hasRoots,declined;
    LaunchQuestion question;
    static Map Submap(Map source,string key) {
        object value;
        return source!=null && source.TryGetValue(key,out value)?value as Map:null;
    }
    void DiscoverConsent(Map init) {
        var capabilities=Submap(Submap(init,"params"),"capabilities");
        var forms=Submap(capabilities,"elicitation");
        hasRoots=Submap(capabilities,"roots")!=null;
        // The original empty capability means form support. URL-only clients
        // must not receive a form request.
        hasForm=forms!=null && (forms.Count==0 || Submap(forms,"form")!=null);
    }
    string ConsentState(DesktopLaunchPolicy policy,bool newProject=false) {
        if(question!=null) return "pending";
        if(policy.Enabled && !newProject) return "granted";
        if(declined || (!policy.Enabled && !DesktopLaunchPolicy.CanOffer)) return "blocked";
        return hasForm?"form":"chat";
    }
    object AskBeforeLaunch(object call,Map args) {
        if(question!=null) throw new InvalidOperationException("正在等待对话授权，勿重复启动。");
        if(session!=null || existing!=null) return null;
        var mode=Field(args,"mode");
        if(mode!="existing" && (mode!="app" || args.Count!=2)) return null;
        int pid=mode=="existing"?ExistingPid(args):0;
        string file=DesktopLaunchPolicy.Candidate(Field(args,"path"));
        var policy=DesktopLaunchPolicy.Read();
        if(pid==0 ? policy.Allows(file) : policy.AllowsExisting(file)) return null;
        string consent=ConsentState(policy,true);
        if(consent=="blocked") throw new InvalidOperationException("未授权，未启动。不要再次询问或改用选择面板。");
        foreach(char c in file) {
            var category=Char.GetUnicodeCategory(c);
            if(category==UnicodeCategory.Format || category==UnicodeCategory.LineSeparator ||
               category==UnicodeCategory.ParagraphSeparator || Char.IsControl(c))
                throw new ArgumentException("程序路径包含无法明确显示的字符。");
        }
        var ask=new LaunchQuestion {Call=call,File=file,Prior=policy,Pid=pid};
        using(DesktopLaunchPolicy.CheckCandidate(file,pid==0)) {
            if(pid!=0) using(var probe=new ExistingTarget(file,pid)) ask.Birth=probe.Birth;
        }
        if(consent=="chat")
            throw new InvalidOperationException("尚未授权，未启动。在对话中显示已核实的项目根目录，只询问是否同意。不要让用户选择目录或打开选择面板。");
        if(hasRoots) {
            question=ask;
            return new {jsonrpc="2.0",id=ask.Id,method="roots/list"};
        }
        return AskProject(ask);
    }
    object AskProject(LaunchQuestion ask) {
        ask.Project=DesktopProject.Resolve(ask.File,ask.Workspace);
        ask.Prior.CheckNewProject(ask.Project);
        if(!ask.ClaimPrompt())
            return FailedStart(ask,"另一个对话正在确认本项目。此次未执行，请勿重复询问。");
        // Another connection may have saved consent while roots/list was in flight.
        var current=DesktopLaunchPolicy.Read();
        if(ask.Pid==0 ? current.Allows(ask.File) : current.AllowsExisting(ask.File)) {
            try { return StartAfterConsent(ask); }
            finally { ask.ReleasePrompt(); }
        }
        ask.Id="qc-"+Guid.NewGuid().ToString("N");
        ask.Elapsed.Restart();
        question=ask;
        return new {jsonrpc="2.0",id=ask.Id,method="elicitation/create",@params=new {
            message="允许 QuietControl 今后在后台操作这个项目吗？\n项目目录："+ask.Project+
                (ask.Pid==0?"\n本次隔离启动：":"\n本次关联已有窗口（PID "+ask.Pid+"）：")+ask.File+
                "\n默认隔离启动，也可操作你明确指定的已有窗口控件。授权在当前 Windows 账户下共用，包含子目录和新构建。程序可读写真实文件和联网，可随时撤销。",
            requestedSchema=new {type="object",properties=new {}}
        }};
    }
    static object FailedStart(LaunchQuestion ask,string message) {
        return new {jsonrpc="2.0",id=ask.Call,result=Message(message,true)};
    }
    object StartAfterConsent(LaunchQuestion ask) {
        var args=new Map {{"mode",ask.Pid==0?"app":"existing"},{"path",ask.File}};
        if(ask.Pid!=0) args.Add("pid",ask.Pid);
        var launched=RouteDesktop("desktop_start",args,ask.Birth);
        return new {jsonrpc="2.0",id=ask.Call,result=launched};
    }
    object ResumeLaunch(Map response) {
        var ask=question;
        object id;
        if(ask==null || !response.TryGetValue("id",out id) || !ask.Id.Equals(id)) return null;
        question=null;
        var result=Submap(response,"result");
        var content=Submap(result,"content");
        object action,version;
        try {
            if(ask.Elapsed.ElapsedMilliseconds>=QuestionTimeoutMs ||
               !response.TryGetValue("jsonrpc",out version) || !"2.0".Equals(version) ||
               response.ContainsKey("error") || result==null)
                throw new InvalidOperationException("未能确认项目或授权，已停止。");
            if(ask.Project==null) {
                ask.Workspace=DesktopProject.Workspace(result,ask.File);
                return AskProject(ask);
            }
            // The only input is the client's accept/decline action. Never
            // consume an echoed path, scope, checkbox, or tool argument.
            if(!result.TryGetValue("action",out action) || !"accept".Equals(action) ||
               (result.ContainsKey("content") && (content==null || content.Count!=0)))
                throw new InvalidOperationException("没有保存授权或启动程序，请勿重复询问。");
            if(session!=null || existing!=null) return FailedStart(ask,"当前已有任务，未更改授权。");
            if(DesktopProject.Resolve(ask.File,ask.Workspace)!=ask.Project)
                throw new InvalidOperationException("项目位置已变化，未保存授权。");
            if(ask.Pid!=0) {
                using(var check=new ExistingTarget(ask.File,ask.Pid,ask.Birth)) { }
            }
            ask.Prior.AcceptProject(ask.File,ask.Project,ask.Pid!=0);
            declined=false;
            return StartAfterConsent(ask);
        } catch(Exception e) { declined=true; return FailedStart(ask,e.Message); }
        finally { if(question!=ask) ask.ReleasePrompt(); }
    }
    void CancelQuestion(StreamWriter writer,bool callerCancelled) {
        var ask=question;
        question=null;
        ask.ReleasePrompt();
        declined=true;
        writer.WriteLine(json.Serialize(new {jsonrpc="2.0",method="notifications/cancelled",@params=new {requestId=ask.Id}}));
        if(!callerCancelled) writer.WriteLine(json.Serialize(FailedStart(ask,"确认已停止或超时，没有授权或启动。")));
    }
    void CheckCancellation(Map request,string method,StreamWriter writer) {
        if(question==null) return;
        if(method=="notifications/roots/list_changed" && hasRoots) { CancelQuestion(writer,false); return; }
        var p=Submap(request,"params");
        object id;
        if(method=="notifications/cancelled" && !request.ContainsKey("id") && p!=null &&
           p.TryGetValue("requestId",out id) && Object.Equals(id,question.Call))
            CancelQuestion(writer,true);
        if(method=="tools/call" && request.ContainsKey("id") && p!=null &&
           p.TryGetValue("name",out id) && "desktop_stop".Equals(id)) CancelQuestion(writer,false);
    }
    string ReadRequest(StreamReader reader,StreamWriter writer) {
        if(question==null) return reader.ReadLine();
        // Keep accepting pings, status checks and cancellations. Use the
        // existing read even on timeout so there is only one stdio reader.
        var next=Task.Run(()=>reader.ReadLine());
        int left=QuestionTimeoutMs-(int)question.Elapsed.ElapsedMilliseconds;
        if(left<=0 || !next.Wait(left)) CancelQuestion(writer,false);
        return next.GetAwaiter().GetResult();
    }
}
