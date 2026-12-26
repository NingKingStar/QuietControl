using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;

// A test-only stock count. The quantity is changed in the DataGridView's
// built-in editor, not in a separate form or through a test API.
internal sealed class GridForm : Form {
    static readonly CultureInfo Invariant=CultureInfo.InvariantCulture;
    readonly TextBox filter=new TextBox { Name="filter",AccessibleName="品名筛选" };
    readonly DataGridView table=new DataGridView {
        Name="stock",AccessibleName="库存盘点",RowHeadersVisible=false,
        AllowUserToAddRows=false,AllowUserToDeleteRows=false,AllowUserToResizeRows=false,
        MultiSelect=false,EditMode=DataGridViewEditMode.EditOnEnter,
        SelectionMode=DataGridViewSelectionMode.CellSelect,
        ClipboardCopyMode=DataGridViewClipboardCopyMode.Disable
    };
    readonly Label summary=new Label { Name="summary",FlatStyle=FlatStyle.System };
    readonly string path=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,
        "stock-"+Process.GetCurrentProcess().Id+".csv");

    internal GridForm() {
        Text="库存盘点";
        AutoScaleMode=AutoScaleMode.None;
        ClientSize=new Size(620,385);
        Font=new Font("Microsoft YaHei UI",15,FontStyle.Regular,GraphicsUnit.Pixel);
        filter.SetBounds(18,16,248,32);
        var search=new Button {Name="search",Text="筛选",FlatStyle=FlatStyle.System};
        search.SetBounds(275,14,100,34);
        var export=new Button {Name="export",Text="导出筛选结果",FlatStyle=FlatStyle.System};
        export.SetBounds(448,14,154,34);
        table.SetBounds(18,64,584,250);
        summary.SetBounds(18,335,584,40);
        Controls.AddRange(new Control[]{filter,search,export,table,summary});
        table.RowTemplate.Height=32;
        table.ColumnHeadersHeight=32;
        table.Columns.Add("sku","货号");
        table.Columns.Add("product","品名");
        table.Columns.Add("price","单价");
        table.Columns.Add("quantity","盘点数量");
        foreach(DataGridViewColumn c in table.Columns) {
            c.Width=c.Index==1?202:120;
            c.ReadOnly=c.Index!=3;
            c.SortMode=DataGridViewColumnSortMode.NotSortable;
        }
        table.Rows.Add("B-10","记事本", "7.50","12");
        table.Rows.Add("A-12","线缆 1m","11.90","14");
        table.Rows.Add("C-45","标签纸","4.30","33");
        table.Rows.Add("A-16","线缆 2m","18.75","5");
        table.Rows.Add("B-32","文件夹","6.20","9");
        table.Rows.Add("A-21","线缆 3m","23.30","18");
        search.Click+=(s,e)=>{
            table.CurrentCell=null;
            foreach(DataGridViewRow row in table.Rows)
                row.Visible=((string)row.Cells[1].Value).Contains(filter.Text.Trim());
            Summarize(false);
        };
        export.Click+=(s,e)=>Summarize(true);
        Summarize(false);
    }

    void Summarize(bool export) {
        table.EndEdit();
        var csv=new StringBuilder("货号,品名,单价,盘点数量\r\n");
        int count=0,units=0;
        decimal total=0;
        foreach(DataGridViewRow row in table.Rows) {
            if(!row.Visible) continue;
            var cells=row.Cells;
            int qty;
            if(!int.TryParse(Convert.ToString(cells[3].Value),NumberStyles.None,Invariant,out qty) || qty>9999) {
                summary.Text="请核对数量 "+cells[0].Value;
                return;
            }
            count++;
            units+=qty;
            total+=decimal.Parse((string)cells[2].Value,Invariant)*qty;
            csv.AppendFormat(Invariant,"{0},{1},{2},{3}\r\n",cells[0].Value,cells[1].Value,cells[2].Value,qty);
        }
        if(export) {
            try {
                using(var stream=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                using(var writer=new StreamWriter(stream,new UTF8Encoding(false))) writer.Write(csv);
            } catch(IOException) { summary.Text="导出失败"; return; }
        }
        summary.Text=(export?"已导出 ":"共 ")+string.Format(Invariant,"{0} 项，{1} 件，{2:F2} 元",count,units,total);
    }
}
