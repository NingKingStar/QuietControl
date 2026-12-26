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
    readonly string path=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,
        "order-"+Process.GetCurrentProcess().Id+".csv");
    readonly TextBox item,qty,price;
    readonly Label result;
    bool saved;

    internal OrderForm() {
        Text="订单录入测试";
        AutoScaleMode=AutoScaleMode.None;
        FormBorderStyle=FormBorderStyle.FixedSingle;
        MaximizeBox=false;
        StartPosition=FormStartPosition.CenterScreen;
        ClientSize=new Size(440,260);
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
            Bounds=new Rectangle(20,206,400,36), TextAlign=ContentAlignment.MiddleLeft };
        Controls.Add(result);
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
            Bounds=new Rectangle(x,154,120,38) };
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
