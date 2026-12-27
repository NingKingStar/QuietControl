using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

// Test data stays in the test host's directory. Even a different selection
// in a native dialog cannot make this fixture read or replace another file.
internal sealed class DocumentForm : Form {
    readonly TextBox body=new TextBox { Name="body", AccessibleName="正文", Multiline=true,
        ScrollBars=ScrollBars.Vertical, Bounds=new Rectangle(15,15,490,158) };
    readonly TextBox title=new TextBox { Name="title", AccessibleName="标题",
        Bounds=new Rectangle(15,184,490,28) };
    readonly Label state=new Label { Name="state", Text="待编辑", FlatStyle=FlatStyle.System,
        Bounds=new Rectangle(15,269,490,30) };
    readonly string file=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,
        "memo-"+Process.GetCurrentProcess().Id+".txt");
    static readonly Encoding Utf8=new UTF8Encoding(false,true);
    readonly bool picker;
    bool created;

    internal DocumentForm(bool usePicker) {
        picker=usePicker;
        Text="Quiet memo";
        AutoScaleMode=AutoScaleMode.None;
        ClientSize=new Size(520,308);
        Controls.AddRange(new Control[]{body,title,state});
        Add("save","保存",15,()=>{
            if(created || !Choose(true)) return;
            using(var s=new FileStream(file,FileMode.CreateNew,FileAccess.Write))
            using(var w=new StreamWriter(s,Utf8)) w.Write(body.Text);
            created=true;
            state.Text="已保存";
        });
        Add("clear","清空",140,()=>{ body.Clear(); state.Text="已清空"; });
        Add("open","打开",265,()=>{
            if(!created || !Choose(false)) return;
            body.Text=File.ReadAllText(file,Utf8);
            state.Text="已打开";
        });
        Add("confirm","确认清空",390,()=>{
            var result=MessageBox.Show(this,"清空本次草稿？","Quiet confirm",
                MessageBoxButtons.YesNo,MessageBoxIcon.None,MessageBoxDefaultButton.Button2);
            if(result==DialogResult.Yes) { body.Clear(); state.Text="已确认"; }
            else state.Text="已取消";
        });
    }
    void Add(string id,string text,int x,Action click) {
        var b=new Button { Name=id, Text=text, FlatStyle=FlatStyle.System,
            Bounds=new Rectangle(x,220,115,36) };
        b.Click+=(s,e)=>click();
        Controls.Add(b);
    }

    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct OpenFileName {
        internal int size;
        internal IntPtr owner,instance;
        internal string filter;
        internal IntPtr custom;
        internal int customLength,index;
        internal IntPtr buffer;
        internal int capacity;
        internal IntPtr fileTitle;
        internal int titleLength;
        internal string initialDirectory,caption;
        internal int flags;
        internal short offset,extension;
        internal string defaultExt;
        internal IntPtr customData,hook,template,reserved;
        internal int reservedSize,flagsEx;
    }
    [DllImport("comdlg32.dll",CharSet=CharSet.Unicode)] static extern bool GetOpenFileName(ref OpenFileName data);
    [DllImport("comdlg32.dll",CharSet=CharSet.Unicode)] static extern bool GetSaveFileName(ref OpenFileName data);
    [DllImport("comdlg32.dll")] static extern int CommDlgExtendedError();
    bool Choose(bool save) {
        if(!picker) return true;
        const int noRecent=0x02000000,noChangeDir=8,hideReadOnly=4,requirePath=0x800,requireFile=0x1000;
        var name=Path.GetFileName(file);
        var data=new OpenFileName {
            size=Marshal.SizeOf(typeof(OpenFileName)),owner=Handle,initialDirectory=Path.GetDirectoryName(file),
            caption=save?"Quiet save":"Quiet open",filter="Memo\0*.txt\0\0",index=1,capacity=1024,
            flags=noRecent|noChangeDir|hideReadOnly|requirePath|(save?0:requireFile)
        };
        data.buffer=Marshal.AllocHGlobal(2*data.capacity);
#if QUIET_DELAY_DIALOG
        string mode=Environment.GetEnvironmentVariable("QC_TEST_DIALOG");
        bool loading=mode=="loading" || mode=="disabled";
#endif
        try {
            var initial=(name+"\0").ToCharArray();
            Marshal.Copy(initial,0,data.buffer,initial.Length);
#if QUIET_DELAY_DIALOG
            // Test-only builds use a fresh output directory. CreateNew makes
            // a second dispatch an error even before the dialog appears.
            using(var mark=new FileStream(file+(save?".save":".open"),FileMode.CreateNew,FileAccess.Write))
                mark.WriteByte(1);
            if(loading) Enabled=false;
            System.Threading.Thread.Sleep(mode=="slow"?1600:mode=="loading"?3300:8000);
#endif
            bool ok=save?GetSaveFileName(ref data):GetOpenFileName(ref data);
            if(!ok) { state.Text="取消 "+CommDlgExtendedError(); return false; }
            if(!String.Equals(Marshal.PtrToStringUni(data.buffer),file,StringComparison.OrdinalIgnoreCase)) {
                state.Text="路径不匹配";
                return false;
            }
            return true;
        } finally {
            Marshal.FreeHGlobal(data.buffer);
#if QUIET_DELAY_DIALOG
            if(loading) Enabled=true;
#endif
        }
    }
}
