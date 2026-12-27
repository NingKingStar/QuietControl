using System;
using System.Collections.Generic;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;

// The live path carries only a window reference and fixed-size action metadata.
// No image pixels, command arguments, user text or window titles are sent.
internal sealed class WatchEntry {
    public string Task, Kind, Outcome, Mode;
    public int Sequence, Pid, X=-1, Y=-1, EndX=-1, EndY=-1;
    public DateTime Time;
    public IntPtr Window;
    public Guid DesktopId;
    public int Width,Height,Trail;
    public string Actions;
}

// A small directory of active isolated tasks in this Windows login. The
// selected viewer owns a small subscription. A consumer must independently
// verify the HWND, PID and non-input desktop before linking to DWM.
internal sealed class WatchBus : IDisposable {
    const int Capacity=32, Row=48, Header=96, DirectorySize=Header+Capacity*Row;
    const long Lease=TimeSpan.TicksPerMillisecond*2500;
    static readonly string[] Modes={"demo","charmap","pick","app"};
    static readonly string[] Kinds={"start","window","inspect","screenshot","type","click","drag","pause","resume","error","stop"};
    static readonly string[] Results={"直播中","等待应用窗口","已暂停","画面不可用","画面已中断"};
    readonly SecurityIdentifier user;
    readonly string prefix;
    readonly Mutex gate;
    readonly MemoryMappedFile journal;
    readonly MemoryMappedViewAccessor index;
    MemoryMappedFile subscription;
    MemoryMappedViewAccessor selected;
    string selection,offeredTask;
    long offeredEpoch,last;

    internal WatchBus() {
        using(var current=WindowsIdentity.GetCurrent()) user=current.User;
        Guid test;
        string suffix=Guid.TryParseExact(Environment.GetEnvironmentVariable("QUIETCONTROL_WATCH_TEST"),"N",out test)
            ? "."+test.ToString("N") : "";
        prefix=@"Local\QuietControl.Live.2."+user.Value+suffix+".";
        var acl=new MutexSecurity();
        acl.SetAccessRuleProtection(true,false);
        acl.AddAccessRule(new MutexAccessRule(user,MutexRights.FullControl,AccessControlType.Allow));
        bool created;
        try {
            gate=new Mutex(false,prefix+"lock",out created,acl);
            journal=Section("tasks",DirectorySize,true);
            index=journal.CreateViewAccessor(0,DirectorySize);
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

    static bool Fresh(long now,long tick) { return tick>0 && tick<=now && now-tick<Lease; }
    bool Matches(int pos,byte[] id) {
        return index.ReadInt64(pos)==BitConverter.ToInt64(id,0) &&
               index.ReadInt64(pos+8)==BitConverter.ToInt64(id,8);
    }

    internal void Announce(WatchEntry entry) {
        int mode=Array.IndexOf(Modes,entry.Mode);
        if(mode<0 || entry.Pid<=0) return;
        byte[] id=Guid.ParseExact(entry.Task,"N").ToByteArray();
        if(!Enter()) return;
        try {
            long now=DateTime.UtcNow.Ticks;
            int free=-1;
            for(int pos=Header;pos<DirectorySize;pos+=Row) {
                if(Matches(pos,id)) { free=pos; break; }
                if(free<0 && !Fresh(now,index.ReadInt64(pos+16))) free=pos;
            }
            if(free<0) return;
            index.Write(free+16,0L);
            index.WriteArray(free,id,0,id.Length);
            index.Write(free+24,entry.Time.ToUniversalTime().Ticks);
            index.Write(free+32,entry.Pid);
            index.Write(free+36,mode);
            index.Write(free+16,now);
        } finally { gate.ReleaseMutex(); }
    }

    internal void Retire(string task) {
        byte[] id=Guid.ParseExact(task,"N").ToByteArray();
        if(!Enter(100)) return;
        try {
            for(int pos=Header;pos<DirectorySize;pos+=Row)
                if(Matches(pos,id)) index.WriteArray(pos,new byte[Row],0,Row);
        } finally { gate.ReleaseMutex(); }
    }

    internal WatchEntry[] ReadTasks() {
        var list=new List<WatchEntry>();
        if(!Enter(50)) return list.ToArray();
        try {
            long now=DateTime.UtcNow.Ticks;
            var id=new byte[16];
            for(int pos=Header;pos<DirectorySize;pos+=Row) {
                if(!Fresh(now,index.ReadInt64(pos+16))) continue;
                int pid=index.ReadInt32(pos+32),mode=index.ReadInt32(pos+36);
                long ticks=index.ReadInt64(pos+24);
                if(pid<=0 || (uint)mode>=Modes.Length || ticks<0 || ticks>DateTime.MaxValue.Ticks) continue;
                index.ReadArray(pos,id,0,16);
                list.Add(new WatchEntry {Task=new Guid(id).ToString("N"),Pid=pid,Mode=Modes[mode],
                    Time=new DateTime(ticks,DateTimeKind.Utc).ToLocalTime()});
            }
        } finally { gate.ReleaseMutex(); }
        list.Sort((a,b)=>b.Time.CompareTo(a.Time));
        return list.ToArray();
    }

    // The epoch prevents a stale update from reaching a new
    // subscription after the last viewer closed or switched away.
    internal void Select(string task) {
        if(task==selection) return;
        Unsubscribe();
        if(task==null) return;
        string key=Guid.ParseExact(task,"N").ToString("N");
        if(!Enter(100)) return;
        try {
            subscription=Section(key,Header,true);
            selected=subscription.CreateViewAccessor(0,Header);
            if(selected.ReadInt64(0)==0)
                selected.Write(0,BitConverter.ToInt64(Guid.NewGuid().ToByteArray(),0));
            selection=key;
            Pulse();
        } catch { Unsubscribe(); throw; }
        finally { gate.ReleaseMutex(); }
    }

    void Pulse() {
        long now=DateTime.UtcNow.Ticks;
        selected.Write(8,now);
        index.Write(0,now);
    }

    internal bool WantsFrames(string task) {
        offeredTask=null;
        long now=DateTime.UtcNow.Ticks;
        if(!Fresh(now,index.ReadInt64(0))) return false;
        string key=Guid.ParseExact(task,"N").ToString("N");
        using(var live=Section(key,0,false)) {
            if(live==null) return false;
            using(var header=live.CreateViewAccessor(0,Header)) {
                if(!Fresh(DateTime.UtcNow.Ticks,header.ReadInt64(8))) return false;
                offeredEpoch=header.ReadInt64(0);
                offeredTask=key;
                return offeredEpoch!=0;
            }
        }
    }

    internal void Publish(WatchEntry entry) {
        if(offeredTask==null || offeredTask!=entry.Task) return;
        int kind=Array.IndexOf(Kinds,entry.Kind),state=Array.IndexOf(Results,entry.Outcome);
        int mode=Array.IndexOf(Modes,entry.Mode);
        if(mode<0 || state<0 || kind<0 || entry.Pid<=0) return;
        if(state==0 && (entry.Window==IntPtr.Zero || entry.Width<=0 || entry.Height<=0)) state=3;
        if(!Enter()) return;
        try {
            using(var live=Section(offeredTask,0,false)) {
                if(live==null) return;
                using(var dest=live.CreateViewAccessor(0,Header)) {
                    if(dest.ReadInt64(0)!=offeredEpoch || !Fresh(DateTime.UtcNow.Ticks,dest.ReadInt64(8))) return;
                    dest.Write(16,0L);
                    dest.Write(24,entry.Sequence);
                    dest.Write(28,entry.Pid);
                    dest.Write(32,mode);
                    dest.Write(36,kind);
                    dest.Write(40,state);
                    dest.Write(44,entry.X);
                    dest.Write(48,entry.Y);
                    dest.Write(52,entry.EndX);
                    dest.Write(56,entry.EndY);
                    dest.Write(60,entry.Trail);
                    dest.Write(64,state==0?entry.Window.ToInt64():0L);
                    dest.Write(72,state==0?entry.Width:0);
                    dest.Write(76,state==0?entry.Height:0);
                    dest.WriteArray(80,entry.DesktopId.ToByteArray(),0,16);
                    dest.Write(16,entry.Time.ToUniversalTime().Ticks);
                }
            }
        } finally { gate.ReleaseMutex(); }
    }

    internal WatchEntry ReadFrame() {
        if(selected==null || !Enter()) return null;
        try {
            Pulse();
            long ticks=selected.ReadInt64(16);
            if(!Fresh(DateTime.UtcNow.Ticks,ticks) || last==ticks) return null;
            int mode=selected.ReadInt32(32),kind=selected.ReadInt32(36),state=selected.ReadInt32(40);
            if((uint)mode>=Modes.Length || (uint)kind>=Kinds.Length || (uint)state>=Results.Length) return null;
            var entry=new WatchEntry {Task=selection,Mode=Modes[mode],Kind=Kinds[kind],Outcome=Results[state],
                Time=new DateTime(ticks,DateTimeKind.Utc).ToLocalTime(),Sequence=selected.ReadInt32(24),
                Pid=selected.ReadInt32(28),X=selected.ReadInt32(44),Y=selected.ReadInt32(48),
                EndX=selected.ReadInt32(52),EndY=selected.ReadInt32(56),Trail=selected.ReadInt32(60)};
            if(state==0) {
                entry.Window=new IntPtr(selected.ReadInt64(64));
                entry.Width=selected.ReadInt32(72);
                entry.Height=selected.ReadInt32(76);
                var desktop=new byte[16];
                selected.ReadArray(80,desktop,0,16);
                entry.DesktopId=new Guid(desktop);
                if(entry.Width<=0 || entry.Height<=0 || entry.Width>=32768 || entry.Height>=32768) return null;
                entry.Actions=Actions(entry.Trail);
            }
            last=ticks;
            return entry;
        } finally { gate.ReleaseMutex(); }
    }

    static string Actions(int trail) {
        var labels=new List<string>();
        for(int shift=28;shift>=0;shift-=4) {
            switch((trail>>shift)&15) {
                case 1: labels.Add("输入");break;
                case 2: labels.Add("点击");break;
                case 3: labels.Add("拖动");break;
            }
        }
        return String.Join(" → ",labels.ToArray());
    }

    void Unsubscribe() {
        if(selected!=null) selected.Dispose();
        if(subscription!=null) subscription.Dispose();
        selected=null;
        subscription=null;
        selection=null;
        last=0;
    }

    public void Dispose() {
        Unsubscribe();
        if(index!=null) index.Dispose();
        if(journal!=null) journal.Dispose();
        if(gate!=null) gate.Dispose();
    }
}
