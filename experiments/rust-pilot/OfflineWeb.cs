using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// A fresh local-only application. It must be inside QuietControl's private
// desktop and job before it creates a window or a browser environment.
internal static class OfflineWeb {
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(
        IntPtr job, int info, out uint flags,int bytes,out int used);
    static void Log(string text) {
        File.AppendAllText("events.txt",text+"\n",new UTF8Encoding(false));
    }
    static readonly string html=@"<!doctype html>
<html lang='zh-CN'><head><meta charset='utf-8'>
<meta http-equiv='Content-Security-Policy' content=""default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"">
<style>
body{margin:0;padding:50px;font:18px 'Microsoft YaHei UI';color:#123640;background:#e6f1ee}
small{color:#176454;letter-spacing:.08em}h1{font-size:36px;font-weight:600;margin:12px 0 28px}
button{border:0;border-radius:8px;display:block;background:#006854;color:white;width:240px;height:64px;font:600 20px 'Microsoft YaHei UI'}
#result{margin-top:22px;color:#006854} .finished{background:#d1e2f8;color:#143961}
</style></head><body>
<small>QUIETCONTROL / 本地项目</small>
<h1>离线工作区</h1>
<button id='save'>确认任务</button>
<p id='result'>等待确认</p>
<script>
const post=m=>window.chrome.webview.postMessage(m);
document.getElementById('save').addEventListener('click',e=>{
 if(!e.isTrusted)return;
 document.getElementById('result').textContent='已完成 1 项';
 document.body.className='finished';
 post('saved');
});
window.addEventListener('load',()=>post('ready'));
</script></body></html>";
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int id);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(
        IntPtr desktop,int field,out int value,int bytes,out int needed);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(
        IntPtr desktop,int field,StringBuilder name,int bytes,out int needed);

    [STAThread] static int Main(string[] args) {
        var desktop=GetThreadDesktop(GetCurrentThreadId());
        int input,needed;
        Guid id;
        var name=new StringBuilder(128);
        if(args.Length!=0 || desktop==IntPtr.Zero ||
            !GetUserObjectInformationW(desktop,6,out input,4,out needed) || needed!=4 || input!=0 ||
            !GetUserObjectInformation(desktop,2,name,2*name.Capacity,out needed) ||
            !name.ToString().StartsWith("QuietControl-",StringComparison.Ordinal) ||
            !Guid.TryParseExact(name.ToString().Substring(13),"N",out id) || id==Guid.Empty ||
            !String.Equals(Environment.CurrentDirectory,Application.StartupPath,StringComparison.OrdinalIgnoreCase)) return 2;
        var principal=new System.Security.Principal.WindowsPrincipal(System.Security.Principal.WindowsIdentity.GetCurrent());
        if(principal.IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator))return 3;
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        uint flags;
        if(!QueryInformationJobObject(IntPtr.Zero,4,out flags,4,out needed) ||
           needed!=4 || flags!=223) return 3;
        int pid=Process.GetCurrentProcess().Id;
        Log("host "+pid+" limits "+flags);
        using(var form=new Form {Text="QC Offline "+pid,AutoScaleMode=AutoScaleMode.None,
                StartPosition=FormStartPosition.Manual,Location=new Point(80,65),
                ClientSize=new Size(820,536)}) {
            var image=new Label {Name="image",UseMnemonic=false,Text=Application.ExecutablePath,
                Left=10,Top=4,Width=800,Height=20};
            var state=new Label {Name="state",Left=10,Top=25,Width=780,Height=22,Text="Waiting"};
            form.Controls.AddRange(new Control[]{state,image});
            var timer=new Timer{Interval=90};
            timer.Tick+=async (sender,evt)=>{
                if(!File.Exists("start.signal"))return;
                timer.Stop();
                try {
                    var folder=Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"),"WebView");
                    if(Directory.Exists(folder))throw new IOException("A fresh profile is required");
                    var view=new WebView2{Left=0,Top=48,Width=820,Height=488};
                    form.Controls.Add(view);
                    string switches="--disable-background-networking --disable-sync --no-first-run";
#if DIAGNOSE
                    switches+=" --enable-logging --log-file=\""+Path.Combine(Application.StartupPath,"browser.log")+"\"";
#endif
#if DISABLE_GPU
                    switches+=" --disable-gpu";
#endif
                    var options=new CoreWebView2EnvironmentOptions(switches);
                    options.AllowSingleSignOnUsingOSPrimaryAccount=false;
                    options.ExclusiveUserDataFolderAccess=true;
                    var env=await CoreWebView2Environment.CreateAsync(null,folder,options);
                    Log("runtime "+env.BrowserVersionString);
                    Log("environment");
                    await view.EnsureCoreWebView2Async(env);
                    var core=view.CoreWebView2;
                    Log("browser "+core.BrowserProcessId);
                    core.Settings.AreDevToolsEnabled=false;
                    core.Settings.AreDefaultContextMenusEnabled=false;
                    core.Settings.AreHostObjectsAllowed=false;
                    core.Settings.IsPasswordAutosaveEnabled=false;
                    core.Settings.IsGeneralAutofillEnabled=false;
                    core.NewWindowRequested+=(o,a)=>a.Handled=true;
                    core.PermissionRequested+=(o,a)=>a.State=CoreWebView2PermissionState.Deny;
                    core.DownloadStarting+=(o,a)=>a.Cancel=true;
                    // NavigateToString may surface a data URL instead of about:blank.
                    // Use one exact, freshly written offline file for both checks.
                    var page=Path.Combine(Application.StartupPath,"offline.html");
                    using(var writer=new StreamWriter(new FileStream(page,FileMode.CreateNew,FileAccess.Write,FileShare.None),
                            new UTF8Encoding(false))) writer.Write(html);
                    var uri=new Uri(page).AbsoluteUri;
                    core.NavigationStarting+=(o,a)=>{
                        a.Cancel=a.Uri!=uri && a.Uri!="about:blank";
                        Log("starting "+(a.Cancel?"blocked":a.Uri==uri?"file":"blank"));
                    };
                    core.ProcessFailed+=(o,a)=>{
                        Log("failure "+a.ProcessFailedKind+" "+a.Reason+" "+a.ExitCode);
                        state.Text="Failed";
                        form.BeginInvoke((Action)(()=>view.Dispose()));
                    };
                    core.NavigationCompleted+=(o,a)=>Log("navigation "+a.IsSuccess+" "+a.WebErrorStatus);
                    core.WebMessageReceived+=(o,a)=>{
                        string data=a.TryGetWebMessageAsString();
                        if(a.Source!=uri || (data!="ready" && data!="saved"))return;
                        if(data=="ready"){
                            foreach(var p in env.GetProcessInfos())
                                Log("process "+p.Kind+" "+p.ProcessId);
                        } else {
                            File.AppendAllText("saved.txt","1\n",new UTF8Encoding(false));
                        }
                        state.Text=data;
                        Log(data);
                    };
#if DIAGNOSE
                    // Let failures of the initial blank document surface independently.
                    await System.Threading.Tasks.Task.Delay(1500);
                    if(view.IsDisposed || state.Text=="Failed")return;
#endif
                    Log("navigate file");
                    core.Navigate(uri);
                } catch(Exception e) {
                    state.Text="Failed";
                    Log("error "+e.GetType().Name+" "+e.HResult.ToString("X8"));
                }
            };
            form.Shown+=(s,e)=>timer.Start();
            Application.Run(form);
            timer.Dispose();
        }
        return 0;
    }
}
