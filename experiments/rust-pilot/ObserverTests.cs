// Pure process-lifetime checks. Does not install hooks or read the desktop.
using System;
using Ancestry = FocusProbe.Ancestry;

internal static class ObserverTests {
    static void Check(Ancestry expected,long birth,long end,long from,long to) {
        var actual=FocusProbe.Lifetime(birth,end,from,to);
        if(actual!=expected) throw new InvalidOperationException("Unexpected lifetime classification: "+actual);
    }
    static int Main() {
        Check(Ancestry.Candidate,12,0,10,0);
        Check(Ancestry.Candidate,12,0,10,15);
        Check(Ancestry.Candidate,10,0,10,0);
        Check(Ancestry.Candidate,15,0,10,15);
        Check(Ancestry.PredatesParent,9,0,10,0);
        Check(Ancestry.PredatesParent,9,0,10,15);
        Check(Ancestry.Uncertain,9,11,10,0);
        Check(Ancestry.Uncertain,0,0,10,0);
        Check(Ancestry.Uncertain,12,0,0,0);
        Check(Ancestry.Uncertain,16,0,10,15);
        Check(Ancestry.Uncertain,9,0,10,8);
        var lives=new FocusProbe.Lifetimes();
        lives.Record(7,100);
        lives.Record(7,100);
        lives.Record(9,101);
        if(lives.Matched(7,2)!=1 || lives.Matched(8,1)!=0)
            throw new InvalidOperationException("Duplicate or unrelated start counted");
        lives.Record(7,102);
        if(lives.Matched(7,2)!=2 || lives.Matched(7,1)!=1 || lives.Matched(9,2)!=1)
            throw new InvalidOperationException("Reused PID not audited separately");
        Console.WriteLine("PASS observer lifetime checks");
        return 0;
    }
}
