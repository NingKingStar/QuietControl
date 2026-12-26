using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Threading;
using NativeUIA;
using UIA=System.Windows.Automation;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Mcp {
    sealed class DesktopView {
        internal string Id;
        internal Target Window;
        internal Size Size;
        internal int Revision;
        internal Item[] Items;
        internal Item[] Labels;
        internal readonly HashSet<IntPtr> Siblings=new HashSet<IntPtr>();
        internal bool Blocked;
        internal int[][] Positions;
        internal Item At(int x,int y) {
            for(int i=0;i<Positions.Length;i++)
                if(Positions[i]!=null && Positions[i][0]==x && Positions[i][1]==y) return Items[i];
            return null;
        }
        // Bind the assertion to the same text controls that the agent saw.
        // A label in a new dialog or another page cannot verify an action.
        internal Item FindLabel(string text) {
            if(Labels==null) Labels=Items.Where(i=>i.Action==null &&
                i.Element.CurrentControlType==UIA.ControlType.Text.Id).ToArray();
            RequireStep(Labels.Length!=0,"本页缺少可核实结果的文本控件。");
            foreach(var label in Labels) {
                var e=label.Element;
                if(e.CurrentIsPassword!=0 || e.CurrentProcessId!=Window.Pid)
                    throw new InvalidOperationException("结果控件身份已改变。");
                if(e.CurrentName==text) return label;
            }
            return null;
        }
    }
    sealed class DesktopStep {
        internal string Action,Text,Expect;
        internal int X,Y,EndX,EndY;
        internal DesktopControl.HitPoint Point;
        internal Item Element;
    }
    DesktopView lastDesktopPage;
    static object DesktopPlanTool() {
        var str=new {type="string"};
        var px=new {type="integer",minimum=0};
        var step=new {type="object",additionalProperties=false,required=new[]{"action","x","y"},
            properties=new {action=new {type="string",@enum=new[]{"type","click","drag"}},
                x=px,y=px,endX=px,endY=px,text=str,expectName=str}};
        return Tool("desktop_plan","用最近一次 inspect_window 或 page 的一次性 view 执行至多 8 步。type 用输入框 xy 和 text 替换全文，click 用原生按钮、WPF 按钮或 WPF 复选框 xy，drag 用自绘区域起止坐标。点击和拖动须给出本页已有文本控件将显示的完整新文字 expectName。每步验证，失败即停，勿重放。仅限已授权操作。readback=true 附带最新 page。",
            new {window=str,view=str,steps=new {type="array",minItems=1,maxItems=8,items=step},readback=new {type="boolean"},
                resultsOnly=new {type="boolean",description="配合 readback=true，只回读输入框及验证过的文本，适合布局不变的重复操作。"}},
            "window","view","steps");
    }

    static void RequireStep(bool ok,string reason) {
        if(!ok) throw new ArgumentException(reason);
    }
    List<DesktopStep> PrepareDesktopPlan(Target target,DesktopControl control,DesktopView view,Map args) {
        RequireStep(view!=null && target==view.Window && Field(args,"view")==view.Id &&
            view.Size==control.SizeNow && view.Revision==desktop.Revision && view.Items.Length>0,
            "计划需要相同窗口的最新非空控件页。");
        RequireStep(!view.Blocked && !Engine.HasNewWindow(target,view.Siblings,false,true),"读取后出现了新窗口，请重新检查。");
        object raw;
        if(!args.TryGetValue("steps",out raw) || !(raw is IList) ||
            args.Count!=3+(args.ContainsKey("readback")?1:0)+(args.ContainsKey("resultsOnly")?1:0))
                throw new ArgumentException("无效的计划参数。");
        var steps=(IList)raw;
        RequireStep(steps.Count>=1 && steps.Count<=8,"每次计划需包含 1 至 8 步。");
        var result=new List<DesktopStep>();
        var expectations=new HashSet<string>(StringComparer.Ordinal);
        foreach(var entry in steps) {
            desktop.CheckInput(target);
            var f=entry as Map;
            RequireStep(f!=null,"步骤必须是对象。");
            var s=new DesktopStep {Action=Field(f,"action"),X=Coord(f,"x"),Y=Coord(f,"y")};
            s.Element=view.At(s.X,s.Y);
            switch(s.Action) {
                case "type":
                    s.Text=Field(f,"text");
                    RequireStep(f.Count==4 && s.Element!=null && s.Element.Action=="写入","请使用最近读取的输入框 xy 和 text。");
                    s.Point=control.Locate(s.X,s.Y);
                    s.Text=control.ValidateText(s.Text,s.Point);
                    control.CheckEditor(s.Element,s.Point,s.X,s.Y);
                    Engine.Validate(target,s.Element);
                    RequireStep(s.Element.State==Engine.State(s.Element.Element,"写入"),"编辑框内容已经变化。");
                    break;
                case "click":
                case "drag":
                    bool drag=s.Action=="drag";
                    s.EndX=drag?Coord(f,"endX"):s.X;
                    s.EndY=drag?Coord(f,"endY"):s.Y;
                    s.Expect=Field(f,"expectName");
                    RequireStep(f.Count==(drag?6:4) && !String.IsNullOrWhiteSpace(s.Expect) && s.Expect.Length<=500 &&
                        expectations.Add(s.Expect),"每次点击和拖动需要独立的新控件名。");
                    s.Point=control.PreflightDrag(s.X,s.Y,s.EndX,s.EndY);
                    if(!drag) {
                        control.CheckPlanClick(s.Element,s.Point,s.X,s.Y);
                    } else {
                        RequireStep(s.X!=s.EndX || s.Y!=s.EndY,"拖动起点和终点必须不同。");
                        RequireStep(s.Point.Handle==target.Handle,"计划拖动仅限同一窗口自绘区域。");
                    }
                    RequireStep(view.FindLabel(s.Expect)==null,"预期标记已经存在，拒绝重复操作。");
                    break;
                default: throw new ArgumentException("只支持 type、click 和 drag。");
            }
            result.Add(s);
        }
        return result;
    }

    // Only the tracked fields are refreshed. Other controls stay bound to the
    // observed UIA objects and must pass all preflight checks on the next call.
    object ResultsPage(DesktopView view,DesktopControl control,List<Item> fields) {
        var rows=new List<object[]>();
        foreach(var field in fields.Distinct()) {
            var e=field.Element;
            RequireStep(e.CurrentIsPassword==0 && e.CurrentProcessId==view.Window.Pid &&
                e.CurrentAutomationId==field.Id,"结果控件已变化。");
            if(field.Action=="写入") {
                Engine.Validate(view.Window,field);
                field.State=Engine.State(e,field.Action);
            } else if(field.Action=="切换") {
                Engine.Validate(view.Window,field);
                RequireStep(field.State==Engine.State(e,field.Action),"已核实的复选框再次变化。");
            }
            rows.Add(new object[]{Limit(e.CurrentName),field.Kind,Limit(field.State),Limit(field.Id),control.Center(field)});
        }
        RequireStep(view.Size==control.SizeNow && view.Revision==desktop.Revision,"界面已变化，请重新读取。");
        view.Id=Token();
        lastDesktopPage=view;
        return new {view=view.Id,partial=true,columns=new[]{"name","kind","state","id","xy"},rows};
    }
    object DesktopPlan(Target target,DesktopControl control,DesktopView view,Map args,bool readback) {
        object partial;
        if(args.TryGetValue("resultsOnly",out partial) && (!(partial is bool) || !readback))
            throw new ArgumentException("resultsOnly 必须为布尔值并与 readback=true 一起使用。");
        var fields=new List<Item>();
        var steps=PrepareDesktopPlan(target,control,view,args);
        int completed=0,attempted=0;
        string reason=null;
        object page=null;
        try {
            foreach(var s in steps) {
                desktop.CheckInput(target);
                control.Recheck(s.Point,s.X,s.Y);
                if(s.Action=="type") {
                    attempted++;
                    control.Type(s.X,s.Y,s.Text,s.Point,s.Element);
                    fields.Add(s.Element);
                } else {
                    if(s.Action=="click") Engine.Validate(target,s.Element);
                    if(view.FindLabel(s.Expect)!=null)
                        throw new InvalidOperationException("预期结果已在执行此步前出现。");
                    attempted++;
                    control.Drag(s.X,s.Y,s.EndX,s.EndY,s.Point,s.Action=="click"?s.Element:null);
                    var clock=Stopwatch.StartNew();
                    while(true) {
                        desktop.CheckInput(target);
                        var match=view.FindLabel(s.Expect);
                        if(match!=null) {
                            if(s.Action=="click" && s.Element.Action=="切换") {
                                Engine.Validate(target,s.Element);
                                var state=Engine.State(s.Element.Element,s.Element.Action);
                                RequireStep(state!=s.Element.State,"目标复选框未切换。");
                                s.Element.State=state;
                                fields.Add(s.Element);
                            }
                            fields.Add(match);
                            break;
                        }
                        if(clock.ElapsedMilliseconds>=800) throw new InvalidOperationException("没有检测到预期的新控件名。");
                        Thread.Sleep(25);
                    }
                }
                desktop.CheckInput(target);
                completed++;
                session.Watch.Add(s.Action,"已核验",()=>desktop.Preview(target,control,listedWindows),
                    s.X,s.Y,s.Action=="drag"?s.EndX:-1,s.Action=="drag"?s.EndY:-1);
            }
            if(readback) {
                page=true.Equals(partial)?ResultsPage(view,control,fields):DesktopPage(target,control,0,true);
                desktop.CheckInput(target);
            }
        } catch(TimeoutException) { throw; }
        catch(Exception e) {
            session.Watch.Add("error",attempted>completed?"待核实":"未完成");
            lastDesktopPage=null;
            page=null;
            reason=e.Message+" 请重新检查窗口，勿重放已尝试的操作。";
        }
        if(reason==null && !readback)
            return Message(json.Serialize(new {ok=true,completed,attempted}),false);
        return Message(json.Serialize(new {ok=reason==null,completed,attempted,reason,page}),false);
    }
}
