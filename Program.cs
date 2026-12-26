using System;
using System.Threading.Tasks;
internal static class Program {
    [STAThread] static int Main(string[] args) {
        if(args.Length==1 && args[0]=="--verify") return Task.Run(()=>Demo.Verify()).Result;
        if(args.Length>0 && args[0]=="--mcp") {
            if(args.Length!=1 && (args.Length!=3 || args[1]!="--app" || string.IsNullOrWhiteSpace(args[2]))) return 2;
            return Task.Run(()=>new Mcp().Serve(args.Length==3 ? args[2]:null)).Result;
        }
        Demo.Show(args.Length>0 && args[0]=="--fixture");
        return 0;
    }
}
