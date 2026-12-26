using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using NativeUIA;

internal sealed class Target {
    public IntPtr Handle;
    public int Pid;
    public string Title;
    public override string ToString() { return Title + "    ·    PID " + Pid; }
}

internal sealed class Item {
    public IUIAutomationElement Element;
    public IUIAutomation2 Client;
    public int Index;
    public string State;
    public string Name { get; set; }
    public string Kind { get; set; }
    public string Id { get; set; }
    public string Action { get; set; }
    public override string ToString() { return Name + " " + Kind + " " + Id + " " + Action; }
}

internal static class Engine {
    delegate bool WindowCallback(IntPtr h, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback cb, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder title, int size);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern bool GetCursorPos(out Point pos);
    [StructLayout(LayoutKind.Sequential)] internal struct Point { public int X,Y; }
    public static List<Target> Windows() {
        var list = new List<Target>();
        int self = Process.GetCurrentProcess().Id;
        EnumWindows(delegate(IntPtr h, IntPtr data) {
            int pid;
            GetWindowThreadProcessId(h, out pid);
            var s = new StringBuilder(512);
            if (pid != self && IsWindowVisible(h) && GetWindowText(h,s,s.Capacity)>0)
                list.Add(new Target { Handle=h, Pid=pid, Title=s.ToString() });
            return true;
        },IntPtr.Zero);
        return list;
    }

    static void Check(Target window) {
        int pid;
        GetWindowThreadProcessId(window.Handle,out pid);
        if (pid != window.Pid || !IsWindowVisible(window.Handle))
            throw new InvalidOperationException("窗口已关闭或变更，请刷新窗口列表。");
    }
    static string NonPasswordPattern(IUIAutomationElement e) {
        if(e.CurrentIsEnabled==0) return null;
        if (e.CurrentControlType==UIA_ControlTypeIds.UIA_EditControlTypeId) {
            var value=e.GetCurrentPattern(UIA_PatternIds.UIA_ValuePatternId) as IUIAutomationValuePattern;
            if(value!=null && value.CurrentIsReadOnly==0) return "写入";
        }
        if(e.GetCurrentPattern(UIA_PatternIds.UIA_TogglePatternId)!=null) return "切换";
        if(e.GetCurrentPattern(UIA_PatternIds.UIA_InvokePatternId)!=null) return "点击";
        if(e.GetCurrentPattern(UIA_PatternIds.UIA_SelectionItemPatternId)!=null) return "选中";
        return null;
    }

    public static List<Item> Scan(Target window, int offset=0) {
        Check(window);
        var client=(IUIAutomation2)new CUIAutomation8();
        client.AutoSetFocus=0;
        if(client.AutoSetFocus!=0) throw new InvalidOperationException("无法禁用自动聚焦。");
        var root=client.ElementFromHandle(window.Handle);
        var props=new[]{ UIA_PropertyIds.UIA_IsValuePatternAvailablePropertyId,
            UIA_PropertyIds.UIA_IsInvokePatternAvailablePropertyId, UIA_PropertyIds.UIA_IsTogglePatternAvailablePropertyId,
            UIA_PropertyIds.UIA_IsSelectionItemPatternAvailablePropertyId };
        var filter=client.CreateOrCondition(
            client.CreatePropertyCondition(UIA_PropertyIds.UIA_ControlTypePropertyId,UIA_ControlTypeIds.UIA_TextControlTypeId),
            client.CreateOrConditionFromArray(Array.ConvertAll(props,p=>client.CreatePropertyCondition(p,true))));
        var elements=root.FindAll(TreeScope.TreeScope_Descendants,filter);
        var list=new List<Item>();
        int count=elements.Length;
        for(int i=offset;i<count && list.Count<101;i++) {
            try {
                var e=elements.GetElement(i);
                if(e.CurrentIsPassword!=0) continue;
                string action=NonPasswordPattern(e);
                string state=null;
                if(action=="切换") state=((IUIAutomationTogglePattern)e.GetCurrentPattern(UIA_PatternIds.UIA_TogglePatternId)).CurrentToggleState.ToString();
                if(action=="选中") state=((IUIAutomationSelectionItemPattern)e.GetCurrentPattern(UIA_PatternIds.UIA_SelectionItemPatternId)).CurrentIsSelected!=0 ? "selected":"unselected";
                if(action=="写入") state=((IUIAutomationValuePattern)e.GetCurrentPattern(UIA_PatternIds.UIA_ValuePatternId)).CurrentValue;
                list.Add(new Item { Index=i, State=state, Element=e, Client=client, Name=e.CurrentName, Kind=e.CurrentLocalizedControlType,
                    Id=e.CurrentAutomationId, Action=action });
            } catch(COMException) {}
        }
        return list;
    }

    public static void Run(Target window, Item item, string text) {
        Check(window);
        var e=item.Element;
        var client=item.Client;
        var root=client.ElementFromHandle(window.Handle);
        var walker=client.RawViewWalker;
        var node=e;
        while(node!=null && client.CompareElements(node,root)==0) node=walker.GetParentElement(node);
        if(node==null || client.AutoSetFocus!=0 || e.CurrentIsPassword!=0 || NonPasswordPattern(e)!=item.Action || e.CurrentAutomationId!=item.Id || e.CurrentName!=item.Name)
            throw new InvalidOperationException("目标控件已变化，请重新扫描。");
        switch(item.Action) {
            case "点击": ((IUIAutomationInvokePattern)e.GetCurrentPattern(UIA_PatternIds.UIA_InvokePatternId)).Invoke(); break;
            case "切换": ((IUIAutomationTogglePattern)e.GetCurrentPattern(UIA_PatternIds.UIA_TogglePatternId)).Toggle(); break;
            case "选中": ((IUIAutomationSelectionItemPattern)e.GetCurrentPattern(UIA_PatternIds.UIA_SelectionItemPatternId)).Select(); break;
            case "写入": ((IUIAutomationValuePattern)e.GetCurrentPattern(UIA_PatternIds.UIA_ValuePatternId)).SetValue(text); break;
            default: throw new InvalidOperationException("不支持该操作。");
        }
    }
}
