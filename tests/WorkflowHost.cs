using System;
using System.Drawing;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed partial class LocalDesktop {
    internal static bool OnTestDesktop() {
        var desk=GetThreadDesktop(GetCurrentThreadId());
        return Input(desk,false) && NameOf(desk).StartsWith("QuietControl-",StringComparison.Ordinal);
    }
}

// Test-only entry point. The production demo launcher starts this same image on
// its isolated desktop. No additional application paths or MCP tools are exposed.
internal static class WorkflowHost {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    [STAThread] static int Main(string[] args) {
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        if(args.Length!=1) return 2;
        if(args[0]=="--mcp-desktop") return new Mcp().ServeDesktop("demo");
        if(args[0]!="--child-surface" || !LocalDesktop.OnTestDesktop()) return 2;
        Application.EnableVisualStyles();
        string result="cancelled";
        switch(Environment.GetEnvironmentVariable("QUIET_TEST_CASE")) {
            case "order":
                Application.Run(new OrderForm());
                return 0;
            case "color":
                using(var dialog=new ColorDialog { FullOpen=true,Color=Color.FromArgb(11,22,33) }) {
                    if(dialog.ShowDialog()==DialogResult.OK)
                        result=String.Format("#{0:X2}{1:X2}{2:X2}",dialog.Color.R,dialog.Color.G,dialog.Color.B);
                }
                break;
            case "font":
                using(var dialog=new FontDialog { ShowEffects=false,ShowColor=false }) {
                    if(dialog.ShowDialog()==DialogResult.OK)
                        result=dialog.Font.SizeInPoints.ToString("0.##",CultureInfo.InvariantCulture)+" pt";
                }
                break;
            default: return 2;
        }
        var receipt=new Form {Text="Dialog result",ClientSize=new Size(260,88)};
        receipt.Controls.Add(new Label {Name="result",Text=result,AutoSize=true,Left=16,Top=16});
        using(var g=receipt.CreateGraphics())
            receipt.Controls.Add(new Label {Name="dpi",Text=g.DpiY.ToString(CultureInfo.InvariantCulture),
                AutoSize=true,Left=16,Top=48});
        Application.Run(receipt);
        return 0;
    }
}
