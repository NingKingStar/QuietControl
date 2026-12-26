using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// Hosted on the preview form's STA. The control owns the COM object and its lifetime.
internal sealed class ChildRdp : AxHost {
    // DISPIDs from mstscax.dll. Using dispatch allows us to declare just the
    // members needed by this client without shipping an ActiveX interop DLL.
    [ComImport, Guid("7ED92C39-EB38-4927-A70A-708AC5A59321"),
     InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
    interface IClient10 {
        [DispId(1)] string Server { get; set; }
        [DispId(6)] short Connected { get; }
        [DispId(12)] int DesktopWidth { get; set; }
        [DispId(13)] int DesktopHeight { get; set; }
        [DispId(30)] void Connect();
        [DispId(31)] void Disconnect();
        [DispId(603)] ISecuredSettings SecuredSettings3 { get; }
        [DispId(701)] IAdvancedSettings AdvancedSettings9 { get; }
    }

    [ComImport, Guid("25F2CE20-8B1D-4971-A7CD-549DAE201FC0"),
     InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
    interface ISecuredSettings {
        [DispId(1)] string StartProgram { get; set; }
        [DispId(4)] int KeyboardHookMode { get; set; }
    }

    [ComImport, Guid("89ACB528-2557-4D16-8625-226A30E97E9A"),
     InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
    interface IAdvancedSettings {
        [DispId(17)] bool EnableCredSspSupport { get; set; }
        [DispId(184)] bool SmartSizing { get; set; }
        [DispId(189)] bool GrabFocusOnConnect { get; set; }
        [DispId(191)] bool RedirectDrives { get; set; }
        [DispId(192)] bool RedirectPrinters { get; set; }
        [DispId(193)] bool RedirectPorts { get; set; }
        [DispId(194)] bool RedirectSmartCards { get; set; }
        [DispId(206)] bool EnableAutoReconnect { get; set; }
        [DispId(213)] bool RedirectClipboard { get; set; }
        [DispId(215)] uint AudioRedirectionMode { get; set; }
        [DispId(218)] bool RedirectDevices { get; set; }
        [DispId(219)] bool RedirectPOSDevices { get; set; }
        [DispId(228)] bool AudioCaptureRedirectionMode { get; set; }
    }

    // IMsRdpExtendedSettings is IUnknown-based, not a dispatch interface.
    // Its setter accepts a pointer to a VARIANT. A boxed bool marshals as VT_BOOL.
    [ComImport, Guid("302D8188-0052-4807-806A-362B628F9AC5"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IExtendedSettings {
        void Put([MarshalAs(UnmanagedType.BStr)] string name,
                 [In, MarshalAs(UnmanagedType.Struct)] ref object value);
        [return: MarshalAs(UnmanagedType.Struct)]
        object Get([MarshalAs(UnmanagedType.BStr)] string name);
    }

    const string ChildOption="ConnectToChildSession";
    internal string Note { get; private set; }
    internal ChildRdp() : base("A0C63C30-F08D-4AB4-907C-34905D770C7D") {
        TabStop=false;
        Note="";
    }

    IClient10 Client {
        get {
            if(InvokeRequired || !IsHandleCreated || GetOcx()==null)
                throw new InvalidOperationException("请在预览窗口创建后，从其界面线程初始化子会话。");
            return (IClient10)GetOcx();
        }
    }

    internal int ConnectionState {
        get { return IsHandleCreated && GetOcx()!=null ? Client.Connected : 0; }
    }

    void CheckLocal(IClient10 client) {
        if(!true.Equals(((IExtendedSettings)client).Get(ChildOption)) ||
            !String.Equals(client.Server,"localhost",StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("未确认本机子会话模式，已拒绝连接。");
    }

    internal void Prepare() {
        var client=Client;
        if(client.Connected!=0) throw new InvalidOperationException("已有连接或正在连接。");
        Note="";
        client.Server="localhost";
        object child=true;
        ((IExtendedSettings)client).Put(ChildOption,ref child);
        CheckLocal(client);
        client.DesktopWidth=1024;
        client.DesktopHeight=768;

        var settings=client.AdvancedSettings9;
        settings.EnableCredSspSupport=true;
        settings.EnableAutoReconnect=false;
        settings.GrabFocusOnConnect=false;
        settings.RedirectClipboard=false;
        settings.RedirectDrives=false;
        settings.RedirectPrinters=false;
        settings.RedirectPorts=false;
        settings.RedirectSmartCards=false;
        settings.RedirectDevices=false;
        settings.RedirectPOSDevices=false;
        settings.AudioCaptureRedirectionMode=false;
        settings.AudioRedirectionMode=2; // AUDIO_MODE_NONE
        client.SecuredSettings3.KeyboardHookMode=0; // Windows shortcuts stay local.
        if(!settings.EnableCredSspSupport || settings.EnableAutoReconnect || settings.GrabFocusOnConnect ||
            settings.RedirectClipboard || settings.RedirectDrives || settings.RedirectPrinters ||
            settings.RedirectPorts || settings.RedirectSmartCards || settings.RedirectDevices ||
            settings.RedirectPOSDevices || settings.AudioCaptureRedirectionMode ||
            settings.AudioRedirectionMode!=2 || client.SecuredSettings3.KeyboardHookMode!=0)
            throw new InvalidOperationException("无法确认输入和设备重定向设置，已拒绝连接。");
        try { settings.SmartSizing=true; }
        catch(COMException) { Note="预览无法自动缩放。"; }
        CheckLocal(client);
    }

    internal void ConnectLocal(string startProgram) {
        string expected;
        using(var host=System.Diagnostics.Process.GetCurrentProcess()) {
            expected="\""+Application.ExecutablePath+"\" --child-worker "+
                host.Id.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }
        if(!String.IsNullOrEmpty(startProgram) &&
            !String.Equals(startProgram,expected,StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("子会话只允许启动当前 QuietControl 工作程序。","startProgram");
        Prepare();
        var client=Client;
        var secured=client.SecuredSettings3;
        // Reuse can at most relaunch this same host-bound worker.
        try {
            if(!String.IsNullOrEmpty(secured.StartProgram)) secured.StartProgram="";
            if(!String.IsNullOrEmpty(startProgram)) {
                if(expected.Length>=260) Note+="启动命令过长，请在子会话中手动打开工作程序。";
                else secured.StartProgram=expected;
            }
        } catch(COMException) {
            Note+="不支持指定启动程序，请在子会话中手动打开工作程序。";
        }
        CheckLocal(client);
        client.Connect();
    }

    internal void DisconnectLocal() {
        if(ConnectionState!=0) Client.Disconnect();
    }
}
