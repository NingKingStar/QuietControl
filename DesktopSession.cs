using System;
using System.Collections.Concurrent;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

// A fresh MTA for each isolated desktop; neither the stdio loop nor the
// human approval panel ever runs on it. No application starts at discovery.
internal sealed class DesktopSession : IDisposable {
    readonly BlockingCollection<Action> requests=new BlockingCollection<Action>();
    readonly Thread worker;
    DesktopPanel panel;
    internal readonly LocalDesktop Space;
    internal readonly DesktopWatch Watch;
    internal bool Stopped { get { return requests.IsAddingCompleted; } }

    internal DesktopSession(string mode) {
        Watch=new DesktopWatch(mode);
        if(mode=="pick") {
            var shown=new TaskCompletionSource<bool>();
            var ui=new Thread(()=>{
                try {
                    using(panel=new DesktopPanel()) {
                        panel.PauseChanged+=hold=>Watch.Add(hold ? "pause" : "resume",hold ? "已暂停" : "已恢复");
                        panel.Shown+=(s,e)=>shown.TrySetResult(true);
                        panel.FormClosed+=(s,e)=>requests.CompleteAdding();
                        Application.Run(panel);
                    }
                } catch(Exception e) { shown.TrySetException(e); }
                finally { shown.TrySetCanceled(); requests.CompleteAdding(); }
            }) { IsBackground=true };
            ui.SetApartmentState(ApartmentState.STA);
            ui.Start();
            shown.Task.GetAwaiter().GetResult();
        }
        Space=new LocalDesktop(mode,panel,()=>Stopped);
        worker=new Thread(()=>{
            try {
                foreach(var work in requests.GetConsumingEnumerable()) work();
            } finally {
                Space.StopProcess();
                Watch.Add("stop","已结束");
            }
        }) { IsBackground=true };
        worker.SetApartmentState(ApartmentState.MTA);
        worker.Start();
    }
    internal object Invoke(Func<object> action) {
        var response=new TaskCompletionSource<object>();
        if(Stopped) throw new InvalidOperationException("临时桌面已关闭。");
        requests.Add(()=>{
            try {
                if(Stopped) throw new InvalidOperationException("用户已停止测试。");
                object result=action();
                if(Stopped) throw new InvalidOperationException("操作已停止，结果不再有效。");
                response.SetResult(result);
            } catch(Exception e) { response.TrySetException(e); }
        });
        if(Task.WaitAny(new Task[]{response.Task},12000)<0) {
            requests.CompleteAdding();
            throw new TimeoutException("应用未响应，测试已停止。操作可能已生效，勿重试。");
        }
        return response.Task.GetAwaiter().GetResult();
    }
    public void Dispose() {
        requests.CompleteAdding();
        if(panel!=null && !panel.Stopped) {
            try { panel.BeginInvoke(new Action(panel.Close)); } catch(InvalidOperationException) {}
        }
        if(worker.Join(2200)) Space.ReleaseDesktop();
        else {
            // One server, one job. Release the job handle even when UIA is blocked.
            Environment.Exit(3);
        }
    }
}
