using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

// Only an explicit local configuration or a matching reply to a client form
// may persist a choice. Tool arguments never convey consent.
internal sealed class DesktopLaunchPolicy {
    readonly string scope,folder;
    readonly string[] projects;
    internal readonly string[] ExistingProjects;
    const int MaxBytes=65536;
    DesktopLaunchPolicy(string scope,string folder=null,string[] projects=null,string[] existing=null) {
        this.scope=scope; this.folder=folder; this.projects=projects;
        ExistingProjects=existing??new string[0];
    }
    internal object Describe() {
        if(projects!=null) return new {enabled=true,scope,folder,projects};
        return new {enabled=Enabled,scope,folder};
    }
    string[] Folders { get { return projects ?? (folder==null?new string[0]:new[]{folder}); } }
    internal bool Allows(string file) {
        return scope=="local" || Folders.Any(root=>file.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase));
    }
    internal bool AllowsExisting(string file) {
        return ExistingProjects.Any(root=>file.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase));
    }
    internal void CheckNewProject(string root) {
        if(root.Length<=3 || String.Equals(root,Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),StringComparison.OrdinalIgnoreCase) ||
           Folders.Concat(ExistingProjects).Any(old=>old.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase)))
            throw new InvalidOperationException("不能自动授权磁盘根目录、用户主目录或扩大到已有项目的上级目录。");
    }
    internal bool Enabled { get { return scope!="none"; } }
    internal static bool CanOffer {
        get {
            try { return !File.Exists(SettingsFile()); }
            catch { return false; }
        }
    }
    static string SettingsFile() {
        string home=Environment.GetEnvironmentVariable("LOCALAPPDATA");
        return Path.Combine(Absolute(home),"QuietControl","auto-launch.txt");
    }
    static string Absolute(string raw) {
        if(String.IsNullOrWhiteSpace(raw) || raw.Length<3 || raw.Length>259 ||
           !((raw[0]>='A' && raw[0]<='Z') || (raw[0]>='a' && raw[0]<='z')) ||
           raw[1]!=':' || (raw[2]!='\\' && raw[2]!='/') || raw.IndexOf(':',2)>=0 ||
           raw.IndexOfAny(Path.GetInvalidPathChars())>=0 || raw.IndexOf('*')>=0 || raw.IndexOf('?')>=0)
            throw new ArgumentException("请提供本机固定磁盘的完整绝对路径。");
        var path=raw.Replace('/','\\');
        if(path.Length>3 && path.EndsWith("\\")) path=path.Substring(0,path.Length-1);
        if(path.Length>3)
            foreach(string part in path.Substring(3).Split('\\'))
                if(part.Length==0 || part.EndsWith(".") || part.EndsWith(" "))
                    throw new ArgumentException("路径包含空段、相对路径或无效结尾。");
        if(!String.Equals(path,Path.GetFullPath(path),StringComparison.OrdinalIgnoreCase) ||
           new DriveInfo(path.Substring(0,3)).DriveType!=DriveType.Fixed)
            throw new ArgumentException("仅接受本机固定磁盘上的标准路径。");
        return path;
    }
    static void CheckComponents(string path) {
        // Do not follow junctions, symbolic links or volume mounts to other locations.
        int end=2;
        do {
            end=path.IndexOf('\\',end+1);
            if((File.GetAttributes(end<0?path:path.Substring(0,end))&FileAttributes.ReparsePoint)!=0)
                throw new InvalidOperationException("自动启动不跟随重解析点，请使用实际位置。");
        } while(end>=0);
    }
    internal static DesktopLaunchPolicy Read() {
        try {
            var file=SettingsFile();
            if(File.Exists(file) && new FileInfo(file).Length<=MaxBytes) {
                CheckComponents(file);
                string setting=File.ReadAllText(file,Encoding.UTF8);
                if(setting=="v1:local") return new DesktopLaunchPolicy("local");
                // v1 and v2 granted launches only. A v3 record explicitly
                // distinguishes them from projects with both permissions.
                if(setting.StartsWith("v3:projects\n",StringComparison.Ordinal) || setting.StartsWith("v3:local\n",StringComparison.Ordinal)) {
                    var records=setting.Split('\n').Skip(1).ToArray();
                    if(records.Any(r=>!r.StartsWith("P:",StringComparison.Ordinal) && !r.StartsWith("L:",StringComparison.Ordinal)))
                        throw new FormatException();
                    var paths=records.Select(r=>Absolute(r.Substring(2))).ToArray();
                    var approved=paths.Where((path,index)=>records[index][0]=='P').ToArray();
                    if(approved.Length==0 || approved.Any(path=>path.Length<=3)) throw new FormatException();
                    if(setting.StartsWith("v3:local\n",StringComparison.Ordinal))
                        return new DesktopLaunchPolicy("local",null,null,approved);
                    return new DesktopLaunchPolicy("folder",paths[0],paths,approved);
                }
                if(setting.StartsWith("v2:projects\n",StringComparison.Ordinal)) {
                    var paths=setting.Split('\n').Skip(1).Select(Absolute).ToArray();
                    return new DesktopLaunchPolicy("folder",paths[0],paths);
                }
                if(setting.StartsWith("v1:folder:",StringComparison.Ordinal)) {
                    var root=Absolute(setting.Substring(10));
                    return new DesktopLaunchPolicy("folder",root);
                }
            }
        } catch(Exception) { /* Missing or invalid consent disables only automatic launches. */ }
        return new DesktopLaunchPolicy("none");
    }
    static FileStream LockSettings(string file) {
        var dir=Path.GetDirectoryName(file);
        Directory.CreateDirectory(dir);
        CheckComponents(dir);
        return new FileStream(file+".lock",FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None,1,FileOptions.DeleteOnClose);
    }
    static void Store(string root,bool addProject,DesktopLaunchPolicy expected=null) {
        string path=SettingsFile(),dir=Path.GetDirectoryName(path);
        if(root!=null) {
            root=Absolute(root);
            CheckComponents(root);
            if(!Directory.Exists(root)) throw new ArgumentException("授权目录不存在。");
        }
        using(LockSettings(path)) {
            string setting=root==null?"v1:local":"v1:folder:"+root;
            if(addProject) {
                var prior=Read();
                if((!prior.Enabled && File.Exists(path)) || (expected!=null &&
                   (prior.scope!=expected.scope || !prior.Folders.SequenceEqual(expected.Folders) ||
                    !prior.ExistingProjects.SequenceEqual(expected.ExistingProjects))))
                    throw new InvalidOperationException("等待确认期间授权已变化，请重新核实。");
                prior.CheckNewProject(root);
                if(prior.AllowsExisting(root+"\\")) return;
                var comparer=StringComparer.OrdinalIgnoreCase;
                var projects=prior.ExistingProjects.Concat(new[]{root}).ToArray();
                var folders=prior.Folders.Concat(projects).Distinct(comparer);
                setting=(prior.scope=="local"?"v3:local\n":"v3:projects\n")+
                    String.Join("\n",folders.Select(p=>(projects.Contains(p,comparer)?"P:":"L:")+p));
            }
            if(Encoding.UTF8.GetByteCount(setting)>MaxBytes) throw new IOException("授权列表过长，未更改。");
            string pending=Path.Combine(dir,Guid.NewGuid().ToString("N")+".tmp");
            try {
                File.WriteAllText(pending,setting,new UTF8Encoding(false));
                if(File.Exists(path)) { CheckComponents(path); File.Replace(pending,path,null); }
                else File.Move(pending,path);
            } finally { if(File.Exists(pending)) File.Delete(pending); }
            var current=Read();
            if(addProject ? !current.AllowsExisting(root+"\\") : root==null?current.scope!="local":!current.Folders.Contains(root))
                throw new IOException("授权范围已变化，请重新检查状态。");
        }
    }
    internal void AcceptProject(string file,string project,bool existing) {
        if(String.IsNullOrEmpty(project) || project.Length<=3 ||
           !file.StartsWith(project+"\\",StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("项目与程序路径不符。");
        using(var image=CheckCandidate(file,!existing)) Store(project,true,this);
    }
    internal static int Configure(string[] args) {
        try {
            if(args.Length==1 && args[0]=="--revoke-trust") {
                string path=SettingsFile();
                using(LockSettings(path)) if(File.Exists(path)) { CheckComponents(path); File.Delete(path); }
            } else if(args.Length==1 && args[0]=="--trust-local") Store(null,false);
            else if(args.Length==2 && args[0]=="--trust-folder") Store(args[1],false);
            else if(args.Length==2 && args[0]=="--allow-project") Store(args[1],true);
            else throw new ArgumentException("请指定一个已同意的项目目录，或使用 --revoke-trust。");
            var result=Read();
            if((result.scope=="none")!=(args[0]=="--revoke-trust"))
                throw new IOException("无法核实自动启动设置。");
            var bytes=Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(result.Describe())+"\n");
            using(var output=Console.OpenStandardOutput()) output.Write(bytes,0,bytes.Length);
            return 0;
        } catch(Exception e) {
            Console.Error.WriteLine(e.Message);
            return 2;
        }
    }

    // Keep the validated image open through creation of the suspended process.
    // Verify its final filesystem path as well as the caller's requested path.
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder path,uint capacity,uint flags);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool QueryFullProcessImageName(IntPtr process,uint flags,StringBuilder path,ref uint size);
    internal static string Candidate(string raw) {
        string file=Absolute(raw);
        if(raw.EndsWith("\\") || raw.EndsWith("/") ||
           !String.Equals(Path.GetExtension(file),".exe",StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("自动启动需要一个 .exe 文件的完整路径，不接受参数。");
        return file;
    }
    internal static string PathFor(string raw) {
        string file=Candidate(raw);
        var policy=Read();
        if(policy.scope=="none")
            throw new InvalidOperationException("尚未开启自动启动。可由用户一次授权工作目录，或选择单次授权。");
        if(!policy.Allows(file))
            throw new InvalidOperationException("程序不在已授权目录内。请核对构建产物，不会弹窗或扩大授权。");
        return file;
    }
    internal static FileStream OpenImage(string path) {
        return OpenChecked(PathFor(path));
    }
    internal static FileStream CheckCandidate(string path,bool requireNew=true) {
        var image=OpenChecked(Candidate(path));
        try { LocalDesktop.CheckFile(path,requireNew); return image; }
        catch { image.Dispose(); throw; }
    }
    static FileStream OpenChecked(string path) {
        CheckComponents(path);
        var image=File.Open(path,FileMode.Open,FileAccess.Read,FileShare.Read);
        try {
            var actual=new StringBuilder(512);
            uint n=GetFinalPathNameByHandle(image.SafeFileHandle,actual,(uint)actual.Capacity,0);
            if(n==0 || n>=actual.Capacity || !String.Equals(actual.ToString(),@"\\?\"+path,StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("无法确认程序的实际路径。");
            return image;
        } catch { image.Dispose(); throw; }
    }
    internal static void VerifyProcess(IntPtr process,string path) {
        var actual=new StringBuilder(512);
        uint n=(uint)actual.Capacity;
        if(!QueryFullProcessImageName(process,0,actual,ref n) ||
           !String.Equals(actual.ToString(),path,StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("启动的进程与授权路径不符，已取消。");
    }
}
