using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// Reuse the production demo launcher. Only its isolated child can show the
// test window. No paths, permissions or extra MCP tools are exposed.
internal sealed class LiveSurface : Form {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    static int calls;
    // Only the instrumented test server redirects its PrintWindow import here.
    internal static bool RejectCapture() {
        System.Threading.Interlocked.Increment(ref calls);
        return false;
    }

    [STAThread] static int Main(string[] args) {
        Guid run;
        if(!Guid.TryParseExact(Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST"),"N",out run)
            || run==Guid.Empty) return 2;
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        if(args.Length==2 && args[0]=="--mcp-desktop" && args[1]=="--interactive") {
            int result=new Mcp().ServeDesktop("interactive");
            if(calls==0) return result;
            Console.Error.WriteLine("Unexpected PrintWindow calls: "+calls);
            return 3;
        }
        if(args.Length!=1 || args[0]!="--child-surface" || !LocalDesktop.OnTestDesktop()) return 2;
        Application.EnableVisualStyles();
        using(var form=new LiveSurface()) Application.Run(form);
        return 0;
    }

    readonly Timer clock=new Timer {Interval=80};
    readonly Label prints=new Label {Name="prints",Text="0",AutoSize=true,Left=12,Top=40};
    int tick,printMessages;

    LiveSurface() {
        Text="Live surface fixture";
        AutoScaleMode=AutoScaleMode.None;
        ClientSize=new Size(480,270);
        DoubleBuffered=true;
        var source=new Label {Name="source",AutoSize=true,Left=12,Top=12};
        Controls.AddRange(new Control[]{source,prints});
        clock.Tick+=(s,e)=>{
            tick=(tick+1)%16;
            ClientSize=new Size(480+4*tick,270);
        };
        HandleCreated+=(s,e)=>source.Text=Handle.ToInt64().ToString();
        Shown+=(s,e)=>clock.Start();
    }

    protected override void WndProc(ref Message m) {
        // WM_PRINT and WM_PRINTCLIENT are separate from normal repainting.
        if(m.Msg==0x0317 || m.Msg==0x0318) prints.Text=(++printMessages).ToString();
        base.WndProc(ref m);
    }

    protected override void Dispose(bool disposing) {
        if(disposing) clock.Dispose();
        base.Dispose(disposing);
    }
}
