using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Windows.Forms;

// NativeMirror owns the DWM thumbnail. The form only lays out its destination
// and shows task status. There is no input path to the source window.
internal sealed class ViewerForm : Form {
    static readonly Color Ink=Color.FromArgb(25,43,68), Muted=Color.FromArgb(83,102,125),
        Blue=Color.FromArgb(30,99,204),
        Green=Color.FromArgb(5,119,83), Gray=Color.FromArgb(144,158,177);
    readonly Font regular=new Font("Microsoft YaHei UI",9.5f),
        bold=new Font("Microsoft YaHei UI",10,FontStyle.Bold),
        heading=new Font("Microsoft YaHei UI",14,FontStyle.Bold);
    readonly ComboBox tasks=new ComboBox { DropDownStyle=ComboBoxStyle.DropDownList };
    readonly Surface preview=new Surface();
    readonly Label title,status,action,pid,fps,readOnly;
    bool updating,live;
    float scale=1;
    string shownTask,actions;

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
        Text="QuietControl · 实时画面";
        AutoScaleDimensions=new SizeF(96,96);
        AutoScaleMode=AutoScaleMode.Dpi;
        StartPosition=FormStartPosition.CenterScreen;
        Font=regular;
        ForeColor=Ink;
        BackColor=Color.White;
        DoubleBuffered=true;
        ResizeRedraw=true;
        ClientSize=new Size(960,640);
        MinimumSize=new Size(530,340);
        title=Line("title","实时画面",heading,Ink);
        status=Line("status","直播状态",bold,Muted);
        readOnly=Line("readOnly","只读",bold,Blue);
        readOnly.TextAlign=ContentAlignment.MiddleCenter;
        readOnly.BackColor=Color.FromArgb(231,241,255);
        action=Line("action","最近操作",bold,Ink);
        pid=Line("pid","任务进程",regular,Muted);
        fps=Line("fps","直播方式",regular,Muted);
        fps.TextAlign=ContentAlignment.MiddleRight;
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
    Label Line(string name,string text,Font font,Color color) {
        var c=new Label { Name=name,AccessibleName=text,Text=text,Font=font,ForeColor=color,
            UseMnemonic=false,AutoEllipsis=true,TextAlign=ContentAlignment.MiddleLeft };
        Controls.Add(c);
        return c;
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
        int w=ClientSize.Width,h=ClientSize.Height,top=U(62),bottom=U(46),pad=U(18);
        if(w<=0 || h<=0) return;
        title.SetBounds(U(62),0,U(98),top);
        int listWidth=Math.Min(U(258),w*2/5);
        tasks.SetBounds(w-pad-listWidth,(top-tasks.PreferredHeight)/2,listWidth,tasks.PreferredHeight);
        status.SetBounds(U(181),0,Math.Max(1,tasks.Left-U(187)),top);
        preview.SetBounds(0,top,w,Math.Max(1,h-top-bottom));
        readOnly.SetBounds(pad,h-U(35),U(52),U(25));
        fps.SetBounds(w-pad-U(96),h-bottom,U(96),bottom);
        pid.SetBounds(fps.Left-U(186),h-bottom,U(180),bottom);
        action.SetBounds(U(82),h-bottom,Math.Max(1,pid.Left-U(95)),bottom);
        FitActions();
        Invalidate();
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        var g=e.Graphics;
        g.SmoothingMode=SmoothingMode.AntiAlias;
        g.ScaleTransform(scale,scale);
        using(var fill=new SolidBrush(Blue)) g.FillEllipse(fill,18,13,36,36);
        using(var pen=new Pen(Color.White,2.8f) { StartCap=LineCap.Round,EndCap=LineCap.Round }) {
            g.DrawLine(pen,29,28,29,34);
            g.DrawLine(pen,36,22,36,40);
            g.DrawLine(pen,43,25,43,37);
        }
        using(var fill=new SolidBrush(live?Color.FromArgb(9,168,112):Gray))
            g.FillEllipse(fill,166,26,10,10);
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
    static string ActionText(string kind) {
        switch(kind) {
            case "start": return "启动应用";
            case "window": return "查找窗口";
            case "inspect": return "读取控件";
            case "screenshot": return "截取窗口";
            case "type": return "输入文字";
            case "click": return "点击控件";
            case "drag": return "拖动";
            case "pause": return "暂停输入";
            case "resume": return "恢复输入";
            case "stop": return "任务结束";
            case "error": return "操作异常";
            default: return "后台操作";
        }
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
    }

    // DWM takes client coordinates in the destination top-level HWND.
    internal Rectangle VideoBounds(int w,int h) {
        if(w<=0 || h<=0 || WindowState==FormWindowState.Minimized) return Rectangle.Empty;
        var box=preview.Bounds;
        box.Inflate(-U(18),-U(18));
        if(box.Width<=0 || box.Height<=0) return Rectangle.Empty;
        double ratio=Math.Min((double)box.Width/w,(double)box.Height/h);
        int width=Math.Max(1,(int)Math.Round(w*ratio)),height=Math.Max(1,(int)Math.Round(h*ratio));
        return new Rectangle(box.Left+(box.Width-width)/2,box.Top+(box.Height-height)/2,width,height);
    }
    void FitActions() {
        if(String.IsNullOrEmpty(actions)) return;
        int split=actions.LastIndexOf('→');
        action.Text=split>=0 && TextRenderer.MeasureText(actions,action.Font).Width>action.Width
            ?actions.Substring(split+1).Trim():actions;
    }
    void ClearFrame(string reason,WatchEntry entry=null) {
        string key=entry==null?null:entry.Task;
        if(!live && shownTask==key && status.Text==reason) return;
        live=false;
        shownTask=key;
        actions=null;
        status.ForeColor=Muted;
        status.Text=reason;
        action.Text=reason=="等待任务"?"暂无操作":reason=="已暂停"?"任务暂停":"等待画面";
        pid.Text=entry==null?"":Caption(entry);
        fps.Text="";
        Invalidate();
        preview.Invalidate();
    }
    internal void Present(WatchEntry entry) {
        if(entry==null) { ClearFrame("等待任务"); return; }
        if(SelectedTask!=null && SelectedTask!=entry.Task) return;
        if(entry.Outcome!="直播中" || entry.Window==IntPtr.Zero) {
            ClearFrame(entry.Outcome=="直播中" || String.IsNullOrEmpty(entry.Outcome)?"画面不可用":entry.Outcome,entry);
            return;
        }
        string summary=entry.Kind=="error" || String.IsNullOrWhiteSpace(entry.Actions)?ActionText(entry.Kind):entry.Actions;
        if(live && shownTask==entry.Task && actions==summary) return;
        if(!live) {
            live=true;
            status.ForeColor=Green;
            status.Text="直播中";
            fps.Text="系统直连";
            Invalidate();
            preview.Invalidate();
        }
        shownTask=entry.Task;
        actions=summary;
        FitActions();
        pid.Text=Caption(entry);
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
        bool idle=status.Text=="等待任务";
        TextRenderer.DrawText(g,idle?"等待后台任务":status.Text,bold,new Rectangle(0,h/2,w,u*2),Ink,align);
        TextRenderer.DrawText(g,idle?"任务启动后，这里会自动显示应用窗口。":"画面恢复后会自动显示。",regular,
            new Rectangle(0,h/2+u*2,w,u*2),Muted,align);
    }
    protected override void Dispose(bool disposing) {
        if(disposing) {
            regular.Dispose(); bold.Dispose(); heading.Dispose();
        }
        base.Dispose(disposing);
    }
}
