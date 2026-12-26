using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Windows.Forms;

// The viewer owns its decoded frame. Playback only moves a selection in history.
internal sealed class ViewerForm : Form {
    internal event Action ClearRequested;
    static readonly Color Ink=Color.FromArgb(26,44,67), Muted=Color.FromArgb(81,101,124),
        Blue=Color.FromArgb(27,98,196), Tint=Color.FromArgb(231,241,255),
        Rule=Color.FromArgb(218,228,238), Green=Color.FromArgb(8,120,93);
    const AnchorStyles TL=AnchorStyles.Top|AnchorStyles.Left, TR=AnchorStyles.Top|AnchorStyles.Right,
        BL=AnchorStyles.Bottom|AnchorStyles.Left, BR=AnchorStyles.Bottom|AnchorStyles.Right;
    readonly Font regular=new Font("Microsoft YaHei UI",9.5f), small=new Font("Microsoft YaHei UI",9),
        bold=new Font("Microsoft YaHei UI",10,FontStyle.Bold), heading=new Font("Microsoft YaHei UI",15,FontStyle.Bold);
    readonly ComboBox tasks=new ComboBox { DropDownStyle=ComboBoxStyle.DropDownList };
    readonly ListBox timeline=new ListBox { BorderStyle=BorderStyle.None, DrawMode=DrawMode.OwnerDrawFixed, IntegralHeight=false };
    readonly Surface preview=new Surface();
    readonly Label status, stepTitle, stepDetails, position, outcome, empty;
    readonly Button previous, play, next, live, clear;
    readonly Timer clock=new Timer();
    WatchEntry[] all=new WatchEntry[0], rows=new WatchEntry[0];
    string filter;
    bool following=true, updating;
    Bitmap image;
    byte[] decoded;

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
    static T Place<T>(Control parent,T c,string name,string label,int x,int y,int w,int h,AnchorStyles anchor) where T:Control {
        c.Name=name;
        c.AccessibleName=label;
        c.SetBounds(x,y,w,h);
        parent.Controls.Add(c);
        c.Anchor=anchor;
        return c;
    }
    Label Line(Control parent,string name,string label,int x,int y,int w,int h,AnchorStyles anchor,Font font) {
        return Place(parent,new Label { Text=label, ForeColor=Muted, Font=font, AutoEllipsis=true,
            UseMnemonic=false, TextAlign=ContentAlignment.MiddleLeft },name,label,x,y,w,h,anchor);
    }
    Button ActionButton(Control parent,string name,string label,int x,int y,int w,AnchorStyles anchor,bool primary=false) {
        var b=new Button { Text=label, FlatStyle=FlatStyle.Flat, Cursor=Cursors.Hand, Font=regular,
            BackColor=primary?Blue:Color.White, ForeColor=primary?Color.White:Ink };
        b.FlatAppearance.BorderColor=primary?Blue:Rule;
        b.FlatAppearance.MouseOverBackColor=primary?Color.FromArgb(20,84,173):Tint;
        return Place(parent,b,name,label,x,y,w,36,anchor);
    }
    Panel Card(string name,string label,int x,int w,AnchorStyles anchor) {
        var p=Place(this,new Panel { BackColor=Color.White },name,label,x,90,w,548,anchor);
        p.Paint+=(s,e)=>ControlPaint.DrawBorder(e.Graphics,p.ClientRectangle,Rule,ButtonBorderStyle.Solid);
        p.Resize+=(s,e)=>p.Invalidate();
        return p;
    }
    internal ViewerForm() {
        SuspendLayout();
        Text="QuietControl · 操作回看";
        AutoScaleDimensions=new SizeF(96,96);
        AutoScaleMode=AutoScaleMode.Dpi;
        StartPosition=FormStartPosition.CenterScreen;
        Font=regular;
        ForeColor=Ink;
        BackColor=Color.FromArgb(243,246,250);
        ClientSize=new Size(1040,658);
        MinimumSize=new Size(842,544);
        var header=Place(this,new Panel { BackColor=Color.White },"header","查看器",0,0,1040,72,TL|TR);
        var logo=Place(header,new Surface(),"logo","QuietControl",22,16,40,40,TL);
        logo.Paint+=(s,e)=>{
            var g=e.Graphics;
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.ScaleTransform(logo.Width/40f,logo.Height/40f);
            using(var fill=new SolidBrush(Blue)) g.FillEllipse(fill,1,1,38,38);
            using(var pen=new Pen(Color.White,3) { StartCap=LineCap.Round,EndCap=LineCap.Round }) {
                g.DrawLine(pen,13,17,13,23);
                g.DrawLine(pen,20,11,20,29);
                g.DrawLine(pen,27,14,27,26);
            }
        };
        Line(header,"title","操作回看",74,13,110,44,TL,heading).ForeColor=Ink;
        Line(header,"privacy","只在查看器打开时按步骤采集画面，不写入磁盘。",188,15,580,42,TL|TR,regular);
        status=Line(header,"status","回看状态",786,19,120,34,TR,bold);
        status.TextAlign=ContentAlignment.MiddleCenter;
        live=ActionButton(header,"live","回到最新",918,18,102,TR);

        var rail=Card("history","操作时间线",20,290,TL|BL);
        Line(rail,"recordTitle","操作记录",18,13,140,36,TL,bold).ForeColor=Ink;
        clear=ActionButton(rail,"clear","清空记录",181,13,92,TR);
        clear.FlatAppearance.BorderSize=0;
        clear.ForeColor=Muted;
        Place(rail,tasks,"taskFilter","任务筛选",17,60,256,28,TL|TR);
        tasks.DropDownWidth=300;
        Place(rail,timeline,"timeline","操作记录",9,104,272,432,TL|TR|BL|BR);
        timeline.ItemHeight=62;
        rail.Resize+=(s,e)=>FitTimeline();
        timeline.DrawItem+=DrawRecord;
        empty=Line(rail,"empty","暂无操作记录",15,122,260,44,TL|TR,regular);
        empty.TextAlign=ContentAlignment.MiddleCenter;
        empty.BringToFront();
        var card=Card("step","当前步骤",326,694,TL|TR|BL|BR);
        stepTitle=Line(card,"stepTitle","操作名称",20,12,515,36,TL|TR,heading);
        stepTitle.ForeColor=Ink;
        outcome=Line(card,"outcome","操作结果",538,16,136,30,TR,bold);
        outcome.TextAlign=ContentAlignment.MiddleRight;
        stepDetails=Line(card,"stepDetails","步骤详情",20,49,654,26,TL|TR,small);
        Place(card,preview,"preview","步骤画面",18,86,658,388,TL|TR|BL|BR);
        preview.BackColor=Color.FromArgb(239,244,250);
        preview.Paint+=DrawFrame;
        position=Line(card,"position","回放进度",20,492,330,36,BL|BR,regular);
        previous=ActionButton(card,"previous","上一步",376,492,88,BR);
        play=ActionButton(card,"play","播放回放",474,492,104,BR,true);
        next=ActionButton(card,"next","下一步",588,492,88,BR);

        tasks.SelectedIndexChanged+=(s,e)=>{
            if(updating || tasks.SelectedItem==null) return;
            filter=((Choice)tasks.SelectedItem).Key;
            Follow();
        };
        tasks.DropDownClosed+=(s,e)=>{ if(!updating) UpdateEntries(all); };
        timeline.SelectedIndexChanged+=(s,e)=>{ if(!updating) SelectStep(timeline.SelectedIndex); };
        timeline.MouseClick+=(s,e)=>{
            if(following && timeline.IndexFromPoint(e.Location)>=0) SelectStep(timeline.SelectedIndex);
        };
        previous.Click+=(s,e)=>SelectStep(timeline.SelectedIndex-1);
        next.Click+=(s,e)=>SelectStep(timeline.SelectedIndex+1);
        live.Click+=(s,e)=>Follow();
        clear.Click+=(s,e)=>{
            clock.Stop();
            var handler=ClearRequested;
            if(handler!=null) handler();
        };
        play.Click+=(s,e)=>{
            if(clock.Enabled) { clock.Stop(); ShowStep(); return; }
            bool restart=timeline.SelectedIndex==rows.Length-1 || (following && Ended);
            following=false;
            clock.Start();
            SelectStep(restart?0:timeline.SelectedIndex,true);
        };
        clock.Tick+=(s,e)=>SelectStep(timeline.SelectedIndex+1,true);
        UpdateEntries(all);
        ResumeLayout(true);
        Shown+=(s,e)=>ShowStep();
    }

    // WinForms can reapply the design-time width to right-anchored labels
    // when their text changes on a scaled display. Align with the live controls.
    void AlignLabels() {
        if(!IsHandleCreated) return;
        int gap=Math.Max(6,live.Width/9);
        status.SetBounds(live.Left-live.Width-gap,live.Top,live.Width,live.Height);
        int width=live.Width+gap*3;
        outcome.SetBounds(preview.Right-width,stepTitle.Top,width,stepTitle.Height);
        stepTitle.Width=Math.Max(1,outcome.Left-stepTitle.Left-gap);
        timeline.ItemHeight=Math.Max(48,live.Height*5/3);
        FitTimeline();
    }
    void FitTimeline() {
        if(!timeline.IsHandleCreated) return;
        // The framework can scale the ListBox height twice on high-DPI screens.
        timeline.Height=Math.Max(1,timeline.Parent.ClientSize.Height-timeline.Top-timeline.Left);
    }

    static string Mode(WatchEntry r) {
        return r.Mode=="demo"?"内置练习":r.Mode=="charmap"?"字符映射表":"自选应用";
    }
    static string Title(WatchEntry r) {
        switch(r.Kind) {
            case "start": return "任务开始";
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
    static string OwnerText(WatchEntry r) { return r.Pid>0?"PID "+r.Pid:Mode(r); }
    WatchEntry Current {
        get { int i=timeline.SelectedIndex; return i<0 || i>=rows.Length?null:rows[i]; }
    }
    bool Ended { get { return rows.Length>0 && rows[rows.Length-1].Kind=="stop"; } }
    void Follow() { clock.Stop(); following=true; UpdateEntries(all); }

    internal void UpdateEntries(WatchEntry[] entries) {
        var selected=Current;
        int first=timeline.TopIndex;
        all=entries;
        updating=true;
        timeline.BeginUpdate();
        try {
            if(all.Length==0) { filter=null; following=true; clock.Stop(); }
            if(!tasks.DroppedDown) {
                var choices=all.GroupBy(r=>r.Task).Reverse().Select(g=>new Choice {
                    Key=g.Key,Caption=Mode(g.Last())+"  ·  "+g.First().Time.ToString("HH:mm:ss")+"  "+OwnerText(g.Last())
                }).ToList();
                choices.Insert(0,new Choice { Caption="全部任务" });
                if(filter!=null && !choices.Any(c=>c.Key==filter))
                    choices.Add(new Choice { Key=filter, Caption="该任务已移出记录" });
                if(!tasks.Items.Cast<Choice>().Select(c=>c.Key+c.Caption).SequenceEqual(choices.Select(c=>c.Key+c.Caption))) {
                    tasks.Items.Clear();
                    tasks.Items.AddRange(choices.ToArray());
                    tasks.SelectedIndex=choices.FindIndex(c=>c.Key==filter);
                }
            }
            rows=filter==null?all:all.Where(r=>r.Task==filter).ToArray();
            int index=rows.Length-1;
            if(following && Ended) {
                string last=rows[index].Task;
                int frame=Array.FindLastIndex(rows,r=>r.Task==last && r.Frame!=null);
                if(frame>=0) index=frame;
            } else if(!following && selected!=null) {
                index=Array.FindIndex(rows,r=>r.Task==selected.Task && r.Sequence==selected.Sequence);
                if(index<0) { clock.Stop(); index=rows.Length==0?-1:0; }
            }
            timeline.Items.Clear();
            timeline.Items.AddRange(rows.Select(r=>r.Time.ToString("HH:mm:ss")+" "+Title(r)+" "+r.Outcome).ToArray());
            timeline.SelectedIndex=index;
            if(!following && first>=0 && first<rows.Length) timeline.TopIndex=first;
        } finally { timeline.EndUpdate(); updating=false; }
        ShowStep();
    }
    void SelectStep(int index,bool playing=false) {
        if(index<0 || index>=rows.Length) return;
        following=false;
        if(!playing || index==rows.Length-1) clock.Stop();
        updating=true;
        try { timeline.SelectedIndex=index; } finally { updating=false; }
        ShowStep();
    }
    void ShowStep() {
        int n=rows.Length, i=timeline.SelectedIndex;
        var r=Current;
        if(i<0 || i>=n-1) clock.Stop();
        if(clock.Enabled)
            clock.Interval=(int)Math.Max(550,Math.Min(2200,(rows[i+1].Time-rows[i].Time).TotalMilliseconds));
        bool watching=following && r!=null && !Ended;
        status.Text=r==null?"等待任务":clock.Enabled?"正在回放":!following?"历史回看":Ended?"任务已结束":"跟随最新";
        status.ForeColor=watching?Green:Blue;
        status.BackColor=watching?Color.FromArgb(225,246,239):Tint;
        stepTitle.Text=r==null?"等待后台操作":Title(r);
        outcome.Text=r==null?"":r.Outcome;
        outcome.ForeColor=r!=null && r.Kind=="error"?Color.Firebrick:Blue;
        string details="只读窗口，回放与关闭都不会改变 AI 的操作。";
        if(r!=null) {
            details=r.Time.ToString("HH:mm:ss.fff")+"   ·   "+Mode(r);
            if(r.Pid>0) details+="   ·   "+OwnerText(r);
            if(r.X>=0 && r.Y>=0) details+="   ·   ("+r.X+", "+r.Y+")";
            if(r.Kind=="drag") details+=" → ("+r.EndX+", "+r.EndY+")";
        }
        stepDetails.Text=details;
        empty.Visible=n==0;
        clear.Enabled=all.Length>0;
        live.Enabled=!following && n>0;
        previous.Enabled=i>0;
        next.Enabled=i>=0 && i<n-1;
        play.Enabled=n>1;
        play.BackColor=play.Enabled?Blue:Color.White;
        play.FlatAppearance.BorderColor=play.Enabled?Blue:Rule;
        play.Text=clock.Enabled?"暂停回放":"播放回放";
        play.AccessibleName=play.Text;
        position.Text=i<0?"暂无步骤":String.Format("第 {0} / {1} 步",i+1,n);
        AlignLabels();
        // WinForms treats a partially visible last row as visible.
        if(i>=0 && timeline.IsHandleCreated) {
            int visible=Math.Max(1,timeline.ClientSize.Height/timeline.ItemHeight);
            if(i>=timeline.TopIndex+visible) timeline.TopIndex=i-visible+1;
            else if(i<timeline.TopIndex) timeline.TopIndex=i;
        }
        var bytes=r==null?null:r.Frame;
        if(decoded!=bytes) {
            if(image!=null) image.Dispose();
            decoded=bytes;
            image=Decode(bytes);
        }
        preview.Invalidate();
    }
    static Bitmap Decode(byte[] data) {
        if(data==null || data.Length<33 || data.Length>WatchBus.MaxFrameBytes) return null;
        int w=0,h=0;
        if(BitConverter.ToUInt64(data,0)==0x0a1a0a0d474e5089UL && BitConverter.ToUInt32(data,12)==0x52444849) {
            w=System.Net.IPAddress.NetworkToHostOrder(BitConverter.ToInt32(data,16));
            h=System.Net.IPAddress.NetworkToHostOrder(BitConverter.ToInt32(data,20));
        } else if(data[0]==0xff && data[1]==0xd8) {
            // Only accept the baseline JPEGs produced by the preview encoder.
            // Bound dimensions before asking GDI+ to decompress the frame.
            for(int p=2;p+9<data.Length && data[p]==0xff;) {
                int tag=data[p+1],length=data[p+2]*256+data[p+3];
                if(length<2 || p+2+length>data.Length) return null;
                if(tag==0xc0 && length>=8) {
                    h=data[p+5]*256+data[p+6];
                    w=data[p+7]*256+data[p+8];
                    break;
                }
                if(tag!=0xdb && tag!=0xc4 && (tag<0xe0 || tag>0xef)) return null;
                p+=2+length;
            }
        }
        if(w<=0 || h<=0 || (long)w*h>4000000) return null;
        try {
            using(var stream=new MemoryStream(data,false))
            using(var source=Image.FromStream(stream,false,true))
                return source.Width==w && source.Height==h?new Bitmap(source):null;
        } catch(ArgumentException) { return null; }
          catch(OutOfMemoryException) { return null; }
          catch(System.Runtime.InteropServices.ExternalException) { return null; }
    }
    static void TextLine(Graphics g,string text,Font font,Color color,Rectangle box,TextFormatFlags align) {
        TextRenderer.DrawText(g,text,font,box,color,align|TextFormatFlags.VerticalCenter|
            TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine);
    }
    void DrawRecord(object sender,DrawItemEventArgs e) {
        if(e.Index<0 || e.Index>=rows.Length) return;
        var r=rows[e.Index];
        bool active=(e.State&DrawItemState.Selected)!=0;
        var b=e.Bounds;
        int u=b.Height/2,x=b.X+u*2,y=b.Y+u;
        using(var bg=new SolidBrush(active?Tint:Color.White)) e.Graphics.FillRectangle(bg,b);
        e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
        var badge=new Rectangle(b.X+u/2,y-u/2,u,u);
        using(var fill=new SolidBrush(active?Blue:preview.BackColor)) e.Graphics.FillEllipse(fill,badge);
        TextLine(e.Graphics,(e.Index+1).ToString(),small,active?Color.White:Muted,badge,TextFormatFlags.HorizontalCenter|TextFormatFlags.NoPadding);
        TextLine(e.Graphics,Title(r),bold,active?Blue:Ink,new Rectangle(x,b.Y+u/5,b.Right-x-3*u,u*4/5),TextFormatFlags.Left);
        TextLine(e.Graphics,r.Time.ToString("HH:mm:ss"),small,Muted,new Rectangle(b.Right-3*u,b.Y+u/5,3*u-u/4,u*4/5),TextFormatFlags.Right);
        TextLine(e.Graphics,r.Outcome+"   ·   "+OwnerText(r),small,r.Kind=="error"?Color.Firebrick:Muted,
            new Rectangle(x,y,b.Right-x-u/4,u*4/5),TextFormatFlags.Left);
    }
    void DrawFrame(object sender,PaintEventArgs e) {
        var g=e.Graphics;
        g.SmoothingMode=SmoothingMode.AntiAlias;
        var r=Current;
        int w=preview.Width,h=preview.Height,u=Math.Max(12,regular.Height);
        if(image==null) {
            int center=h/2-u*2;
            using(var pen=new Pen(Blue,2)) {
                g.DrawEllipse(pen,w/2-u,center-u,u*2,u*2);
                g.DrawLines(pen,new[]{new Point(w/2,center-u/2),new Point(w/2,center),new Point(w/2+u/2,center+u/4)});
            }
            TextLine(g,r==null?"时间线将随操作更新":decoded==null?"此步没有画面":"画面无法加载",bold,Ink,
                new Rectangle(0,h/2,w,u*2),TextFormatFlags.HorizontalCenter);
            TextLine(g,r==null?"开始任务后，可在左侧选择步骤回看。":"仅展示实际采集到的窗口画面。",regular,Muted,
                new Rectangle(0,h/2+u*2,w,u*2),TextFormatFlags.HorizontalCenter);
            return;
        }
        float k=Math.Min((w-2f*u)/image.Width,(h-2f*u)/image.Height);
        if(k<=0) return;
        float iw=k*image.Width, ih=k*image.Height, left=(w-iw)/2, top=(h-ih)/2;
        g.InterpolationMode=InterpolationMode.HighQualityBicubic;
        g.DrawImage(image,left,top,iw,ih);
        using(var border=new Pen(Rule)) g.DrawRectangle(border,left-1,top-1,iw+1,ih+1);
        if(r==null || r.X<0 || r.X>=image.Width || r.Y<0 || r.Y>=image.Height) return;
        float x=left+(r.X+.5f)*k,y=top+(r.Y+.5f)*k,d=u*1.35f;
        Color marker=Color.FromArgb(223,75,29);
        using(var pen=new Pen(marker,3)) {
            if(r.Kind=="drag" && r.EndX>=0 && r.EndX<image.Width && r.EndY>=0 && r.EndY<image.Height) {
                using(var arrow=new AdjustableArrowCap(5,5)) {
                    pen.CustomEndCap=arrow;
                    g.DrawLine(pen,x,y,left+(r.EndX+.5f)*k,top+(r.EndY+.5f)*k);
                }
            }
            using(var halo=new Pen(Color.White,6)) g.DrawEllipse(halo,x-d/2,y-d/2,d,d);
            g.DrawEllipse(pen,x-d/2,y-d/2,d,d);
            using(var dot=new SolidBrush(marker)) g.FillEllipse(dot,x-3,y-3,6,6);
        }
    }
    protected override void Dispose(bool disposing) {
        if(disposing) {
            clock.Dispose();
            if(image!=null) { image.Dispose(); image=null; }
            decoded=null;
            regular.Dispose(); small.Dispose(); bold.Dispose(); heading.Dispose();
        }
        base.Dispose(disposing);
    }
}
