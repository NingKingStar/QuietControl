using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Windows.Forms;

// NativeMirror owns the DWM thumbnail. The form only lays out its destination
// and shows task status. There is no input path to the source window.
internal sealed class ViewerForm : Form {
    static readonly Color Ink=Color.FromArgb(25,43,68), Muted=Color.FromArgb(83,102,125),
        Blue=Color.FromArgb(30,99,204);
    readonly Font regular=new Font("Microsoft YaHei UI",9.5f),
        bold=new Font("Microsoft YaHei UI",10,FontStyle.Bold);
    readonly ComboBox tasks=new ComboBox { DropDownStyle=ComboBoxStyle.DropDownList };
    readonly Surface preview=new Surface();
    internal string DisplayState { get; private set; }
    internal int DisplayPid { get; private set; }
    internal bool SelectorVisible { get { return tasks.Items.Count>2; } }
    bool updating,live;
    float scale=1;
    string shownTask;

    sealed class Surface : Panel {
        internal Surface() { DoubleBuffered=true; ResizeRedraw=true; }
    }
    sealed class Choice {
        internal string Key, Caption;
        public override string ToString() { return Caption; }
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        Engine.MarkLocal(Handle,true);
    }
    protected override void OnHandleDestroyed(EventArgs e) {
        Engine.MarkLocal(Handle,false);
        base.OnHandleDestroyed(e);
    }

    internal ViewerForm() {
        SuspendLayout();
        Text="QuietControl · 实时画面（只读）";
        AutoScaleDimensions=new SizeF(96,96);
        AutoScaleMode=AutoScaleMode.Dpi;
        StartPosition=FormStartPosition.CenterScreen;
        Font=regular;
        ForeColor=Ink;
        BackColor=Color.White;
        DoubleBuffered=true;
        ResizeRedraw=true;
        ClientSize=new Size(960,540);
        MinimumSize=new Size(320,180);
        tasks.Visible=false;
        tasks.Name="taskFilter";
        tasks.AccessibleName="选择要查看的任务";
        tasks.Items.Add(new Choice { Caption="自动跟随" });
        tasks.SelectedIndex=0;
        tasks.SelectedIndexChanged+=(s,e)=>{
            if(!updating && SelectedTask!=null && SelectedTask!=shownTask)
                ClearFrame("等待新画面");
        };
        Controls.Add(tasks);
        preview.Name="preview";
        preview.AccessibleName="实时窗口画面，只读";
        preview.BackColor=Color.FromArgb(241,245,250);
        preview.Paint+=DrawPlaceholder;
        Controls.Add(preview);
        Present(null);
        ResumeLayout(false);
        Shown+=(s,e)=>Arrange();
        ClientSizeChanged+=(s,e)=>Arrange();
    }
    protected override void OnLoad(EventArgs e) {
        base.OnLoad(e);
        using(var g=CreateGraphics()) scale=g.DpiX/96f;
        Arrange();
    }
    protected override void OnDpiChanged(DpiChangedEventArgs e) {
        base.OnDpiChanged(e);
        scale=e.DeviceDpiNew/96f;
        Arrange();
    }
    int U(int pixels) { return (int)Math.Round(pixels*scale); }
    void Arrange() {
        int w=ClientSize.Width,h=ClientSize.Height;
        if(w<=0 || h<=0) return;
        // Hide all controls while following a single task. Keep the selector
        // outside the video surface when several tasks are available.
        int top=SelectorVisible?tasks.PreferredHeight+U(16):0;
        tasks.Visible=SelectorVisible;
        if(SelectorVisible) {
            int width=Math.Min(U(258),w-U(24));
            tasks.SetBounds(w-U(12)-width,U(8),width,tasks.PreferredHeight);
        }
        preview.SetBounds(0,top,w,Math.Max(1,h-top));
    }

    internal string SelectedTask {
        get {
            var choice=tasks.SelectedItem as Choice;
            return choice==null?null:choice.Key;
        }
    }
    static string Mode(WatchEntry r) {
        return r.Mode=="demo"?"内置练习":r.Mode=="charmap"?"字符映射表":"自选应用";
    }
    static string Caption(WatchEntry r) {
        return Mode(r)+(r.Pid>0?"   ·   PID "+r.Pid:"");
    }
    internal void UpdateTasks(WatchEntry[] entries) {
        string selected=SelectedTask;
        if(shownTask!=null && !entries.Any(r=>r.Task==shownTask))
            Present(null);
        // Do not reorder a list under the pointer as the active task changes.
        if(tasks.Items.Count==entries.Length+1 &&
            entries.All(r=>tasks.Items.Cast<Choice>().Any(c=>c.Key==r.Task && c.Caption==Caption(r)))) return;
        var choices=entries.Select(r=>new Choice { Key=r.Task,Caption=Caption(r) }).ToArray();
        updating=true;
        tasks.BeginUpdate();
        try {
            while(tasks.Items.Count>1) tasks.Items.RemoveAt(tasks.Items.Count-1);
            tasks.Items.AddRange(choices);
            tasks.SelectedIndex=1+Array.FindIndex(choices,c=>c.Key==selected);
        } finally { tasks.EndUpdate(); updating=false; }
        Arrange();
    }

    // DWM takes client coordinates in the destination top-level HWND.
    internal Rectangle VideoBounds(int w,int h) {
        if(w<=0 || h<=0 || WindowState==FormWindowState.Minimized) return Rectangle.Empty;
        var box=preview.Bounds;
        if(box.Width<=0 || box.Height<=0) return Rectangle.Empty;
        double ratio=Math.Min((double)box.Width/w,(double)box.Height/h);
        int width=Math.Max(1,(int)Math.Round(w*ratio)),height=Math.Max(1,(int)Math.Round(h*ratio));
        return new Rectangle(box.Left+(box.Width-width)/2,box.Top+(box.Height-height)/2,width,height);
    }
    void ClearFrame(string reason,WatchEntry entry=null) {
        string key=entry==null?null:entry.Task;
        if(!live && shownTask==key && DisplayState==reason) return;
        live=false;
        shownTask=key;
        DisplayState=reason;
        DisplayPid=entry==null?0:entry.Pid;
        preview.BackColor=Color.FromArgb(241,245,250);
        preview.Invalidate();
    }
    internal void Present(WatchEntry entry) {
        if(entry==null) { ClearFrame("等待任务"); return; }
        if(SelectedTask!=null && SelectedTask!=entry.Task) return;
        if(entry.Outcome!="直播中" || entry.Window==IntPtr.Zero) {
            ClearFrame(entry.Outcome=="直播中" || String.IsNullOrEmpty(entry.Outcome)?"画面不可用":entry.Outcome,entry);
            return;
        }
        if(live && shownTask==entry.Task && DisplayPid==entry.Pid) return;
        live=true;
        shownTask=entry.Task;
        DisplayState="直播中";
        DisplayPid=entry.Pid;
        preview.BackColor=Color.Black;
        preview.Invalidate();
    }
    void DrawPlaceholder(object sender,PaintEventArgs e) {
        if(live) return;
        var g=e.Graphics;
        g.SmoothingMode=SmoothingMode.AntiAlias;
        int w=preview.Width,h=preview.Height,u=U(18),center=h/2-u*2;
        using(var pen=new Pen(Blue,2*scale)) {
            g.DrawRectangle(pen,w/2-u,center-u*2/3,u*2,u*4/3);
            g.DrawLine(pen,w/2,center+u*2/3,w/2,center+u);
            g.DrawLine(pen,w/2-u/2,center+u,w/2+u/2,center+u);
        }
        const TextFormatFlags align=TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|
            TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine;
        bool idle=DisplayState=="等待任务";
        TextRenderer.DrawText(g,idle?"等待后台任务":DisplayState,bold,new Rectangle(0,h/2,w,u*2),Ink,align);
        TextRenderer.DrawText(g,idle?"任务启动后，这里会自动显示应用窗口。":"画面恢复后会自动显示。",regular,
            new Rectangle(0,h/2+u*2,w,u*2),Muted,align);
    }
    protected override void Dispose(bool disposing) {
        if(disposing) {
            regular.Dispose(); bold.Dispose();
        }
        base.Dispose(disposing);
    }
}
