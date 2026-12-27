using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using NativeUIA;
using UIA=System.Windows.Automation;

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
    const string LocalOnly="QuietControl.LocalAuthorization";
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool SetProp(IntPtr h,string key,IntPtr value);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetProp(IntPtr h,string key);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr RemoveProp(IntPtr h,string key);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,int kind);
    internal static void MarkLocal(IntPtr h,bool protect) {
        if(!protect) RemoveProp(h,LocalOnly);
        else if(!SetProp(h,LocalOnly,new IntPtr(1))) throw new InvalidOperationException("无法标记本地授权界面。");
    }
    static bool Protected(IntPtr h) {
        return GetProp(h,LocalOnly)!=IntPtr.Zero || GetProp(GetAncestor(h,3),LocalOnly)!=IntPtr.Zero;
    }
    delegate bool WindowCallback(IntPtr h, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback cb, IntPtr data);
    [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] internal static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint cmd);
    [DllImport("user32.dll")] internal static extern int GetWindowLong(IntPtr h,int index);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder title, int size);
    [DllImport("user32.dll")] internal static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern bool GetCursorPos(out Point pos);
    [StructLayout(LayoutKind.Sequential)] internal struct Point { public int X,Y; }
    internal static bool InputIndicator(IntPtr h) {
        // Windows may create these passive indicators after the first UIA
        // query. Keep all other popups, including nameless ones, in the guard.
        if((GetWindowLong(h,-20)&0x08000008)!=0x08000008 || GetWindow(h,4)!=IntPtr.Zero) return false;
        var cls=new StringBuilder(64);
        GetClassName(h,cls,cls.Capacity);
        string name=cls.ToString();
        return name=="UAC Input Indicator" || name=="UAC_InputIndicatorOverlayWnd" ||
            name=="Shell_InputSwitchTopLevelWindow";
    }
    public static List<Target> Windows(int isolatedPid=0,HashSet<IntPtr> listed=null) {
        var list = new List<Target>();
        int self;
        using(var process=Process.GetCurrentProcess()) self=process.Id;
        bool complete=EnumWindows(delegate(IntPtr h, IntPtr data) {
            int pid;
            if(GetWindowThreadProcessId(h, out pid)==0 || pid==self ||
                (isolatedPid!=0 && pid!=isolatedPid) || !IsWindowVisible(h) || Protected(h)) return true;
            var s = new StringBuilder(512);
            // Keep uncaptioned dialogs discoverable in the isolated instance.
            if(isolatedPid!=0 && InputIndicator(h)) return true;
            if (GetWindowText(h,s,s.Capacity)>0 || isolatedPid!=0) {
                if(listed!=null) listed.Add(h);
                list.Add(new Target { Handle=h, Pid=pid, Title=s.ToString() });
            }
            return true;
        },IntPtr.Zero);
        // A newly created desktop may still be empty. Do not issue any
        // tokens on an incomplete enumeration.
        if(isolatedPid!=0 && !complete) list.Clear();
        return list;
    }

    internal static bool OwnedBy(IntPtr window,IntPtr owner) { return GetWindow(window,4)==owner; }
    internal static bool HasModalChild(Target target) {
        if(IsWindowEnabled(target.Handle)) return false;
        bool found=false;
        EnumWindows(delegate(IntPtr h,IntPtr data) {
            int pid;
            if(IsWindowVisible(h) && IsWindowEnabled(h) && GetWindow(h,4)==target.Handle &&
               GetWindowThreadProcessId(h,out pid)!=0 && pid==target.Pid && !Protected(h)) found=true;
            return !found;
        },IntPtr.Zero);
        return found;
    }
    internal static bool HasNewWindow(Target target, HashSet<IntPtr> existing, bool baseline,bool isolated=false) {
        // Include dialogs without captions. Only the handles of sibling windows are retained.
        bool found=false;
        bool finished=EnumWindows(delegate(IntPtr h, IntPtr data) {
            if(h==target.Handle || !IsWindowVisible(h)) return true;
            int pid;
            GetWindowThreadProcessId(h,out pid);
            if(GetWindow(h,4)==target.Handle) found=true; // GW_OWNER
            else if(pid==target.Pid) {
                if(baseline) existing.Add(h);
                else if(!existing.Contains(h) && !(isolated && InputIndicator(h))) found=true;
            }
            return !found;
        },IntPtr.Zero);
        return found || !finished;
    }
    internal static void Check(Target window) {
        int pid;
        GetWindowThreadProcessId(window.Handle,out pid);
        if (pid != window.Pid || !IsWindowVisible(window.Handle) || Protected(window.Handle))
            throw new InvalidOperationException("窗口已关闭或变更，请刷新窗口列表。");
    }
    internal static bool HasLabel(Target target, Item item, string name,bool sameProcess=false) {
        Check(target);
        var client=item.Client;
        var match=client.CreateAndCondition(
            client.CreatePropertyCondition(UIA.AutomationElementIdentifiers.NameProperty.Id,name),
            client.CreatePropertyCondition(UIA.AutomationElementIdentifiers.IsPasswordProperty.Id,false));
        if(sameProcess) match=client.CreateAndCondition(match,
            client.CreatePropertyCondition(UIA.AutomationElementIdentifiers.ProcessIdProperty.Id,target.Pid));
        return client.ElementFromHandle(target.Handle).FindFirst(TreeScope.TreeScope_Descendants,match)!=null;
    }

    internal static string State(IUIAutomationElement e, string action) {
        if(action=="切换") return ((IUIAutomationTogglePattern)e.GetCurrentPattern(UIA.TogglePatternIdentifiers.Pattern.Id)).CurrentToggleState.ToString();
        if(action=="选中") return ((IUIAutomationSelectionItemPattern)e.GetCurrentPattern(UIA.SelectionItemPatternIdentifiers.Pattern.Id)).CurrentIsSelected!=0 ? "selected":"unselected";
        if(action=="写入") {
            if(e.CurrentIsPassword!=0) throw new InvalidOperationException("不能读取密码框。");
            return ((IUIAutomationValuePattern)e.GetCurrentPattern(UIA.ValuePatternIdentifiers.Pattern.Id)).CurrentValue;
        }
        return null;
    }
    static string NonPasswordPattern(IUIAutomationElement e) {
        if(e.CurrentIsEnabled==0) return null;
        if (e.CurrentControlType==UIA.ControlType.Edit.Id) {
            var value=e.GetCurrentPattern(UIA.ValuePatternIdentifiers.Pattern.Id) as IUIAutomationValuePattern;
            if(value!=null && value.CurrentIsReadOnly==0) return "写入";
        }
        if(e.GetCurrentPattern(UIA.TogglePatternIdentifiers.Pattern.Id)!=null) return "切换";
        if(e.GetCurrentPattern(UIA.InvokePatternIdentifiers.Pattern.Id)!=null) return "点击";
        if(e.GetCurrentPattern(UIA.SelectionItemPatternIdentifiers.Pattern.Id)!=null) return "选中";
        return null;
    }

    public static List<Item> Scan(Target window, int offset=0,bool desktop=false,string[] ids=null) {
        Check(window);
        var client=(IUIAutomation2)new CUIAutomation8();
        client.AutoSetFocus=0;
        if(client.AutoSetFocus!=0) throw new InvalidOperationException("无法禁用自动聚焦。");
        var root=client.ElementFromHandle(window.Handle);
        var props=new[]{ UIA.AutomationElementIdentifiers.IsValuePatternAvailableProperty.Id,
            UIA.AutomationElementIdentifiers.IsInvokePatternAvailableProperty.Id, UIA.AutomationElementIdentifiers.IsTogglePatternAvailableProperty.Id,
            UIA.AutomationElementIdentifiers.IsSelectionItemPatternAvailableProperty.Id };
        var filter=client.CreateOrCondition(
            client.CreatePropertyCondition(UIA.AutomationElementIdentifiers.ControlTypeProperty.Id,UIA.ControlType.Text.Id),
            client.CreateOrConditionFromArray(Array.ConvertAll(props,p=>client.CreatePropertyCondition(p,true))));
        if(ids!=null) {
            var wanted=Array.ConvertAll(ids,id=>client.CreatePropertyCondition(UIA.AutomationElementIdentifiers.AutomationIdProperty.Id,id));
            filter=client.CreateAndCondition(wanted.Length==1?wanted[0]:client.CreateOrConditionFromArray(wanted),filter);
        }
        var elements=root.FindAll(TreeScope.TreeScope_Descendants,filter);
        var list=new List<Item>();
        int count=elements.Length;
        for(int i=offset;i<count && list.Count<101;i++) {
            try {
                var e=elements.GetElement(i);
                if(e.CurrentIsPassword!=0 || (desktop && e.CurrentProcessId!=window.Pid)) continue;
                if(ids!=null && Array.IndexOf(ids,e.CurrentAutomationId)<0) continue;
                string action=NonPasswordPattern(e);
                string state=State(e,action);
                // A read-only DataGridView cell exposes its column as Name
                // and the actual cell contents through the Value pattern.
                if(desktop && e.CurrentControlType==UIA.ControlType.DataItem.Id &&
                   e.CurrentProcessId==window.Pid && e.CurrentIsPassword==0) {
                    var value=e.GetCurrentPattern(UIA.ValuePatternIdentifiers.Pattern.Id) as IUIAutomationValuePattern;
                    if(value!=null) state=value.CurrentValue;
                }
                list.Add(new Item { Index=i, State=state, Element=e, Client=client, Name=e.CurrentName, Kind=e.CurrentLocalizedControlType,
                    Id=e.CurrentAutomationId, Action=action });
            } catch(COMException) {}
        }
        return list;
    }

    public static void Validate(Target window, Item item) {
        Check(window);
        var e=item.Element;
        var client=item.Client;
        var root=client.ElementFromHandle(window.Handle);
        var walker=client.RawViewWalker;
        var node=e;
        while(node!=null && client.CompareElements(node,root)==0) node=walker.GetParentElement(node);
        if(node==null || client.AutoSetFocus!=0 || e.CurrentIsPassword!=0 || NonPasswordPattern(e)!=item.Action || e.CurrentAutomationId!=item.Id || e.CurrentName!=item.Name)
            throw new InvalidOperationException("目标控件已变化，请重新扫描。");
    }

    public static void Run(Target window, Item item, string text, Action beforeDispatch=null) {
        Validate(window,item);
        var e=item.Element;
        Action dispatch;
        switch(item.Action) {
            case "点击": dispatch=((IUIAutomationInvokePattern)e.GetCurrentPattern(UIA.InvokePatternIdentifiers.Pattern.Id)).Invoke; break;
            case "切换": dispatch=((IUIAutomationTogglePattern)e.GetCurrentPattern(UIA.TogglePatternIdentifiers.Pattern.Id)).Toggle; break;
            case "选中": dispatch=((IUIAutomationSelectionItemPattern)e.GetCurrentPattern(UIA.SelectionItemPatternIdentifiers.Pattern.Id)).Select; break;
            case "写入":
                var value=(IUIAutomationValuePattern)e.GetCurrentPattern(UIA.ValuePatternIdentifiers.Pattern.Id);
                dispatch=()=>value.SetValue(text);
                break;
            default: throw new InvalidOperationException("不支持该操作。");
        }
        if(item.State!=State(e,item.Action))
            throw new InvalidOperationException("控件内容已变化，请重新读取窗口。");
        if(beforeDispatch!=null) beforeDispatch();
        dispatch();
    }
}
