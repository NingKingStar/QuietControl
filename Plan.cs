using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Mcp {
    const int MaxSteps=16;
    const int VerifyMs=1200;
    static object PlanTool() {
        var str=new {type="string"};
        var step=new {
            type="object",additionalProperties=false,required=new[]{"token","action"},
            properties=new {
                token=str,action=new {type="string",@enum=new[]{"点击","写入","切换","选中"}},
                text=str,expectName=str,expectState=new {type="string",@enum=new[]{"ToggleState_On","ToggleState_Off"}}
            }
        };
        return Tool("execute_plan","用最近同一页的 token 执行已获授权的后台步骤，可重复引用。写入需 text，切换需目标 expectState，点击需新出现的精确控件名 expectName，选中无需额外字段。遇冲突或未通过验证即停，已完成动作不回滚。检查 ok，重读窗口，勿重放。发送、删除、付款等须先获用户授权。",
            new {window=str,steps=new {type="array",minItems=1,maxItems=MaxSteps,items=step}},"window","steps");
    }

    sealed class Step {
        internal Item Control;
        internal string Expected;
    }

    List<Step> ParseSteps(Map args) {
        Target target;
        if(!windows.TryGetValue(Field(args,"window"),out target) || current!=target || !Allowed(target))
            throw new ArgumentException("计划与最近读取的窗口不匹配。");
        object raw;
        if(args.Count!=2 || !args.TryGetValue("steps",out raw) || !(raw is IList))
            throw new ArgumentException("需要 window 和 steps 数组。");
        var steps=(IList)raw;
        if(steps.Count<1 || steps.Count>MaxSteps) throw new ArgumentException("计划需包含 1 至 16 个步骤。");
        var plan=new List<Step>();
        foreach(var entry in steps) {
            var fields=entry as Map;
            Item item;
            if(fields==null || !controls.TryGetValue(Field(fields,"token"),out item) || Field(fields,"action")!=item.Action)
                throw new ArgumentException("步骤令牌已失效或动作不匹配。");
            if(existing!=null && item.Element.CurrentProcessId!=existing.Pid)
                throw new InvalidOperationException("控件不属于本次关联的进程。");
            string expected;
            switch(item.Action) {
                case "点击":
                    expected=Field(fields,"expectName");
                    if(string.IsNullOrWhiteSpace(expected)) throw new ArgumentException("点击需要可验证的新控件名。");
                    break;
                case "切换":
                    expected=Field(fields,"expectState");
                    if(expected!="ToggleState_On" && expected!="ToggleState_Off")
                        throw new ArgumentException("请输入目标复选状态。");
                    break;
                case "写入":
                    expected=Field(fields,"text");
                    if(existing!=null && (expected.Length>2048 || expected.Any(c=>Char.IsControl(c) && c!='\r' && c!='\n')))
                        throw new ArgumentException("写入内容过长或包含控制字符。");
                    break;
                case "选中": expected="selected"; break;
                default: throw new ArgumentException("不支持此操作。");
            }
            if(fields.Count!=(item.Action=="选中"?2:3))
                throw new ArgumentException("步骤含有多余参数。");
            plan.Add(new Step {Control=item,Expected=expected});
        }
        return plan;
    }

    // Conditions are read locally. A timeout never replays a click or a write.
    bool Satisfied(Step step) {
        var item=step.Control;
        return item.Action=="点击" ? Engine.HasLabel(current,item,step.Expected,existing!=null)
            : Engine.State(item.Element,item.Action)==step.Expected;
    }

    object ExecutePlan(Map args) {
        var plan=ParseSteps(args);
        controls.Clear();
        var summaries=new List<object>();
        var watch=Stopwatch.StartNew();
        var sinceDispatch=new Stopwatch();
        int completed=0,attempted=0;
        string reason=null;
        using(var guard=new InteractionGuard(current)) {
            try {
                guard.Check();
                // This client is shared only by the consumed page. Limit individual
                // UIA calls as well as our own verification retries.
                var client=plan[0].Control.Client;
                client.ConnectionTimeout=VerifyMs;
                client.TransactionTimeout=VerifyMs;
                // Reject stale controls across the whole page before any side effect.
                foreach(var item in plan.Select(s=>s.Control).Distinct()) {
                    Engine.Validate(current,item);
                    if(item.State!=Engine.State(item.Element,item.Action))
                        throw new InvalidOperationException("计划开始前控件状态已改变。");
                }
                foreach(var step in plan) {
                    guard.Check();
                    var item=step.Control;
                    if(!Allowed(current)) throw new InvalidOperationException("目标进程已变化。");
                    bool already=item.Action!="点击" && Satisfied(step);
                    if(already) {
                        Engine.Validate(current,item);
                    } else {
                        Engine.Run(current,item,item.Action=="写入"?step.Expected:null,()=>{
                            if(item.Action=="点击" && Satisfied(step))
                                throw new InvalidOperationException("expectation_already_present");
                            if(existing!=null) {
                                existing.Check();
                                if(item.Element.CurrentProcessId!=existing.Pid) throw new InvalidOperationException("目标进程已变化。");
                            }
                            guard.Check();
                            attempted++;
                        });
                        sinceDispatch.Restart();
                        int delay=15;
                        for(;;) {
                            guard.Check();
                            int remaining=VerifyMs-(int)sinceDispatch.ElapsedMilliseconds;
                            if(remaining<=0) { reason="unconfirmed"; break; }
                            if(Satisfied(step)) break;
                            remaining=VerifyMs-(int)sinceDispatch.ElapsedMilliseconds;
                            if(remaining>0) Thread.Sleep(Math.Min(delay,remaining));
                            delay=Math.Min(delay*2,120);
                        }
                        if(reason!=null) break;
                    }
                    guard.Check();
                    if(item.Action!="点击") item.State=step.Expected;
                    completed++;
                    summaries.Add(new {index=completed,verified=true,skipped=already});
                }
                // Catch late activation after the last action without a fixed delay per step.
                if(sinceDispatch.IsRunning && sinceDispatch.ElapsedMilliseconds<100)
                    Thread.Sleep(Math.Max(0,100-(int)sinceDispatch.ElapsedMilliseconds));
                guard.Check();
            } catch(Exception err) {
                reason=guard.Reason ?? err.Message;
                if(existing!=null && guard.Reason!=null) existing.Paused=guard.Reason;
            }
            return new {ok=reason==null,completed,attempted,steps=summaries,reason,
                conflict=guard.Reason!=null,foregroundChanged=guard.Changed,elapsedMs=watch.ElapsedMilliseconds};
        }
    }
}
