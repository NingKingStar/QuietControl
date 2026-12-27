using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

// A standalone GUI binary, including when testing a prebuilt portable server.
// Refuse to show anything unless the OS confirms the private, non-input desktop.
internal static class AutoSurface {
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int id);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(
        IntPtr desktop,int field,out int value,int bytes,out int needed);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(
        IntPtr desktop,int field,StringBuilder name,int bytes,out int needed);

    [STAThread] static int Main(string[] args) {
        Guid run;
        var desktop=GetThreadDesktop(GetCurrentThreadId());
        int input,needed;
        var name=new StringBuilder(128);
        // A real MCP client has no test environment. Require the actual
        // non-input desktop and the full private desktop name in both builds.
#if !LIVE_MCP_TEST
        if(!Guid.TryParseExact(Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST"),"N",out run) || run==Guid.Empty) return 2;
#endif
        if(args.Length!=0 || desktop==IntPtr.Zero ||
            !GetUserObjectInformationW(desktop,6,out input,4,out needed) || needed!=4 || input!=0 ||
            !GetUserObjectInformation(desktop,2,name,2*name.Capacity,out needed) ||
            !name.ToString().StartsWith("QuietControl-",StringComparison.Ordinal) ||
            !Guid.TryParseExact(name.ToString().Substring("QuietControl-".Length),"N",out run) || run==Guid.Empty) return 2;

        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        using(var form=new Form {Text="AutoSurface "+Process.GetCurrentProcess().Id,
            AutoScaleMode=AutoScaleMode.None,ClientSize=new Size(600,130)}) {
            var image=new Label {Name="image",UseMnemonic=false,Text=Application.ExecutablePath,
                AccessibleName=Application.ExecutablePath,Bounds=new Rectangle(12,8,576,50)};
            var button=new Button {Name="counter",Text="Count",FlatStyle=FlatStyle.System,
                Bounds=new Rectangle(12,68,150,40)};
            var result=new Label {Name="result",Text="0",AutoSize=true,Left=184,Top=78};
            int count=0;
            button.Click+=(s,e)=>result.Text=(++count).ToString();
            form.Controls.AddRange(new Control[]{image,button,result});
            Application.Run(form);
        }
        return 0;
    }
}
