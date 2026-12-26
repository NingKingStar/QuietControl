using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;

internal static class Demo {
    public static Process Launch(bool test=false) {
        return Process.Start(Process.GetCurrentProcess().MainModule.FileName, test ? "--fixture" : "--demo");
    }
    public static void Show(bool test, bool popup=false) {
        var panel = new StackPanel { Margin=new Thickness(24) };
        var win = new Window { Title="QuietControl · 练习窗口", Width=370, Height=315,
            ShowActivated=false, ShowInTaskbar=!test, Content=panel, FontSize=16, FontFamily=new FontFamily("Microsoft YaHei UI") };
        if (test) { win.Opacity=0; win.IsHitTestVisible=false; win.Left=-10000; win.Top=-10000; }
        var label=new TextBlock { Text="已点击 0 次", FontSize=22, Margin=new Thickness(0,0,0,16) };
        var button=new Button { Content="计数加一", Height=42 };
        int count=0;
        button.Click+=(s,e)=>label.Text="已点击 "+(++count)+" 次";
        if(test && popup) button.Click+=(s,e)=>{
            new Window { Owner=win, Title="QuietControl · 测试提示", ShowActivated=false,
                ShowInTaskbar=false, Opacity=0, IsHitTestVisible=false, Left=-10000, Top=-10000,
                Width=180, Height=100 }.Show();
        };
        var input=new TextBox { Text="可以在后台替换这段文字", Padding=new Thickness(6), Margin=new Thickness(0,16,0,16) };
        var check=new CheckBox { Content="启用练习选项" };
        AutomationProperties.SetName(input,"练习文本");
        panel.Children.Add(label); panel.Children.Add(button); panel.Children.Add(input); panel.Children.Add(check);
        if(test) {
            panel.Children.Add(new PasswordBox { Password="test-only", Name="PrivateInput" });
            var listbox=new ListBox();
            listbox.Items.Add("练习列表项");
            panel.Children.Add(listbox);
        }
        new Application().Run(win);
    }

    public static int Verify() {
        using(var file=new StreamWriter("verify.log",false))
        using(var p=Launch(true)) {
            try {
                if(InteractionGuard.Classify(false,22,33,true)!=null ||
                    InteractionGuard.Classify(false,33,33,true)!="target_foreground" ||
                    InteractionGuard.Classify(true,22,33,true)!="target_foreground" ||
                    InteractionGuard.Classify(false,22,33,false)!="target_disabled" ||
                    InteractionGuard.Classify(false,0,33,true)!="foreground_unknown")
                    throw new Exception("guard decision mismatch");
                file.WriteLine("PASS focus rules (synthetic)");
                p.WaitForInputIdle(5000);
                Target w=null;
                for(int i=0;i<50 && w==null;i++) {
                    Thread.Sleep(100);
                    w=Engine.Windows().FirstOrDefault(x=>x.Pid==p.Id);
                }
                if(w==null) throw new Exception("missing fixture");
                var list=Engine.Scan(w);
                foreach(var item in list) file.WriteLine(item);
                var b=list.Single(x=>x.Action!=null && x.Name=="计数加一");
                var v=list.Single(x=>x.Action=="写入");
                var c=list.Single(x=>x.Action!=null && x.Name=="启用练习选项");
                var choice=list.Single(x=>x.Action=="选中");
                var root=AutomationElement.FromHandle(w.Handle);
                var fg=Engine.GetForegroundWindow();
                Engine.Point start,end;
                if(!Engine.GetCursorPos(out start) || fg==w.Handle) throw new Exception("invalid baseline");
                foreach(var item in new[]{v,c,b,choice}) {
                    using(var guard=new InteractionGuard(w)) {
                        guard.Check();
                        Engine.Run(w,item,"中文测试 123",guard.Check);
                        Thread.Sleep(150);
                        guard.Check();
                    }
                    if(!Engine.GetCursorPos(out end)) throw new Exception("cursor unavailable");
                    file.WriteLine("{0} cursorSame={1} foregroundSame={2}",item.Action,start.Equals(end),fg==Engine.GetForegroundWindow());
                    if(fg!=Engine.GetForegroundWindow() || !start.Equals(end)) throw new Exception("desktop changed during test");
                }
                if(((NativeUIA.IUIAutomationSelectionItemPattern)choice.Element.GetCurrentPattern(SelectionItemPattern.Pattern.Id)).CurrentIsSelected==0 ||
                   root.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.NameProperty,"已点击 1 次"))==null ||
                    ((NativeUIA.IUIAutomationValuePattern)v.Element.GetCurrentPattern(ValuePattern.Pattern.Id)).CurrentValue!="中文测试 123" ||
                    (int)((NativeUIA.IUIAutomationTogglePattern)c.Element.GetCurrentPattern(TogglePattern.Pattern.Id)).CurrentToggleState!=1)
                    throw new Exception("state mismatch");
                file.WriteLine("PASS");
                return 0;
            } catch(Exception err) { file.WriteLine(err); return 1; }
            finally { if(!p.HasExited) p.Kill(); }
        }
    }
}
