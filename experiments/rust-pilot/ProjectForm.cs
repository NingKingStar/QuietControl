using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

// Default build is the standalone single-process project. The separate
// MULTI fixture exercises two authorized windows and an excluded test peer.
// The form refuses to appear on any input desktop, even if launched by hand.
internal static class ProjectForm {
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
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        Application.EnableVisualStyles();
        int pid=Process.GetCurrentProcess().Id;
        using(var form=new Form {Text="ProjectForm "+pid,AutoScaleMode=AutoScaleMode.None,
                ClientSize=new Size(600,240)}) {
            var image=new Label {Name="image",UseMnemonic=false,Text=Application.ExecutablePath,
                AccessibleName=Application.ExecutablePath,Bounds=new Rectangle(10,8,575,50)};
            var inputBox=new TextBox {Name="entry",Bounds=new Rectangle(10,64,560,23)};
            var toggle=new Button {Name="toggle",Text="Review",FlatStyle=FlatStyle.System,
                Bounds=new Rectangle(10,100,140,40)};
            var status=new Label {Name="status",Text="Draft",AutoSize=true,Left=10,Top=160};
            Button save=null;
            toggle.Click+=(s,e)=>{
                if(save!=null) {
                    form.Controls.Remove(save);
                    save.Dispose();
                    save=null;
                    status.Text="Draft";
                    return;
                }
                save=new Button {Name="save",Text="Save",FlatStyle=FlatStyle.System,
                    Bounds=new Rectangle(166,100,140,40)};
                save.Click+=(sender,ev)=>{
                    try {
                        var file=Path.Combine(Application.StartupPath,"confirmed-"+pid+".txt");
                        using(var f=new FileStream(file,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                        using(var writer=new StreamWriter(f,new UTF8Encoding(false))) writer.Write(inputBox.Text);
                        status.Text="Saved";
                    } catch(IOException) {status.Text="Write failed";}
                };
                form.Controls.Add(save);
                status.Text="Ready";
            };
            form.Controls.AddRange(new Control[]{image,inputBox,toggle,status});
#if DELAY_POPUP
            var trigger=new Timer {Interval=40};
            trigger.Tick+=(s,e)=>{
                if(!File.Exists("arm.signal")) return;
                trigger.Stop();
                var extra=new Form {Text="Extra "+pid,ClientSize=new Size(200,100)};
                extra.Shown+=(sender,ev)=>File.WriteAllText("shown.signal",pid.ToString());
                extra.Show(form);
            };
            trigger.Start();
#endif
#if MULTI || COMPANION
            form.StartPosition=FormStartPosition.Manual;
#if COMPANION
            form.Location=new Point(60,60);
            // A real but empty utility window must not erase the other DWM sources.
            var empty=new NativeWindow();
            form.Shown+=(s,e)=>{
                empty.CreateHandle(new CreateParams{ClassName="STATIC",Caption="QC Utility "+pid,
                    Style=unchecked((int)0x98000000),Width=0,Height=0});
                File.WriteAllText("own-desktop-"+pid+".txt",name.ToString(),new UTF8Encoding(false));
            };
            var closeSignal="close-"+pid+".signal";
            var exited=new Timer{Interval=120};
            exited.Tick+=(s,e)=>{if(File.Exists(closeSignal))form.Close();};
            exited.Start();
            form.FormClosed+=(s,e)=>{exited.Dispose();empty.DestroyHandle();};
#else
            string leaf=Path.GetFileName(Application.ExecutablePath);
            bool parent=leaf=="Board.exe";
            form.Location=parent?new Point(60,60):new Point(390,355);
            if(leaf=="Sheet.exe"){
                form.Shown+=(s,e)=>File.WriteAllText("sheet-desktop-"+pid+".txt",name.ToString(),new UTF8Encoding(false));
            }
#endif
            var pulse=new Timer {Interval=620};
            pulse.Tick+=(s,e)=>form.BackColor=form.BackColor==Color.LightBlue?Color.PeachPuff:Color.LightBlue;
            pulse.Start();
#if MULTI
            if(leaf=="Excluded.exe")
                form.Shown+=(s,e)=>File.WriteAllText("shown.txt",pid.ToString());
            if(parent) {
                form.Shown+=(s,e)=>{
                    foreach(var path in new[]{"Sheet.exe",Path.Combine("..","outside","Excluded.exe")}){
                        string exe=Path.GetFullPath(path);
                        using(var p=Process.Start(new ProcessStartInfo(exe){
                            WorkingDirectory=Path.GetDirectoryName(exe),UseShellExecute=false
                        })){
                            File.WriteAllText(Path.Combine(Application.StartupPath,Path.GetFileName(path)+".pid"),p.Id.ToString());
                        }
                    }
                };
            }
#endif
#endif
            Application.Run(form);
        }
        return 0;
    }
}
