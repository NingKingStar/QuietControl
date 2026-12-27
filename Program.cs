using System;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
internal static class Program {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [STAThread] static int Main(string[] args) {
        if(args.Length==1 && args[0]=="--viewer") {
            try {
                SetProcessDpiAwarenessContext(new IntPtr(-4));
                return DesktopViewer.Run();
            } catch(Exception e) { Console.Error.WriteLine(e.Message); return 3; }
        }
#if DESKTOP_SERVER
        if(args.Length>0 && (args[0]=="--allow-project" || args[0]=="--trust-folder" || args[0]=="--trust-local" || args[0]=="--revoke-trust"))
            return DesktopLaunchPolicy.Configure(args);
        // A client may supply only the executable. Never fall through to
        // the interactive UIA demo or open a different service on a typo.
        if(args.Length==0) args=new[]{"--mcp-desktop","--interactive"};
#endif
        if(args.Length>0 && args[0]=="--mcp-desktop") {
            if(args.Length!=1 && (args.Length!=2 || (args[1]!="--pick" && args[1]!="--charmap" && args[1]!="--interactive"))) return 2;
            try {
                SetProcessDpiAwarenessContext(new IntPtr(-4));
                return new Mcp().ServeDesktop(args.Length==1 ? "demo" : args[1].Substring(2));
            } catch(Exception e) {
                try { Console.Error.WriteLine(e.Message); } catch(System.IO.IOException) {}
                return 3;
            }
        }
#if DESKTOP_SERVER
        if(args.Length==1 && args[0]=="--child-surface" && LocalDesktop.OnTestDesktop()) {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
            return ChildSurface.Run();
        }
        Console.Error.WriteLine("QuietDesktop.exe --mcp-desktop --interactive");
        return 2;
#else
        if(args.Length>0 && (args[0].StartsWith("--child-") || args[0]=="--mcp-child")) {
            try {
                SetProcessDpiAwarenessContext(new IntPtr(-4));
                int host;
                if(args.Length==2 && args[0]=="--child-worker" && int.TryParse(args[1],out host))
                    return Task.Run(()=>ChildLink.Worker(host)).GetAwaiter().GetResult();
                if(args.Length==1 && args[0]=="--child-surface") return ChildSurface.Run();
                if(args.Length==1 && args[0]=="--child-probe") return ChildHost.Probe();
                if(args.Length==1 && args[0]=="--child-test") return ChildHost.ShowHost("QuietControl",true);
                if(args.Length==3 && args[0]=="--mcp-child" && args[1]=="--app" &&
                   !string.IsNullOrWhiteSpace(args[2]) && args[2].IndexOfAny(System.IO.Path.GetInvalidFileNameChars())<0)
                    return ChildHost.ShowHost(args[2],false);
                return 2;
            } catch(Exception e) { Console.Error.WriteLine(e.Message); return 3; }
        }
        if(args.Length==1 && args[0]=="--verify") return Task.Run(()=>Demo.Verify()).Result;
        if(args.Length>0 && args[0]=="--mcp") {
            if(args.Length!=1 && (args.Length!=3 || args[1]!="--app" || string.IsNullOrWhiteSpace(args[2]))) return 2;
            return Task.Run(()=>new Mcp().Serve(args.Length==3 ? args[2]:null)).Result;
        }
        bool popup=args.Length==1 && args[0]=="--fixture-popup";
        Demo.Show(popup || (args.Length>0 && args[0]=="--fixture"),popup);
        return 0;
#endif
    }
}
