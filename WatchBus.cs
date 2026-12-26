using System;
using System.Collections.Generic;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;

// Fixed fields only. No command arguments, typed text, titles, paths, exception
// messages or UIA values cross this boundary. Frames belong to the live viewer.
internal sealed class WatchEntry {
    public string Task, Kind, Outcome, Mode;
    public int Sequence, Pid, X=-1, Y=-1, EndX=-1, EndY=-1;
    public DateTime Time;
    public byte[] Frame;
}

// A pagefile-backed ring shared by the user's local Windows session. Writers
// keep the small index alive. Only a viewer keeps the image section alive.
// There is no input channel from the viewer to the controlled application.
internal sealed class WatchBus : IDisposable {
    internal const int MaxFrameBytes=1024*1024;
    const int Entries=160, Header=64, Row=80, Frames=16, Slot=MaxFrameBytes+16;
    const int Stamp=0, Count=8, FrameNo=12, Heartbeat=16, Cleared=24, ViewerEpoch=32;
    static readonly string[] Modes={"demo","charmap","pick"};
    static readonly string[] Kinds={"start","window","inspect","screenshot","type","click","drag","pause","resume","error","stop"};
    static readonly string[] Results={"已启动","已列出","已读取","已截图","仅控件","已发送","已核验","待核实","已暂停","已恢复","未完成","已结束"};
    readonly SecurityIdentifier user;
    readonly string prefix;
    readonly Mutex gate;
    readonly MemoryMappedFile journal, pictures;
    readonly MemoryMappedViewAccessor index, images;
    readonly Dictionary<long,byte[]> cache=new Dictionary<long,byte[]>();
    long last=-1;

    internal WatchBus(bool viewer) {
        using(var current=WindowsIdentity.GetCurrent()) user=current.User;
        Guid test;
        string suffix=Guid.TryParseExact(Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST"),"N",out test)
            ? "."+test.ToString("N") : "";
        prefix=@"Local\QuietControl.Watch.1."+user.Value+suffix+".";
        var acl=new MutexSecurity();
        acl.SetAccessRuleProtection(true,false);
        acl.AddAccessRule(new MutexAccessRule(user,MutexRights.FullControl,AccessControlType.Allow));
        bool created;
        try {
            gate=new Mutex(false,prefix+"lock",out created,acl);
            journal=Section("events",Header+Entries*Row,true);
            index=journal.CreateViewAccessor(0,Header+Entries*Row);
            if(viewer) {
                if(!Enter(500)) throw new TimeoutException("操作记录正忙，请稍后再试。");
                try {
                    pictures=Section("images",0,false);
                    if(pictures==null) {
                        pictures=Section("images",Frames*Slot,true);
                        index.Write(ViewerEpoch,index.ReadInt64(ViewerEpoch)+1);
                    }
                    images=pictures.CreateViewAccessor(0,Frames*Slot);
                    index.Write(Heartbeat,DateTime.UtcNow.Ticks);
                } finally { gate.ReleaseMutex(); }
            }
        } catch { Dispose(); throw; }
    }

    MemoryMappedFile Section(string label,long bytes,bool create) {
        string name=prefix+label;
        var rights=MemoryMappedFileRights.ReadWrite|MemoryMappedFileRights.ReadPermissions;
        MemoryMappedFile file;
        try { file=MemoryMappedFile.OpenExisting(name,rights); }
        catch(FileNotFoundException) {
            if(!create) return null;
            var security=new MemoryMappedFileSecurity();
            security.SetOwner(user);
            security.SetAccessRuleProtection(true,false);
            security.AddAccessRule(new AccessRule<MemoryMappedFileRights>(user,
                MemoryMappedFileRights.FullControl,AccessControlType.Allow));
            try { return MemoryMappedFile.CreateNew(name,bytes,MemoryMappedFileAccess.ReadWrite,
                MemoryMappedFileOptions.None,security,HandleInheritability.None); }
            catch(IOException) { file=MemoryMappedFile.OpenExisting(name,rights); }
        }
        try {
            if(!user.Equals(file.GetAccessControl().GetOwner(typeof(SecurityIdentifier))))
                throw new UnauthorizedAccessException("Unexpected local viewer owner.");
            return file;
        } catch { file.Dispose(); throw; }
    }

    bool Enter(int milliseconds=12) {
        try { return gate.WaitOne(milliseconds); }
        catch(AbandonedMutexException) { return true; }
    }

    internal void Publish(WatchEntry entry,Func<byte[]> capture) {
        int mode=Array.IndexOf(Modes,entry.Mode),kind=Array.IndexOf(Kinds,entry.Kind),result=Array.IndexOf(Results,entry.Outcome);
        if(mode<0 || kind<0 || result<0) return;
        var task=new Guid(entry.Task).ToByteArray();
        // Never render unless a viewer is still present. Capture outside the
        // lock. An active viewer may disappear or clear its history mid-draw.
        byte[] data=null;
        long cleared=index.ReadInt64(Cleared),epoch=index.ReadInt64(ViewerEpoch);
        long age=DateTime.UtcNow.Ticks-index.ReadInt64(Heartbeat);
        if(capture!=null && age>=0 && age<TimeSpan.TicksPerSecond*4) {
            // Do not hold the last image mapping open while rendering.
            bool watching;
            using(var live=Section("images",0,false)) watching=live!=null;
            if(watching) try { data=capture(); } catch(Exception) { data=null; }
        }
        if(!Enter()) return;
        try {
            if(cleared!=index.ReadInt64(Cleared)) return;
            bool save=data!=null && data.Length>0 && data.Length<=MaxFrameBytes && epoch==index.ReadInt64(ViewerEpoch);
            using(var live=save?Section("images",0,false):null) {
                long id=checked(index.ReadInt64(Stamp)+1);
                int at=Header+(int)(id%Entries)*Row;
                int frame=-1;
                if(live!=null) {
                    int slot=index.ReadInt32(FrameNo)%Frames;
                    using(var dest=live.CreateViewAccessor(slot*Slot,Slot)) {
                        dest.Write(0,0L);
                        dest.WriteArray(16,data,0,data.Length);
                        dest.Write(8,data.Length);
                        dest.Write(12,Math.Max(dest.ReadInt32(12),data.Length));
                        dest.Write(0,id);
                    }
                    frame=slot;
                    index.Write(FrameNo,(slot+1)%Frames);
                }
                index.Write(at,0L);
                index.Write(at+8,entry.Time.ToUniversalTime().Ticks);
                index.WriteArray(at+16,task,0,task.Length);
                index.Write(at+32,entry.Sequence);
                index.Write(at+36,entry.Pid);
                index.Write(at+40,mode);
                index.Write(at+44,kind);
                index.Write(at+48,result);
                index.Write(at+52,entry.X);
                index.Write(at+56,entry.Y);
                index.Write(at+60,entry.EndX);
                index.Write(at+64,entry.EndY);
                index.Write(at+68,frame);
                index.Write(at,id);
                index.Write(Count,Math.Min(Entries,index.ReadInt32(Count)+1));
                index.Write(Stamp,id);
            }
        } finally { gate.ReleaseMutex(); }
    }

    internal WatchEntry[] Read() {
        if(images==null) throw new InvalidOperationException();
        index.Write(Heartbeat,DateTime.UtcNow.Ticks);
        if(last==index.ReadInt64(Stamp) || !Enter()) return null;
        try {
            var list=new List<WatchEntry>();
            long end=index.ReadInt64(Stamp);
            int count=Math.Min(Entries,index.ReadInt32(Count));
            var keep=new Dictionary<long,byte[]>();
            for(int i=count-1;i>=0;i--) {
                long id=end-i;
                if(id<=0) continue;
                int at=Header+(int)(id%Entries)*Row;
                if(index.ReadInt64(at)!=id) continue;
                int m=index.ReadInt32(at+40),k=index.ReadInt32(at+44),r=index.ReadInt32(at+48);
                if((uint)m>=Modes.Length || (uint)k>=Kinds.Length || (uint)r>=Results.Length) continue;
                long ticks=index.ReadInt64(at+8);
                if(ticks<0 || ticks>DateTime.MaxValue.Ticks) continue;
                var task=new byte[16];
                index.ReadArray(at+16,task,0,16);
                var entry=new WatchEntry {
                    Time=new DateTime(ticks,DateTimeKind.Utc).ToLocalTime(),Task=new Guid(task).ToString("N"),
                    Sequence=index.ReadInt32(at+32),Pid=index.ReadInt32(at+36),Mode=Modes[m],Kind=Kinds[k],Outcome=Results[r],
                    X=index.ReadInt32(at+52),Y=index.ReadInt32(at+56),EndX=index.ReadInt32(at+60),EndY=index.ReadInt32(at+64)
                };
                int slot=index.ReadInt32(at+68);
                if((uint)slot<Frames && images.ReadInt64(slot*Slot)==id) {
                    int len=images.ReadInt32(slot*Slot+8);
                    if(len>0 && len<=MaxFrameBytes) {
                        if(!cache.TryGetValue(id,out entry.Frame)) {
                            entry.Frame=new byte[len];
                            images.ReadArray(slot*Slot+16,entry.Frame,0,len);
                        }
                        keep[id]=entry.Frame;
                    }
                }
                list.Add(entry);
            }
            cache.Clear();
            foreach(var item in keep) cache[item.Key]=item.Value;
            last=end;
            return list.ToArray();
        } finally { gate.ReleaseMutex(); }
    }

    internal void Clear() {
        if(images==null || !Enter(500)) return;
        try {
            index.Write(Cleared,index.ReadInt64(Cleared)+1);
            index.Write(FrameNo,0);
            index.Write(Count,0);
            index.Write(Stamp,checked(index.ReadInt64(Stamp)+1));
            index.WriteArray(Header,new byte[Entries*Row],0,Entries*Row);
            var zero=new byte[65536];
            for(int i=0;i<Frames;i++) {
                int offset=i*Slot;
                // Include bytes left behind by a longer, overwritten frame.
                int length=Math.Min(MaxFrameBytes,images.ReadInt32(offset+12));
                images.Write(offset,0L);
                images.Write(offset+8,0L);
                for(int j=0;j<length;j+=zero.Length)
                    images.WriteArray(offset+16+j,zero,0,Math.Min(length-j,zero.Length));
            }
            cache.Clear();
        } finally { gate.ReleaseMutex(); }
    }

    public void Dispose() {
        cache.Clear();
        if(images!=null) images.Dispose();
        if(pictures!=null) pictures.Dispose();
        if(index!=null) index.Dispose();
        if(journal!=null) journal.Dispose();
        if(gate!=null) gate.Dispose();
    }
}
