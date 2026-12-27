// A non-input desktop only. No mouse, keyboard or clipboard emulation.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Threading;

internal static class VirtualButtons {
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int thread);
    [DllImport("user32.dll")] static extern bool GetUserObjectInformationW(
        IntPtr desktop,int field,out int value,int bytes,out int needed);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(
        IntPtr desktop,int field,StringBuilder name,int bytes,out int needed);

    [STAThread] static int Main(string[] args){
        var desktop=GetThreadDesktop(GetCurrentThreadId());
        var name=new StringBuilder(128);
        int input,needed;
        Guid id;
        string exe=Process.GetCurrentProcess().MainModule.FileName;
        if(args.Length!=0 || desktop==IntPtr.Zero ||
            !GetUserObjectInformationW(desktop,6,out input,4,out needed) || input!=0 || needed!=4 ||
            !GetUserObjectInformation(desktop,2,name,2*name.Capacity,out needed) ||
            !name.ToString().StartsWith("QuietControl-",StringComparison.Ordinal) ||
            !Guid.TryParseExact(name.ToString().Substring(13),"N",out id) || id==Guid.Empty ||
            !String.Equals(Environment.CurrentDirectory,Path.GetDirectoryName(exe),StringComparison.OrdinalIgnoreCase)) return 2;
        var window=new Window {Width=540,Height=410,Title="Virtual controls "+Process.GetCurrentProcess().Id};
        var panel=new StackPanel {Margin=new Thickness(16)};
        var image=new TextBlock {Text=exe};
        var status=new TextBlock {Text="Ready"};
        AutomationProperties.SetAutomationId(image,"image");
        AutomationProperties.SetAutomationId(status,"status");
        panel.Children.Add(image);
        panel.Children.Add(status);
        Func<string,Button> button=label=>{
            var b=new Button {Content="Action",Height=50,Margin=new Thickness(4)};
            AutomationProperties.SetName(b,label);
            b.Click+=(s,e)=>{
                File.AppendAllText("actions.txt",label+Environment.NewLine);
                status.Text="Pressed "+label;
            };
            return b;
        };
        panel.Children.Add(button("Duplicate"));
        panel.Children.Add(button("Duplicate"));
        panel.Children.Add(button("Replaced"));
        panel.Children.Add(button("Unique"));
        var timer=new DispatcherTimer {Interval=TimeSpan.FromMilliseconds(40)};
        timer.Tick+=(s,e)=>{
            if(!File.Exists("replace.signal")) return;
            timer.Stop();
            panel.Children.RemoveAt(4);
            panel.Children.Insert(4,button("Replaced"));
            panel.UpdateLayout();
            File.WriteAllText("replaced.signal","ok");
        };
        timer.Start();
        window.Content=panel;
        return new Application().Run(window);
    }
}
