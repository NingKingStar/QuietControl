using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

internal static class ChildSurface {
    internal static int Run() {
        Application.EnableVisualStyles();
        using(var surface=new Surface()) Application.Run(surface);
        return 0;
    }

    sealed class Surface : Form {
        const int StartX=120, EndX=475, TrackY=285;
        static readonly Color Ink=Color.FromArgb(26,43,68);
        static readonly Color Accent=Color.FromArgb(24,101,199);
        static readonly Color Success=Color.FromArgb(11,121,82);
        readonly TextBox input;
        readonly Label countLabel, result;
        int count, handleX=StartX;
        bool dragging, dragged;

        internal Surface() {
            Text="QuietControl · 子会话实测";
            AutoScaleMode=AutoScaleMode.None;
            FormBorderStyle=FormBorderStyle.FixedSingle;
            MaximizeBox=false;
            StartPosition=FormStartPosition.CenterScreen;
            ClientSize=new Size(640,400);
            DoubleBuffered=true;
            BackColor=Color.FromArgb(245,248,252);
            ForeColor=Ink;
            Font=new Font("Microsoft YaHei UI",15,FontStyle.Regular,GraphicsUnit.Pixel);

            AddLabel("独立输入验证",36,16,320,32);
            result=AddLabel("等待操作",420,16,184,32);
            result.Name="result";
            result.TextAlign=ContentAlignment.MiddleRight;

            // The test clicks client points (150,80) and (150,155).
            input=new TextBox { Name="input", AccessibleName="验证文本",
                Bounds=new Rectangle(36,68,228,28) };
            input.TextChanged+=(s,e)=>UpdateResult();
            Controls.Add(input);
            AddLabel("输入 QuietControl 42",300,62,300,38);

            var button=new Button { Name="counter", Text="计数加一", FlatStyle=FlatStyle.System,
                Bounds=new Rectangle(36,134,228,42) };
            countLabel=AddLabel("已点击 0 次，请点击一次",300,134,310,42);
            button.Click+=(s,e)=>{
                countLabel.Text="已点击 "+(++count)+" 次";
                UpdateResult();
            };
            Controls.Add(button);
            AddLabel("按住左侧圆点，拖到右侧圆环后松开",36,205,568,32);
        }

        Label AddLabel(string text,int x,int y,int width,int height) {
            var label=new Label { Text=text, FlatStyle=FlatStyle.System, AutoSize=false,
                Bounds=new Rectangle(x,y,width,height), TextAlign=ContentAlignment.MiddleLeft };
            Controls.Add(label);
            return label;
        }

        void UpdateResult() {
            bool pass=input.Text=="QuietControl 42" && count==1 && dragged;
            result.ForeColor=pass ? Success : Ink;
            result.Text=pass ? "PASS" : "等待操作";
        }

        // The track and handle are pixels on the form, without a UIA control or pattern.
        protected override void OnPaint(PaintEventArgs e) {
            base.OnPaint(e);
            var g=e.Graphics;
            g.SmoothingMode=SmoothingMode.AntiAlias;
            Color color=dragged ? Success : Accent;
            using(var track=new Pen(Color.FromArgb(210,222,238),8))
            using(var progress=new Pen(color,8))
            using(var ring=new Pen(color,3))
            using(var handle=new SolidBrush(color)) {
                g.DrawLine(track,StartX,TrackY,EndX,TrackY);
                g.DrawLine(progress,StartX,TrackY,handleX,TrackY);
                g.DrawEllipse(ring,EndX-26,TrackY-26,52,52);
                g.FillEllipse(handle,handleX-19,TrackY-19,38,38);
                g.FillEllipse(Brushes.White,handleX-5,TrackY-5,10,10);
            }
            TextRenderer.DrawText(g,dragged ? "拖动成功" : "等待拖动",Font,
                new Rectangle(36,332,568,32),color,TextFormatFlags.HorizontalCenter);
        }

        protected override void OnMouseDown(MouseEventArgs e) {
            base.OnMouseDown(e);
            if(dragged || e.Button!=MouseButtons.Left ||
               Math.Abs(e.X-StartX)>20 || Math.Abs(e.Y-TrackY)>20) return;
            dragging=true;
            Capture=true;
        }

        protected override void OnMouseMove(MouseEventArgs e) {
            base.OnMouseMove(e);
            if(!dragging) return;
            handleX=Math.Max(StartX,Math.Min(EndX,e.X));
            Invalidate();
        }

        protected override void OnMouseUp(MouseEventArgs e) {
            base.OnMouseUp(e);
            if(!dragging || e.Button!=MouseButtons.Left) return;
            dragging=false;
            Capture=false;
            dragged=Math.Abs(e.X-EndX)<=26 && Math.Abs(e.Y-TrackY)<=26;
            handleX=dragged ? EndX : StartX;
            UpdateResult();
            Invalidate();
        }

        protected override void OnMouseCaptureChanged(EventArgs e) {
            base.OnMouseCaptureChanged(e);
            if(dragging && !Capture) {
                dragging=false;
                handleX=StartX;
                Invalidate();
            }
        }
    }
}
