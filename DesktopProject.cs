using System;
using System.Collections;
using System.IO;
using System.Linq;
using Map=System.Collections.Generic.Dictionary<string,object>;

// Resolve the project from trusted client workspace roots and the ancestry
// of the checked image. No launch argument can request a larger trust scope.
internal static class DesktopProject {
    static readonly StringComparison IgnoreCase=StringComparison.OrdinalIgnoreCase;
    static bool Contains(string root,string file) {
        return !String.IsNullOrEmpty(root) && root.Length>3 && file.StartsWith(root+"\\",IgnoreCase);
    }
    internal static string Workspace(Map reply,string file) {
        object entries;
        if(reply==null || !reply.TryGetValue("roots",out entries) || !(entries is IList))
            throw new InvalidOperationException("无法核实客户端的项目目录。");
        string best=null;
        foreach(var entry in (IList)entries) {
            var item=entry as Map;
            object value;
            Uri uri;
            if(item==null || !item.TryGetValue("uri",out value) ||
               !Uri.TryCreate(value as string,UriKind.Absolute,out uri) ||
               !uri.IsFile || uri.IsUnc || uri.Host.Length!=0 || uri.Query.Length!=0 || uri.Fragment.Length!=0) continue;
            var root=uri.LocalPath.TrimEnd('\\');
            if(Contains(root,file) && (best==null || root.Length>best.Length))
                best=file.Substring(0,root.Length);
        }
        if(best==null) throw new InvalidOperationException("目标程序不在客户端提供的项目中，未申请授权。");
        return best;
    }
    static bool Marker(string dir,string name) {
        var marker=Path.Combine(dir,name);
        return File.Exists(marker) || Directory.Exists(marker);
    }
    static bool HasFile(string dir,string pattern) {
        return Directory.EnumerateFiles(dir,pattern,SearchOption.TopDirectoryOnly).Any();
    }
    internal static string Resolve(string file,string workspace) {
        string build=null;
        // Never derive a grant for the drive root or a whole user profile.
        var home=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        for(var dir=Path.GetDirectoryName(file); dir!=null && dir.Length>3; dir=Path.GetDirectoryName(dir)) {
            if(String.Equals(dir,home,IgnoreCase)) break;
            // A parent workspace or monorepo may contain unrelated projects.
            // Preserve the nearest project marker found under that boundary.
            if(String.Equals(dir,workspace,IgnoreCase) || Marker(dir,".git") || Marker(dir,".hg") ||
               HasFile(dir,"*.sln") || HasFile(dir,"*.slnx")) return build??dir;
            if(build==null && (HasFile(dir,"*.*proj") || Marker(dir,"CMakeLists.txt") ||
               Marker(dir,"Cargo.toml") || Marker(dir,"package.json") || Marker(dir,"go.mod") ||
               Marker(dir,"pyproject.toml") || Marker(dir,"pom.xml") || Marker(dir,"build.gradle")))
                build=dir;
        }
        if(build!=null) return build;
        throw new InvalidOperationException("无法确认项目根目录。请先核实当前项目，不会自动授权输出目录或上级目录。");
    }
}
