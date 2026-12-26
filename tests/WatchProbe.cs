using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

// Test-only observer. No forms or desktop handles, no screenshots on disk.
internal static class WatchProbe {
    static object Describe(WatchEntry entry) {
        var data=entry.Frame;
        int width=0,height=0;
        string digest=null;
        if(data!=null) {
            using(var stream=new MemoryStream(data,false))
            using(var image=Image.FromStream(stream,false,true))
            using(var hash=SHA256.Create()) {
                var format=entry.Kind=="screenshot" ? ImageFormat.Png : ImageFormat.Jpeg;
                if(image.RawFormat.Guid!=format.Guid) throw new InvalidDataException("Unexpected frame format");
                width=image.Width;
                height=image.Height;
                digest=Convert.ToBase64String(hash.ComputeHash(data));
            }
        }
        return new {entry.Task,entry.Sequence,entry.Kind,entry.Mode,entry.Pid,
            time=entry.Time.ToString("o"),entry.Outcome,entry.X,entry.Y,entry.EndX,entry.EndY,
            bytes=data==null?0:data.Length,width,height,digest};
    }

    // The service must not even invoke the renderer without a viewer.
    // A failed or oversized render must still leave the event readable.
    static void CheckRing() {
        var entry=new WatchEntry {Task=Guid.NewGuid().ToString("N"),Pid=1,Mode="demo",
            Kind="inspect",Outcome="已读取",Time=DateTime.Now};
        int captures=0;
        Func<byte[]> fail=()=>{captures++;throw new IOException();};
        using(var writer=new WatchBus(false)) {
            writer.Publish(entry,fail);
            if(captures!=0) throw new InvalidOperationException("Captured before open");
            using(var viewer=new WatchBus(true)) {
                entry.Sequence++;
                writer.Publish(entry,fail);
                entry.Sequence++;
                writer.Publish(entry,()=>new byte[1024*1024+1]);
                var initial=viewer.Read();
                if(captures!=1 || initial.Length!=3 || initial.Any(r=>r.Frame!=null))
                    throw new InvalidOperationException("Missing fallback metadata");
                // Use a unique byte marker instead of a real image for slot identity.
                for(int i=1;i<=180;i++) {
                    entry.Sequence=i;
                    writer.Publish(entry,()=>BitConverter.GetBytes(entry.Sequence));
                    if(i==16) viewer.Read(); // warm cache before all slots wrap
                }
                var rows=viewer.Read();
                if(rows.Length!=160 || viewer.Read()!=null)
                    throw new InvalidOperationException("Unexpected journal size or revision");
                for(int i=0;i<rows.Length;i++) {
                    var row=rows[i];
                    if(row.Sequence!=21+i || (row.Frame!=null)!=(i>=144) ||
                       (row.Frame!=null && BitConverter.ToInt32(row.Frame,0)!=row.Sequence))
                        throw new InvalidOperationException("Mismatched event and frame");
                }
                viewer.Clear();
                if(viewer.Read().Length!=0) throw new InvalidOperationException("Clear failed");
                writer.Publish(entry,()=>{ viewer.Clear(); return new byte[]{1}; });
                if(viewer.Read().Length!=0) throw new InvalidOperationException("Pending frame survived clear");
                using(var second=new WatchBus(true)) {
                    writer.Publish(entry,()=>new byte[]{3});
                    if(second.Read().Single().Frame[0]!=3 || viewer.Read().Single().Frame[0]!=3)
                        throw new InvalidOperationException("Concurrent readers disagree");
                    viewer.Clear();
                    if(second.Read().Length!=0) throw new InvalidOperationException("Stale reader after clear");
                }
            }
            var closing=new WatchBus(true);
            WatchBus reopened=null;
            try {
                writer.Publish(entry,()=>{
                    closing.Dispose();
                    reopened=new WatchBus(true);
                    return new byte[]{2};
                });
                if(reopened.Read().Single().Frame!=null)
                    throw new InvalidOperationException("Pending frame survived viewer restart");
            } finally { if(reopened!=null) reopened.Dispose(); }
            writer.Publish(entry,fail);
            if(captures!=1) throw new InvalidOperationException("Captured after close");
        }
    }

    static int Main(string[] args) {
        Guid run;
        if(!Guid.TryParseExact(Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST"),"N",out run)
           || run==Guid.Empty) return 2;
        try {
            if(args.Length==0) return Observe();
            if(args.Length!=1 || args[0]!="--ring") return 2;
            CheckRing();
            return 0;
        } catch(Exception e) { Console.Error.WriteLine(e);return 1; }
    }

    static int Observe() {
        var utf8=new UTF8Encoding(false);
        var json=new JavaScriptSerializer();
        using(var input=new StreamReader(Console.OpenStandardInput(),utf8))
        using(var output=new StreamWriter(Console.OpenStandardOutput(),utf8){AutoFlush=true})
        using(var bus=new WatchBus(true)) {
            var entries=new WatchEntry[0];
            for(;;) {
                var read=input.ReadLineAsync();
                // Keep the reader alive while the client waits for an MCP reply.
                while(!read.Wait(600)) entries=bus.Read()??entries;
                if(read.Result==null) return 0;
                if(read.Result=="clear") bus.Clear();
                else if(read.Result!="read") return 2;
                entries=bus.Read()??entries;
                output.WriteLine(json.Serialize(entries.Select(Describe).ToArray()));
            }
        }
    }
}
