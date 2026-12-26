using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Collections;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed class ChildHost : Form {
    readonly ChildRdp view=new ChildRdp();
    readonly Label status=new Label();
    readonly Button connect=new Button();
    readonly Button stop=new Button();
    readonly Timer timer=new Timer { Interval=250 };
    readonly Mcp mcp=new Mcp();
    readonly string app;
    readonly bool test;
    readonly Stopwatch elapsed=new Stopwatch();
    ChildLink link;
    bool testing,closing;
    bool previewActivated;
    readonly IntPtr initialForeground=Engine.GetForegroundWindow();
    int exitCode=1;
    int lastState=-1;
    protected override bool ShowWithoutActivation {get{return !test;}}
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        Engine.MarkLocal(Handle,true);
    }
    protected override void OnHandleDestroyed(EventArgs e) {
        Engine.MarkLocal(Handle,false);
        base.OnHandleDestroyed(e);
    }
    static void Attach(Form f,ChildRdp rdp) {
        ((ISupportInitialize)rdp).BeginInit();
        rdp.Dock=DockStyle.Fill;
        f.Controls.Add(rdp);
        ((ISupportInitialize)rdp).EndInit();
    }
    internal static int Probe() {
        using(var f=new Form()) using(var rdp=new ChildRdp()) {
            Attach(f,rdp);
            var handle=f.Handle;
            handle=rdp.Handle;
            rdp.Prepare();
            Console.WriteLine("Local child flag and redirection settings verified. Connected="+rdp.ConnectionState);
            return rdp.ConnectionState==0?0:1;
        }
    }
    internal static int ShowHost(string app,bool test) {
        if(test) Console.SetOut(new System.IO.StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
        Application.EnableVisualStyles();
        using(var f=new ChildHost(app,test)) {
            Application.Run(f);
            return test?f.exitCode:0;
        }
    }
    ChildHost(string allowed,bool selfTest) {
        app=allowed; test=selfTest;
        Text="QuietControl  ·  本机子会话  /  "+app;
        AutoScaleMode=AutoScaleMode.Dpi;
        ClientSize=new Size(780,650);
        MinimumSize=new Size(540,440);
        StartPosition=FormStartPosition.CenterScreen;
        BackColor=Color.FromArgb(242,246,250);
        Font=new Font("Microsoft YaHei UI",10);
        Attach(this,view);
        var bar=new Panel{Dock=DockStyle.Top,Height=82};
        Controls.Add(bar);
        connect.SetBounds(14,12,112,38);
        stop.SetBounds(136,12,112,38);
        connect.Text="连接并允许";
        stop.Text="停止控制";
        stop.Enabled=false;
        connect.Click+=(s,e)=>Connect();
        stop.Click+=(s,e)=>Stop("已停止自动化。请在预览中保存并注销，关闭预览只会断开连接。");
        status.SetBounds(264,10,496,47);
        status.Anchor=AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
        bar.Controls.AddRange(new Control[]{connect,stop,status,new Label{
            Text="只连接本机，授权进程 "+app+"。请先停止控制再接管。关闭预览不等于注销。",
            AutoSize=true,ForeColor=Color.FromArgb(64,84,106),Left=15,Top=55
        }});
        SetStatus("连接会以当前 Windows 用户启动独立会话。若无登录密码且系统要求验证，请取消。");
        timer.Tick+=(s,e)=>TickConnection();
        Shown+=(s,e)=>{
            if(test) { Activate(); Connect(); }
            else Task.Run(()=>{
                try { mcp.ServeChild(app); }
                finally { if(!closing && !IsDisposed) BeginInvoke(new Action(Close)); }
            });
        };
        FormClosing+=(s,e)=>{
            closing=true;
            timer.Stop();
            if(link!=null) link.Dispose();
            try {view.DisconnectLocal();} catch(Exception) {}
        };
        FormClosed+=(s,e)=>timer.Dispose();
        Activated+=(s,e)=>previewActivated=true;
    }
    void SetStatus(string text) {
        if(text==mcp.Status) return;
        status.Text=mcp.Status=text;
        if(test) Console.WriteLine(elapsed.ElapsedMilliseconds+"ms "+text);
    }
    void Stop(string text) {
        timer.Stop();
        if(link!=null) link.Dispose();
        stop.Enabled=false;
        int state=0;
        try {
            state=view.ConnectionState;
            if(state==2) view.DisconnectLocal();
        } catch(Exception) { text+=" 无法确认连接状态，请关闭预览。"; }
        SetStatus(text);
        if(test && !closing) {
            Console.WriteLine("previewActivated="+previewActivated+" foregroundSameSinceLaunch="+(Engine.GetForegroundWindow()==initialForeground));
            if(state==1) {
                SetStatus(text+"  自动化已停止。请保存工作后在子会话里注销。");
            } else BeginInvoke(new Action(Close));
        }
    }
    void Connect() {
        try {
            ChildLink.Preflight();
            connect.Enabled=false;
            stop.Enabled=true;
            elapsed.Start();
            link=mcp.Link=new ChildLink(app);
            link.Listen();
            SetStatus("正在连接本机。若 Windows 要求验证当前 Windows 账户且你没有密码，请取消。");
            view.ConnectLocal("\""+Application.ExecutablePath+"\" --child-worker "+ChildLink.Self);
            timer.Start();
        } catch(Exception err) { Stop(test ? err.ToString() : err.Message); }
    }
    void TickConnection() {
        try {
            int state=view.ConnectionState;
            if(state!=lastState) {
                lastState=state;
                if(test) Console.WriteLine("RDP state="+state+" WTS child="+ChildLink.ChildId());
            }
            link.Connected=state==1;
            if(link.Error!=null) { Stop(link.Error); return; }
            if(state==0 && elapsed.ElapsedMilliseconds>2000) {Stop("连接已断开。");return;}
            if(!link.Ready) {
                if(state==1) SetStatus("已连接，等待工作端。"+view.Note+" 如未启动，请在子会话运行 QuietControl.exe --child-worker "+ChildLink.Self);
                if(state==2 && elapsed.Elapsed.TotalSeconds>=90) { Stop("Windows 连接超时，已停止控制。请使用普通后台模式。"); return; }
                if(state==2 && elapsed.Elapsed.TotalSeconds>4) SetStatus("等待当前 Windows 账户验证。若没有密码，请取消验证并使用普通后台模式。");
                return;
            }
            if(state!=1) {Stop("子会话已离线，自动化已停止。");return;}
            SetStatus("已连接子会话 "+ChildLink.ChildId()+"，仅允许 "+app+"。");
            if(test && !testing) {
                testing=true;
                Task.Run(()=>SelfTest()).ContinueWith(t=>{
                    if(closing || IsDisposed) return;
                    BeginInvoke(new Action(()=>{
                        if(!t.IsFaulted) exitCode=0;
                        Stop(t.IsFaulted ? t.Exception.GetBaseException().Message : "PASS");
                    }));
                });
            }
        } catch(Exception err) { Stop(err.Message); }
    }

    Map Result(string name,Map args) {
        var response=link.Request(name,args);
        var result=(Map)((IList)response["content"])[0];
        if((bool)response["isError"]) throw new InvalidOperationException((string)result["text"]);
        return result;
    }
    void SelfTest() {
        var js=ChildLink.Serializer();
        var clock=Stopwatch.StartNew();
        string window=null;
        while(window==null && clock.Elapsed.TotalSeconds<12) {
            System.Threading.Thread.Sleep(300);
            var items=js.Deserialize<Map[]>((string)Result("list_windows",new Map())["text"]);
            var w=items.SingleOrDefault(v=>(bool)v["foreground"] && (string)v["title"]=="QuietControl · 子会话实测");
            if(w!=null) window=(string)w["window"];
        }
        if(window==null) throw new InvalidOperationException("未找到子会话测试窗口或其不在前台。");
        var basic=new Map{{"window",window}};
        System.Threading.Thread.Sleep(500);
        var start=Engine.GetForegroundWindow();
        Engine.Point before,after;
        if(!Engine.GetCursorPos(out before)) throw new InvalidOperationException("无法读取主会话鼠标。");
        var image=Result("child_screenshot",basic);
        Console.WriteLine("Child screenshot (PNG bytes): "+Convert.FromBase64String((string)image["data"]).Length);
        Result("child_click",new Map{{"window",window},{"x",150},{"y",80}});
        System.Threading.Thread.Sleep(150);
        Result("child_type",new Map{{"window",window},{"text","QuietControl 42"}});
        Result("child_click",new Map{{"window",window},{"x",150},{"y",155}});
        Result("child_drag",new Map{{"window",window},{"x",120},{"y",285},{"endX",475},{"endY",285}});
        System.Threading.Thread.Sleep(200);
        var data=js.Deserialize<Map>((string)Result("inspect_window",basic)["text"]);
        bool verified=((IList)data["items"]).Cast<Map>().Any(row=>(string)row["name"]=="PASS");
        bool same=Engine.GetCursorPos(out after) && before.Equals(after);
        bool fg=start==Engine.GetForegroundWindow();
        Console.WriteLine("childVerified="+verified+" primaryCursorSame="+same+" primaryForegroundSame="+fg);
        if(!verified || !same || !fg) throw new InvalidOperationException("未能核实输入和主会话状态。");
    }
}
