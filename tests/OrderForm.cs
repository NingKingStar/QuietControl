using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

// Test-only, one local order per process. No file picker or external services.
internal sealed class OrderForm : Form {
    static readonly CultureInfo Invariant=CultureInfo.InvariantCulture;
    static readonly Encoding Utf8=new UTF8Encoding(false,true);
    readonly string path;
    readonly TextBox item,qty,price;
    readonly Label result;
    readonly bool quick;
    static readonly int[] quantities={5,10,20};
    bool saved;

    internal OrderForm(string draft=null) {
        path=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,
            "order-"+(draft==null?"":draft+"-")+Process.GetCurrentProcess().Id+".csv");
        Text="订单录入测试";
        AutoScaleMode=AutoScaleMode.None;
        FormBorderStyle=FormBorderStyle.FixedSingle;
        MaximizeBox=false;
        StartPosition=FormStartPosition.CenterScreen;
        quick=draft!=null;
        int extra=quick?54:0;
        ClientSize=new Size(440,260+extra);
        Font=new Font("Microsoft YaHei UI",15,FontStyle.Regular,GraphicsUnit.Pixel);
        item=Field("item","品名",20);
        qty=Field("qty","数量",62);
        price=Field("price","单价",104);
        AddButton("save","保存",20,SaveOrder);
        AddButton("clear","清空",160,delegate {
            item.Clear();
            qty.Clear();
            price.Clear();
            result.Text="已清空";
        });
        AddButton("reload","重新载入",300,ReloadOrder);
        result=new Label { Name="result", Text="待录入", FlatStyle=FlatStyle.System,
            Bounds=new Rectangle(20,206+extra,400,36), TextAlign=ContentAlignment.MiddleLeft };
        Controls.Add(result);
        if(draft!=null) {
            item.Text="单据 "+draft;
            qty.Text=draft=="A"?"7":"3";
            price.Text="12.50";
            qty.TextChanged+=(s,e)=>Invalidate();
        }
    }

    // This toolbar intentionally has no native buttons or UIA coordinates.
    // Exercise the same screenshot and pixel input path as a canvas UI.
    static Rectangle Chip(int i) { return new Rectangle(92+i*112,151,104,36); }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        if(!quick || qty==null) return;
        TextRenderer.DrawText(e.Graphics,"快捷数量",Font,new Rectangle(20,151,70,36),
            ForeColor,TextFormatFlags.Left|TextFormatFlags.VerticalCenter);
        using(var accent=new SolidBrush(Color.FromArgb(5,113,102)))
        using(var plain=new SolidBrush(Color.FromArgb(217,230,229)))
        for(int i=0;i<quantities.Length;i++) {
            bool active=qty.Text==quantities[i].ToString(Invariant);
            e.Graphics.FillRectangle(active?accent:plain,Chip(i));
            TextRenderer.DrawText(e.Graphics,quantities[i]+" 件",Font,Chip(i),
                active?Color.White:Color.FromArgb(32,68,74),
                TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter);
        }
    }
    protected override void OnMouseUp(MouseEventArgs e) {
        base.OnMouseUp(e);
        if(!quick || e.Button!=MouseButtons.Left) return;
        for(int i=0;i<quantities.Length;i++)
            if(Chip(i).Contains(e.Location)) qty.Text=quantities[i].ToString(Invariant);
    }

    TextBox Field(string id,string title,int y) {
        Controls.Add(new Label { Text=title, FlatStyle=FlatStyle.System,
            Bounds=new Rectangle(20,y,68,28), TextAlign=ContentAlignment.MiddleLeft });
        var box=new TextBox { Name=id, AccessibleName=title, Bounds=new Rectangle(92,y,328,28) };
        Controls.Add(box);
        return box;
    }

    void AddButton(string id,string title,int x,EventHandler handler) {
        var button=new Button { Name=id, Text=title, FlatStyle=FlatStyle.System,
            Bounds=new Rectangle(x,quick?208:154,120,38) };
        button.Click+=handler;
        Controls.Add(button);
    }

    static bool FormatOrder(string name,string quantity,string priceText,out string row,out string total) {
        int count;
        decimal unit;
        row=total=null;
        if(String.IsNullOrWhiteSpace(name) || name.Contains("\r") || name.Contains("\n") ||
            !Int32.TryParse(quantity,NumberStyles.None,Invariant,out count) || count<=0 ||
            !Regex.IsMatch(priceText,@"\A[0-9]{1,16}(?:\.[0-9]{1,2})?\z") ||
            !Decimal.TryParse(priceText,NumberStyles.AllowDecimalPoint,Invariant,out unit) || unit<=0)
            return false;
        total=(unit*count).ToString("F2",Invariant);
        row=String.Format(Invariant,"\"{0}\",{1},{2:F2},{3}\r\n",name.Replace("\"","\"\""),count,unit,total);
        return true;
    }

    void SaveOrder(object sender,EventArgs args) {
        string row,total;
        if(!FormatOrder(item.Text,qty.Text,price.Text,out row,out total)) {
            result.Text="输入无效";
            return;
        }
        try {
            using(var file=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            using(var writer=new StreamWriter(file,Utf8)) writer.Write(row);
            saved=true;
            result.Text="已保存 "+total;
        } catch(IOException) { result.Text="保存失败"; }
          catch(UnauthorizedAccessException) { result.Text="保存失败"; }
          catch(EncoderFallbackException) { result.Text="保存失败"; }
    }

    void ReloadOrder(object sender,EventArgs args) {
        result.Text="载入失败";
        if(!saved) return;
        try {
            string row=Utf8.GetString(File.ReadAllBytes(path));
            var match=Regex.Match(row,@"\A""((?:""""|[^""\r\n])+)"",([0-9]+),([0-9.]+),[0-9.]+\r\n\z");
            if(!match.Success) return;
            string name=match.Groups[1].Value.Replace("\"\"","\"");
            string count=match.Groups[2].Value,unit=match.Groups[3].Value;
            string expected,total;
            if(!FormatOrder(name,count,unit,out expected,out total) || expected!=row) return;
            item.Text=name;
            qty.Text=count;
            price.Text=unit;
            result.Text="已载入 "+total;
        } catch(IOException) { }
          catch(UnauthorizedAccessException) { }
          catch(DecoderFallbackException) { }
    }
}
