using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
class Badge {
    static void Main(string[] args) {
        int[] sizes={16,24,32,48,64,128,256};
        using (var w=new BinaryWriter(File.Create(args[0]))) {
            w.Write((short)0); w.Write((short)1); w.Write((short)sizes.Length);
            int offset=6+sizes.Length*16;
            foreach(int size in sizes) {
                using(var b=new Bitmap(size,size))
                using(var g=Graphics.FromImage(b))
                using(var ms=new MemoryStream())
                using(var bg=new SolidBrush(Color.FromArgb(6,83,76)))
                using(var green=new SolidBrush(Color.FromArgb(133,244,197)))
                using(var mark=new Pen(Color.White,22))
                using(var p=new GraphicsPath()) {
                    g.SmoothingMode=SmoothingMode.AntiAlias;
                    g.ScaleTransform(size/256f,size/256f);
                    p.AddArc(6,6,102,102,180,90);p.AddArc(148,6,102,102,270,90);
                    p.AddArc(148,148,102,102,0,90);p.AddArc(6,148,102,102,90,90);p.CloseFigure();
                    g.FillPath(bg,p);
                    mark.LineJoin=LineJoin.Round;mark.StartCap=mark.EndCap=LineCap.Round;
                    g.DrawLines(mark,new Point[]{new Point(60,130),new Point(106,176),new Point(170,112)});
                    g.FillEllipse(green,177,62,36,36);
                    b.Save(ms,ImageFormat.Png);
                    w.Write((byte)size); w.Write((byte)size); w.Write((short)0);
                    w.Write((short)1); w.Write((short)32); w.Write((int)ms.Length); w.Write(offset);
                    long pos=w.BaseStream.Position;
                    w.Seek(offset,SeekOrigin.Begin);w.Write(ms.ToArray());offset+=(int)ms.Length;
                    w.Seek((int)pos,SeekOrigin.Begin);
                }
            }
        }
    }
}
