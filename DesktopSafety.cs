using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

// These observations never open, hold, read or restore the user's clipboard.
// A changed version is evidence of a change, not proof of what changed it.
internal sealed class ClipboardWatch {
    uint sequence;
    internal bool Tripped { get; private set; }
    internal ClipboardWatch(uint initial) { sequence=initial; }
    internal void Observe(uint now,bool duringAction,bool ownerIsTarget) {
        if(sequence!=now && (duringAction || ownerIsTarget)) Tripped=true;
        sequence=now;
    }
    internal bool Same(uint now) { return sequence==now; }
}

internal sealed partial class LocalDesktop {
    [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
    readonly Func<bool> stopped;
    ClipboardWatch clipboard;
    int observedRevision;
    Target lastObserved;
    HashSet<IntPtr> siblings;
    internal int Revision { get { return panel==null?0:panel.PauseRevision; } }
    bool UserPaused { get { return panel!=null && panel.Paused; } }
    internal string PauseReason {
        get {
            if(clipboard!=null && clipboard.Tripped) return "剪贴板版本有变化，已停用本次输入。请核对结果。";
            if(UserPaused) return "本机用户已暂停输入。仍可读取界面。";
            if(Revision!=observedRevision) return "输入已恢复，请重新读取目标窗口。";
            return null;
        }
    }
    void StartObserving() {
        clipboard=new ClipboardWatch(GetClipboardSequenceNumber());
    }
    internal void ObserveClipboard() {
        if(clipboard==null) return;
        uint now=GetClipboardSequenceNumber();
        if(clipboard.Same(now)) return;
        int owner;
        bool ours=Engine.GetWindowThreadProcessId(GetClipboardOwner(),out owner)!=0 && owner>0 && owner==Pid;
        clipboard.Observe(now,siblings!=null,ours);
        if(clipboard.Tripped && panel!=null) panel.Status=PauseReason;
    }
    internal void Observed(Target t,int startRevision) {
        if(siblings!=null || UserPaused || Revision!=startRevision) return;
        observedRevision=startRevision;
        lastObserved=t;
        if(panel!=null && PauseReason==null) panel.Status="已重新读取窗口，允许输入。";
    }
    internal void BeginInput(Target target,HashSet<IntPtr> listed=null) {
        Check(target);
        ObserveClipboard();
        Require(PauseReason==null,PauseReason);
        Require(observedRevision==0 || target==lastObserved,"恢复后请重新读取此窗口。");
        // A screenshot of one document must never authorize input into a
        // different document, even if both share a title and client layout.
        // Listing windows again issues fresh Target objects, so old reads expire.
        Require(listed==null || listed.Count<=1 || target==lastObserved,
            "存在多个窗口，请先对目标窗口执行 inspect_window 或 desktop_screenshot，再操作。");
        // An ownerless popup can appear *between* requests. Do not silently
        // accept it into the baseline just because we are starting a new step.
        var known=listed??new HashSet<IntPtr>();
        Require(!Engine.HasNewWindow(target,known,listed==null,true) && Engine.IsWindowEnabled(target.Handle),
            "窗口已禁用或出现新窗口、对话框，请用 list_windows 重新列出窗口。");
        siblings=known;
    }
    internal void CheckInput(Target target) {
        Check(target);
        ObserveClipboard();
        Require(siblings!=null && !UserPaused && observedRevision==Revision && !clipboard.Tripped,
            PauseReason ?? "输入已失效，请重新读取窗口。");
        Require(Engine.IsWindowEnabled(target.Handle) && !Engine.HasNewWindow(target,siblings,false,true),
            "出现新窗口或对话框，请先检查。已发出的动作可能生效，勿重试。");
    }
    internal void EndInput() {
        try { ObserveClipboard(); }
        finally { siblings=null; }
    }
}
