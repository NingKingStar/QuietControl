using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;

// Real WPF controls share one window handle. Filtering leaves checked items
// selected even if they are currently hidden, as in a picking list.
internal static class WpfTask {
    static T Tag<T>(T control,string id) where T:FrameworkElement {
        AutomationProperties.SetAutomationId(control,id);
        return control;
    }

    internal static void Run() {
        var form=new Window { Title="仓储拣货单",Width=500,Height=480 };
        var panel=new DockPanel { Margin=new Thickness(15) };
        var filter=Tag(new TextBox {FontSize=16,Padding=new Thickness(4)},"filter");
        AutomationProperties.SetName(filter,"查找货架");
        var status=Tag(new TextBlock { Text="未选择",Margin=new Thickness(0,12,0,12) },"summary");
        var save=Tag(new Button { Content="保存拣货单",Height=36 },"save");
        DockPanel.SetDock(filter,Dock.Top);
        DockPanel.SetDock(status,Dock.Top);
        DockPanel.SetDock(save,Dock.Bottom);
        panel.Children.Add(filter);
        panel.Children.Add(status);
        panel.Children.Add(save);
        var list=new StackPanel();
        panel.Children.Add(new ScrollViewer { Content=list });
        var boxes=Enumerable.Range(1,125).Select(i=>Tag(new CheckBox {
            Content="货架 "+i.ToString("D3"),Height=30,FontSize=15,
            HorizontalAlignment=HorizontalAlignment.Left
        },"rack-"+i)).ToArray();
        Func<string[]> selection=()=>boxes.Where(b=>b.IsChecked==true)
            .Select(b=>(string)b.Content).ToArray();
        foreach(var box in boxes) {
            box.Checked+=(s,e)=>status.Text="已选 "+selection().Length;
            box.Unchecked+=(s,e)=>status.Text="已选 "+selection().Length;
            list.Children.Add(box);
        }
        filter.TextChanged+=(s,e)=>{
            foreach(var b in boxes) b.Visibility=((string)b.Content).Contains(filter.Text)
                ? Visibility.Visible : Visibility.Collapsed;
        };
        save.Click+=(s,e)=>{
            var values=selection();
            if(values.Length==0) return;
            var file=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,
                "picking-"+Process.GetCurrentProcess().Id+".txt");
            using(var output=new FileStream(file,FileMode.CreateNew,FileAccess.Write))
            using(var writer=new StreamWriter(output,new UTF8Encoding(false)))
                writer.Write(string.Join("\n",values));
            save.IsEnabled=false;
            status.Text="已保存 "+values.Length;
        };
        form.Content=panel;
        new Application().Run(form);
    }
}
