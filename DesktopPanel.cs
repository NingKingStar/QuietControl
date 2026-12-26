using System;
using System.Drawing;
using System.Windows.Forms;

// Created on the user's ordinary STA desktop, separate from the test worker.
internal sealed class DesktopPanel : Form {
    internal volatile string ApprovedPath;
    internal volatile bool Stopped;
    internal volatile string Status;

    readonly TextBox path=new TextBox();
    readonly CheckBox consent=new CheckBox();
    readonly Button browse=new Button(), start=new Button(), stop=new Button();
    readonly Timer poll=new Timer { Interval=250 };
    readonly ToolTip details=new ToolTip();
    readonly Label state;
    string picked;
    static readonly Color Ink=Color.FromArgb(25,44,68);
    static readonly Color Accent=Color.FromArgb(21,97,173);

    protected override bool ShowWithoutActivation { get { return true; } }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        Engine.MarkLocal(Handle,true);
    }
    protected override void OnHandleDestroyed(EventArgs e) {
        Engine.MarkLocal(Handle,false);
        base.OnHandleDestroyed(e);
    }

    internal DesktopPanel() {
        SuspendLayout();
        Text="QuietControl · 临时桌面授权";
        AutoScaleDimensions=new SizeF(96,96);
        AutoScaleMode=AutoScaleMode.Dpi;
        FormBorderStyle=FormBorderStyle.FixedSingle;
        MaximizeBox=false;
        StartPosition=FormStartPosition.CenterScreen;
        ClientSize=new Size(604,460);
        BackColor=Color.White;
        ForeColor=Ink;
        Font=new Font("Microsoft YaHei UI",10);

        var title=Line("选择要交给 AI 测试的应用",24,18,556,34);
        title.Font=new Font(Font.FontFamily,15,FontStyle.Bold);
        Line("仅限本次测试。请选择你信任的本机 Windows 桌面程序。",24,55,556,27);
        path.SetBounds(24,100,438,28);
        path.AccessibleName="本次授权的程序路径";
        path.ReadOnly=true;
        path.TabStop=false;
        path.BackColor=Color.FromArgb(245,247,250);
        Controls.Add(path);
        AddButton(browse,"选择程序…",472,95,108,false);
        browse.Click+=Pick;

        var note=Line("应用与当前桌面共享用户文件和配置。请勿打开敏感软件或有未保存内容的真实文档。单实例应用可能跳回当前桌面。\r\n停止测试、关闭此窗口或断开连接时，临时进程会结束，未保存的内容会丢失。",
                      24,150,556,106);
        note.Padding=new Padding(12,0,12,0);
        note.BackColor=Color.FromArgb(255,247,231);
        note.ForeColor=Color.FromArgb(109,64,6);

        consent.Text="我允许 AI 操作所选程序的临时实例，并接受上述风险";
        consent.SetBounds(24,267,556,35);
        consent.Enabled=false;
        consent.CheckedChanged+=(s,e)=>start.Enabled=consent.Checked && ApprovedPath==null && !Stopped;
        Controls.Add(consent);
        state=Line("等待你选择程序并确认。",24,307,556,68);
        state.ForeColor=Accent;
        state.AutoEllipsis=true;
        AddButton(stop,"取消",306,394,106,false);
        AddButton(start,"授权并启动测试",422,394,158,true);
        start.Enabled=false;
        CancelButton=stop;
        stop.Click+=(s,e)=>Close();
        start.Click+=Approve;
        poll.Tick+=(s,e)=>{
            if(Stopped) { Close(); return; }
            string message=Status;
            if(String.IsNullOrWhiteSpace(message) || state.Text==message) return;
            state.Text=message;
            details.SetToolTip(state,message);
        };
        ResumeLayout(true);
    }

    Label Line(string text,int x,int y,int width,int height) {
        var label=new Label { Text=text, UseMnemonic=false, TextAlign=ContentAlignment.MiddleLeft };
        label.SetBounds(x,y,width,height);
        Controls.Add(label);
        return label;
    }

    void AddButton(Button button,string text,int x,int y,int width,bool primary) {
        button.Text=text;
        button.SetBounds(x,y,width,40);
        button.FlatStyle=FlatStyle.Flat;
        button.FlatAppearance.BorderColor=primary ? Accent : Color.FromArgb(189,202,216);
        button.BackColor=primary ? Accent : Color.White;
        button.ForeColor=primary ? Color.White : Ink;
        Controls.Add(button);
    }

    void Pick(object sender,EventArgs args) {
        if(Stopped || ApprovedPath!=null) return;
        using(var dialog=new OpenFileDialog {
            Title="选择受信任的本机桌面程序", Filter="Windows 程序 (*.exe)|*.exe",
            CheckFileExists=true, RestoreDirectory=true, Multiselect=false
        }) {
            if(dialog.ShowDialog(this)!=DialogResult.OK || Stopped) return;
            consent.Checked=false;
            picked=dialog.FileName;
            path.Text=picked;
            path.Select(path.TextLength,0);
            path.ScrollToCaret();
            details.SetToolTip(path,path.Text);
            consent.Enabled=true;
            state.Text="请核对完整路径。勾选授权后，点击“授权并启动测试”。";
        }
    }

    void Approve(object sender,EventArgs args) {
        if(Stopped || ApprovedPath!=null || !consent.Checked || String.IsNullOrWhiteSpace(picked) || path.Text!=picked) return;
        browse.Enabled=consent.Enabled=start.Enabled=false;
        start.Visible=false;
        stop.Left=ClientSize.Width-stop.Width-path.Left;
        stop.Text="停止测试";
        state.Text="已授权。等待 AI 调用 desktop_status 启动测试。";
        ApprovedPath=picked;
        poll.Start();
    }

    protected override void OnFormClosing(FormClosingEventArgs e) {
        Stopped=true;
        poll.Stop();
        base.OnFormClosing(e);
    }

    protected override void Dispose(bool disposing) {
        if(disposing) {
            Stopped=true;
            poll.Dispose();
            details.Dispose();
        }
        base.Dispose(disposing);
    }
}
