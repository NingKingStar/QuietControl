using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

// The hidden observer reports only the newest window metadata.
internal static class WatchProbe {
    static object Describe(WatchEntry entry) {
        if(entry==null) return null;
        return new {entry.Task,entry.Sequence,entry.Kind,entry.Mode,entry.Pid,
            time=entry.Time.ToString("o"),entry.Outcome,entry.X,entry.Y,entry.EndX,entry.EndY,
            source=entry.Window.ToInt64(),desktop=entry.DesktopId.ToString("N"),entry.Width,entry.Height,entry.Actions};
    }

    // Exercise races that cannot be timed deterministically over MCP.
    static void CheckTransport() {
        var task=Guid.NewGuid().ToString("N");
        var entry=new WatchEntry {Task=task,Mode="demo",Pid=System.Diagnostics.Process.GetCurrentProcess().Id,
            Kind="start",Outcome="直播中",Time=DateTime.Now.AddMilliseconds(-500),
            Window=new IntPtr(42),DesktopId=Guid.NewGuid(),Width=480,Height=270};
        if(typeof(WatchEntry).GetFields().Any(f=>f.FieldType==typeof(byte[])))
            throw new Exception("Image payload in viewer transport");
        using(var writer=new WatchBus())
        using(var viewer=new WatchBus()) {
            writer.Announce(entry);
            if(writer.WantsFrames(task)) throw new Exception("Unexpected subscription");
            viewer.Select(viewer.ReadTasks().Single().Task);
            if(!writer.WantsFrames(task)) throw new Exception("Subscription missing");
            viewer.Select(null);
            viewer.Select(task);
            writer.Publish(entry);
            if(viewer.ReadFrame()!=null) throw new Exception("Pending update reached new subscription");
            using(var second=new WatchBus()) {
                second.Select(task);
                for(int i=1;i<=4;i++) {
                    if(!writer.WantsFrames(task)) throw new Exception("Subscription lost");
                    entry.Sequence=i;
                    entry.Time=entry.Time.AddMilliseconds(5);
                    entry.Width=480+i;
                    writer.Publish(entry);
                }
                foreach(var reader in new[]{viewer,second}) {
                    var newest=reader.ReadFrame();
                    if(newest==null || newest.DesktopId!=entry.DesktopId || newest.Sequence!=4 || newest.Width!=484 ||
                        newest.Window!=entry.Window || reader.ReadFrame()!=null)
                        throw new Exception("Expected only the newest live window");
                }
            }
            if(!writer.WantsFrames(task)) throw new Exception("Closing one viewer detached the other");
            entry.Time=entry.Time.AddMilliseconds(5);
            entry.Outcome="已暂停";
            writer.Publish(entry);
            var paused=viewer.ReadFrame();
            if(paused==null || paused.Window!=IntPtr.Zero || paused.DesktopId!=Guid.Empty || paused.Outcome!="已暂停")
                throw new Exception("Paused task exposed a source window");
            viewer.Select(null);
            if(writer.WantsFrames(task)) throw new Exception("Subscription survived detach");
            writer.Retire(task);
            if(viewer.ReadTasks().Length!=0) throw new Exception("Retired task still listed");
        }
    }

    static int Main(string[] args) {
        Guid run;
        if(!Guid.TryParseExact(Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST"),"N",out run)
           || run==Guid.Empty) return 2;
        try {
            if(args.Length==0) return Observe();
            if(args.Length!=1 || args[0]!="--transport") return 2;
            CheckTransport();
            return 0;
        }
        catch(Exception e) { Console.Error.WriteLine(e);return 1; }
    }

    static int Observe() {
        var utf8=new UTF8Encoding(false);
        var json=new JavaScriptSerializer();
        using(var input=new StreamReader(Console.OpenStandardInput(),utf8))
        using(var output=new StreamWriter(Console.OpenStandardOutput(),utf8){AutoFlush=true})
        using(var bus=new WatchBus()) {
            WatchEntry pending=null;
            for(;;) {
                var read=input.ReadLineAsync();
                // Poll independently of Node, including while MCP executes a plan.
                while(!read.Wait(40)) pending=bus.ReadFrame()??pending;
                string command=read.Result;
                if(command==null) return 0;
                object result;
                if(command=="tasks") result=bus.ReadTasks().Select(Describe).ToArray();
                else if(command=="read") {
                    result=Describe(bus.ReadFrame()??pending);
                    pending=null;
                } else if(command=="detach" || command.StartsWith("select ",StringComparison.Ordinal)) {
                    string task=command=="detach"?null:command.Substring(7);
                    if(task!=null && !bus.ReadTasks().Any(t=>t.Task==task)) return 2;
                    bus.Select(task);
                    pending=null;
                    result=task;
                } else return 2;
                output.WriteLine(json.Serialize(result));
            }
        }
    }
}
