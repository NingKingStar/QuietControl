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
        var scenario=Environment.GetEnvironmentVariable("QUIET_TEST_CASE");
        switch(scenario) {
            case "note":
            case "modal":
            case "files":
                Application.Run(new DocumentForm(scenario=="files"));
                return 0;
            case "wpf":
                WpfTask.Run();
                return 0;
            case "grid":
                Application.Run(new GridForm());
                return 0;
            case "guards":
                Application.Run(new GuardSurface());
                return 0;
            case "order":
                Application.Run(new OrderForm());
                return 0;
            case "twins":
                // Same executable, title, field IDs, size and position. Do not
                // use an owner, both drafts can be edited independently.
                using(var a=new OrderForm("A"))
                using(var b=new OrderForm("B")) {
                    a.Shown+=(s,e)=>b.Show();
                    Application.Run(a);
                }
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

    // Reproduce a blank client area and a delayed popup without a real profile.
    sealed class GuardSurface : Form {
        sealed class BlankButton : Button {
            protected override void OnPaint(PaintEventArgs e) { e.Graphics.Clear(Color.Black); }
        }
        readonly Timer later=new Timer {Interval=300};
        internal GuardSurface() {
            Text="Guard surface";
            BackColor=Color.Black;
            ClientSize=new Size(380,150);
            var arm=new BlankButton {Name="arm",Text="Schedule",Bounds=new Rectangle(20,35,150,40)};
            var count=new BlankButton {Name="count",Text="Untouched",Bounds=new Rectangle(190,35,150,40)};
            Controls.AddRange(new Control[]{arm,count});
            count.Click+=(s,e)=>count.Text="Changed";
            arm.Click+=(s,e)=>later.Start();
            later.Tick+=(s,e)=>{
                later.Stop();
                var popup=new Form {Text="",ClientSize=new Size(250,100)};
                popup.Controls.Add(new Label {Name="warning",Text="Unexpected",AutoSize=true});
                popup.Show(); // Deliberately no owner, no caption, still blocking stale tokens.
                arm.Text="Opened";
            };
        }
        protected override void OnPaint(PaintEventArgs e) {
            e.Graphics.FillRectangle(Brushes.White,0,0,ClientSize.Width,3);
        }
        protected override void Dispose(bool disposing) {
            if(disposing) later.Dispose();
            base.Dispose(disposing);
        }
    }
}
