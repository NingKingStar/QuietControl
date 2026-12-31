// Runs without installed software, interactive access, network or elevation.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {crc32,deflateSync} from 'node:zlib';
import {mkdtempSync,readFileSync,rmdirSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {roundText,verifyProjectImage} from './form-image.mjs';
import {assess,processSummary} from './endurance-metrics.mjs';
import {journal,verdict,classify,coverage} from './release-report.mjs';
import {probeBudget,summarizeSegments} from '../../tests/observe.mjs';
import {verifyOwner} from './project-process.mjs';
import {privateSamples} from './duel-sampler.mjs';

test('working set samples use one PID map, with a checked fallback', {skip:process.platform!=='win32'},()=>{
    const script=privateSamples+String.raw`
$ErrorActionPreference='Stop'
$fallback=$false
function Get-CimInstance {
    param($ClassName,$Filter)
    if(!$fallback -or $Filter -ne 'IDProcess=10 OR IDProcess=20'){throw 'unexpected query'}
    return $rows
}
$rows=@([pscustomobject]@{IDProcess=10;WorkingSetPrivate=100},[pscustomobject]@{IDProcess=20;WorkingSetPrivate=300})
$snap=@{'ID Process'=@{a=[pscustomobject]@{InstanceName='second';RawValue=20};b=[pscustomobject]@{InstanceName='first';RawValue=10}}
        'Working Set - Private'=@{first=@{RawValue=100};second=@{RawValue=300}}}
$perf=New-Object PSObject
$perf | Add-Member ScriptMethod ReadCategory {return $snap}
function Check-Samples {
    $a=Read-PrivateSamples @(10,20)
    if(($a|Where-Object IDProcess -eq 10).WorkingSetPrivate -ne 100 -or
       ($a|Where-Object IDProcess -eq 20).WorkingSetPrivate -ne 300){throw 'counter mismatch'}
}
function Reject-Samples([int[]]$ids){
    try{$null=Read-PrivateSamples $ids}catch{return}
    throw 'invalid counter accepted'
}
Check-Samples
Reject-Samples @(10,10)
Reject-Samples @(10,0)
Reject-Samples @(30)
$snap['ID Process'].b.RawValue=20
Reject-Samples @(10,20)
$snap=$null
$fallback=$true
Check-Samples
$rows[0].WorkingSetPrivate=0
Reject-Samples @(10,20)
'PASS private working set'
`;
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>k.toLowerCase()!=='psmodulepath'));
    const result=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
        ['-NoProfile','-NonInteractive','-Command',script],{timeout:15000,windowsHide:true,encoding:'utf8',env});
    assert.equal(result.status,0,result.stderr||result.error?.message);
    assert.match(result.stdout,/PASS private working set/);
});

test('a joint process query still checks the entire parent chain and sole control worker',
    {skip:process.platform!=='win32'},()=>{
    const script=verifyOwner+String.raw`
$ErrorActionPreference='Stop'
function Get-CimInstance {throw 'Unexpected second query'}
$s=[pscustomobject]@{ProcessId=31;CreationDate=1;ExecutablePath='C:\fixture\audit.exe'}
$a=[pscustomobject]@{ProcessId=35;ParentProcessId=32;CreationDate=3}
$o=[pscustomobject]@{ProcessId=32;ParentProcessId=31;CreationDate=2;ExecutablePath=$s.ExecutablePath;CommandLine=('"'+$s.ExecutablePath+'" --project-session')}
if((Get-VerifiedOwner $s $a $true @($s,$a,$o)).ProcessId -ne 32){throw 'parent mismatch'}
foreach($kind in 'missing','duplicate','wrong-command','wrong-path','wrong-parent','earlier','later'){
  $b=$o.PSObject.Copy()
  $set=@($s,$a,$b)
  switch($kind){
     'missing' {$set=@($a,$s)}
     'duplicate' {$set+=@($o)}
     'wrong-command' {$b.CommandLine+=' --other'}
     'wrong-path' {$b.ExecutablePath+='-fake'}
     'wrong-parent' {$b.ParentProcessId=44}
     'earlier' {$b.CreationDate=0}
     'later' {$b.CreationDate=4}
  }
  $threw=$false
  try {$null=Get-VerifiedOwner $s $a $true $set} catch {
     if($_.Exception.Message -notin 'Missing or ambiguous project session','Unexpected project session process','Unexpected application owner'){throw}
     $threw=$true
  }
  if(!$threw){throw "missed $kind"}
}
if((Get-VerifiedOwner $s ([pscustomobject]@{ProcessId=60;ParentProcessId=31;CreationDate=3}) $false).ProcessId -ne 31){throw 'wrong local owner'}
$control=[pscustomobject]@{ProcessId=36;ParentProcessId=32;ExecutablePath=$s.ExecutablePath;
 CommandLine=('"'+$s.ExecutablePath+'" --project-uia');CreationDate=4}
function Get-Process {throw 'Unexpected process access'}
foreach($kind in 'missing','duplicate','wrong-parent','wrong-mode','earlier'){
  $b=$control.PSObject.Copy()
  $set=@($s,$a,$o,$b)
  switch($kind){
    'missing' {$set=@($s,$a,$o)}
    'duplicate' {$set+=@($b)}
    'wrong-parent' {$b.ParentProcessId=30}
    'wrong-mode' {$b.CommandLine=$o.CommandLine}
    'earlier' {$b.CreationDate=2}
  }
  $rejected=$false
  try {$null=Get-VerifiedControlWorker $o $a $s.ExecutablePath $set} catch {
    if($_.Exception.Message -ne 'Unexpected UIA process'){throw}
    $rejected=$true
  }
  if(!$rejected){throw "UIA verification missed $kind"}
}
'PASS owner identity and 12 rejection cases'
`;
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>k.toLowerCase()!=='psmodulepath'));
    const result=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
        ['-NoProfile','-NonInteractive','-Command',script],{timeout:15000,windowsHide:true,encoding:'utf8',env});
    assert.equal(result.status,0,result.stderr||result.error?.message);
    assert.match(result.stdout,/PASS owner identity and 12 rejection cases/);
});

function chunk(name,buf){
    const part=Buffer.alloc(12+buf.length);
    part.writeUInt32BE(buf.length);
    part.write(name,4,'ascii');
    buf.copy(part,8);
    part.writeUInt32BE(crc32(part.subarray(4,-4)),8+buf.length);
    return part;
}
function mockFrame(n,alpha=255,width=600){
    const header=Buffer.from('00000258000000f00806000000','hex');
    header.writeUInt32BE(width);
    const stride=width*4+1;
    const data=Buffer.alloc(stride*240,255);
    for(let y=0;y<240;y++){
        data[stride*y]=0;
        for(let x=0;x<width;x++)data[stride*y+x*4+4]=alpha;
    }
    if(n){
        for(const [i,g] of [...roundText(n).split(' ')[0]].entries()){
            for(let y=69;y<84;y++)for(let x=13+i*9;x<13+i*9+(g==='1'?2:7);x++){
                const offset=stride*y+1+x*4;
                data.fill(0,offset,offset+3);
            }
        }
    }
    return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
        chunk('IDAT',deflateSync(data)),chunk('IEND',Buffer.alloc(0))]);
}
test('full pixel marker distinguishes fresh, blank, transparent and stale screens',()=>{
    for(const n of [1,2,63,480,1000]){
        const png=mockFrame(n);
        verifyProjectImage(png,n);
        assert.throws(()=>verifyProjectImage(png,n+1),/stale round marker/);
    }
    assert.throws(()=>verifyProjectImage(mockFrame(0),1));
    assert.throws(()=>verifyProjectImage(mockFrame(0),null));
    assert.throws(()=>verifyProjectImage(mockFrame(1,0),1));
});
test('rounded edge needs exact independent client evidence and a fresh marker',()=>{
    const png=mockFrame(29,255,601);
    verifyProjectImage(png,29,[601,240]);
    assert.throws(()=>verifyProjectImage(png,29));
    assert.throws(()=>verifyProjectImage(png,29,[600,240]));
    assert.throws(()=>verifyProjectImage(png,28,[601,240]),/stale round marker/);
    assert.throws(()=>verifyProjectImage(mockFrame(29,255,602),29,[602,240]));
    assert.throws(()=>verifyProjectImage(png,29,[601,240.5]));
});
test('cut off IEND, tail bytes and corrupt data are rejected',()=>{
    const png=mockFrame(8);
    assert.throws(()=>verifyProjectImage(png.subarray(0,-12),8),/IEND/);
    assert.throws(()=>verifyProjectImage(Buffer.concat([png,Buffer.from([0])]),8));
    png[53]^=1;
    assert.throws(()=>verifyProjectImage(png,8),/CRC/);
});
const meta={sha256:'A'.repeat(64),archiveSha256:'A'.repeat(64)},expected=['one','two'];
function scratch(t){
    const dir=mkdtempSync(join(tmpdir(),'qc-report-'));
    const file=join(dir,'results.json');
    t.after(()=>{unlinkSync(file);rmdirSync(dir);});
    return file;
}
test('only the planned, complete and pinned report can pass',t=>{
    const file=scratch(t);
    const j=journal(file,meta,expected);
    const read=()=>JSON.parse(readFileSync(file,'utf8'));
    assert.equal(verdict(read(),expected),'INCOMPLETE');
    j.record('one','PASS');
    assert.throws(()=>j.record('one','PASS'));
    assert.throws(()=>j.record('other','PASS'));
    j.record('two','PASS');
    assert.equal(verdict(read(),expected),'INCOMPLETE');
    assert.equal(j.finish(),0);
    assert.equal(verdict(read(),expected),'PASS');
    const bad=read();
    bad.archiveSha256='F'.repeat(64);
    assert.equal(verdict(bad,expected),'INCOMPLETE');
    assert.equal(verdict(read(),[...expected,'extra']),'INCOMPLETE');
    assert.equal(verdict({...read(),results:read().results.slice(1)},expected),'INCOMPLETE');
    assert.equal(verdict({...read(),results:read().results.reverse()},expected),'INCOMPLETE');
});
test('interrupted real child leaves a pending row, never a completed run',t=>{
    const file=scratch(t);
    const src="import {journal} from "+JSON.stringify(new URL('./release-report.mjs',import.meta.url).href)+
        ";const j=journal(process.argv[1],"+JSON.stringify(meta)+",['one','two']);"+
        "j.record('one','PASS');process.exit(73);";
    const child=spawnSync(process.execPath,['--input-type=module','-e',src,file],
        {timeout:5000,windowsHide:true,encoding:'utf8'});
    assert.equal(child.status,73,child.stderr);
    const saved=JSON.parse(readFileSync(file,'utf8'));
    assert.equal(saved.state,'RUNNING');
    assert.equal(saved.results[1].state,'PENDING');
    assert.equal(verdict(saved,expected),'INCOMPLETE');
});
test('preflight error, skip, timeout or missing fixture cannot pass',t=>{
    for(const outcome of ['abort','incomplete','missing','fail']){
        const report=journal(scratch(t),meta,expected);
        if(outcome==='abort'){assert.equal(report.finish(Error('hash')),1);continue;}
        if(outcome!=='missing')report.record('one',outcome==='fail'?'FAIL':'INCOMPLETE');
        report.record('two','PASS');
        assert.equal(report.finish(),outcome==='fail'?1:2);
    }
    const run={status:0,stdout:'',stderr:''};
    assert.equal(classify({...run,stdout:'SKIP missing fixture'},null,false)[0],'INCOMPLETE');
    const timeout=spawnSync(process.execPath,['-e','setTimeout(()=>{},5000)'],{windowsHide:true,timeout:250});
    assert.equal(classify(timeout,null,false)[0],'FAIL');
});
function sample(){
    const counter=total=>({total,other:total,noWindow:0,owned:0,taskMatches:0,unknown:0});
    return {phase:'stopped',fgHook:true,focusHook:true,tracked:3,unavailable:0,missedChildren:0,treeErrors:0,
        samples:10,uncertainTaskIds:0,taskIds:2,taskIdsTracked:2,taskStarts:2,taskStartsTracked:2,
        fgEvents:counter(0),focusEvents:counter(0),fgSamples:counter(10),focusSamples:counter(10),
        pointerChanges:0,foregroundChanges:0,focusChanges:0,clipboardChanges:0};
}
test('a locked session cannot hide unrelated errors, attribution gaps, or interference',()=>{
    const run={status:0,stdout:'',stderr:''};
    const locked={...sample(),samples:0,unavailable:4};
    assert.equal(coverage(sample()),'');
    for(const absent of [null,locked,{...sample(),uncertainTaskIds:1},{...sample(),pointerChanges:1},
        {...sample(),taskStartsTracked:1},{...sample(),missedChildren:1}])
        assert.equal(classify(run,absent)[0],'INCOMPLETE');
    assert.equal(classify({...run,status:1,stderr:'unexpected failure'},locked)[0],'FAIL');
    const missing={...run,status:1,stderr:'AssertionError [ERR_ASSERTION]: FOCUS_UNAVAILABLE: locked'};
    assert.equal(classify(missing,locked)[0],'INCOMPLETE');
    assert.equal(classify(missing,{...locked,focusEvents:{owned:1}})[0],'FAIL');
});
test('an incomplete pair of counters and an empty observation cannot pass',()=>{
    const parts=sample();
    delete parts.taskStarts;
    delete parts.taskStartsTracked;
    assert(coverage(parts));
    for(const damage of [
        r=>r.fgSamples.total=0,r=>r.samples++,r=>delete r.focusEvents.other,
        r=>r.fgHook='true',r=>r.taskIds=r.taskIdsTracked=0,r=>r.tracked=1,
        r=>r.focusSamples.noWindow=1,r=>r.focusSamples.other=8,
        r=>r.taskStarts=r.taskStartsTracked=0,r=>r.samples=1.5
    ]){
        const r=sample();damage(r);
        assert(coverage(r),damage.toString());
    }
    const failed=sample();
    failed.fgEvents.owned=1;
    delete failed.focusSamples;
    assert.equal(coverage(failed),'task affected the foreground');
});
test('probe budget and repeated PID audit across an overlap',()=>{
    assert.equal(probeBudget(12).timeoutSeconds,300);
    assert.equal(probeBudget(200,130).timeoutSeconds,2190);
    assert.equal(probeBudget(1000).timeoutSeconds,3600);
    assert.throws(()=>probeBudget(1001));
    const first={report:sample(),ids:new Set([1,2]),continued:0};
    const last={report:sample(),ids:new Set([1,2]),continued:1};
    const out=summarizeSegments([first,last],1234);
    assert.equal(out.taskStartsTracked,3);
    assert.equal(out.taskIds,2);
    assert.equal(out.elapsedMs,1234);
    assert.equal(out.segments,2);
    last.report.taskIdsTracked=1;
    assert.throws(()=>summarizeSegments([first,last],1234),/unverified PID/);
});

function longSamples(scenario){
    const cycles=480,intervalMs=60000,span=cycles*intervalMs;
    const start=new Date(0).toISOString(),workspace=scenario==='workspace';
    const sample=n=>({serviceStarted:start,handles:113,threads:2,privateMiB:1.5,commitMiB:2,
        cpuMs:n,cpuDeltaMs:1});
    const rows=Array.from({length:cycles},(_,i)=>({
        round:i+1,startedMs:i*intervalMs,finishedMs:i*intervalMs+900,clockSkewMs:0,
        pid:workspace?1:3+i%100,session:workspace?2:200+i,
        peer:workspace&&(i+1)%15===0?{pid:777,automation:{pid:778}}:0,
        ...sample(i+1),active:sample(i+1)
    }));
    const settled=workspace?[]:Array.from({length:13},(_,i)=>({
        idle:i+1,elapsedMs:span+(i+1)*10000,...sample(cycles+i+1)
    }));
    const args={scenario,cycles,intervalMs,settled,elapsedMs:span+(workspace?0:130000),startsTracked:workspace?67:961,
        companions:workspace?32:0,helpers:workspace?32:0};
    return {rows,args};
}
test('endurance covers two distinct 8h timelines, repeated PIDs and trailing idle',()=>{
    for(const scenario of ['workspace','restart']){
        const {rows,args}=longSamples(scenario);
        const valid=assess(rows,args);
        assert.equal(valid.hours.length,8);
        assert.deepEqual(valid.problems,[]);
        assert.deepEqual(valid.review,[]);
        assert.deepEqual(valid.growth,{handles:0,threads:0,commitMiB:0});
        for(const damage of [
            (r,a)=>a.elapsedMs=0,(r,a)=>a.startsTracked--,r=>r.splice(10,1),
            r=>r[120].round=120,r=>delete r[100].startedMs,r=>r[20].finishedMs+=60000,
            r=>r[27].clockSkewMs=-2100,r=>r[90].serviceStarted='different',r=>r[77].session=undefined,
            r=>r[21].cpuMs=-1,r=>delete r[0].active,r=>r[42].threads=NaN,
            ...(scenario==='workspace'?[r=>r[0].pid=11,r=>r[100].session=12,r=>delete r[14].peer.automation,
                r=>[r[0].peer,r[14].peer]=[r[14].peer,0]]:
                [(r,a)=>a.settled.pop(),(r,a)=>a.settled[12].elapsedMs-=20000,
                    (r,a)=>a.settled[0].serviceStarted='different'])
        ]){
            const c=structuredClone({rows,args});
            damage(c.rows,c.args);
            assert(assess(c.rows,c.args).problems.length>0,damage.toString());
        }
    }
});
test('endurance catches transient peaks and flags three rising hourly summaries',()=>{
    const {rows,args}=longSamples('workspace');
    rows[1].handles+=27; // initial warmup
    rows[39].threads+=4;
    assert.deepEqual(assess(rows,args).problems,[]);
    rows[40].handles+=7;
    assert(assess(rows,args).problems.includes('peak-handles'));
    rows[40].handles-=7;
    for(let i=60;i<rows.length;i++)rows[i].commitMiB+=i<120?0.1:0.2;
    const result=assess(rows,args);
    assert.deepEqual(result.problems,[]);
    assert.deepEqual(result.review.map(r=>[r.key,r.stat,r.endingHour]),
        [['commitMiB','median',3],['commitMiB','max',3]]);
});

test('process breakdown reconciles totals and counts PID reuse by creation time',()=>{
    for(const scenario of ['restart','workspace']){
        const restart=scenario==='restart';
        const rows=Array.from({length:8},(_,i)=>{
            const t=restart?i*60000:0;
            const controller={handles:118,threads:3,privateMiB:1,commitMiB:2,cpuMs:2*i};
            const workspace={handles:231,threads:6,privateMiB:3,commitMiB:4,cpuMs:restart?1:4*i};
            const active={controller,workspace,serviceCpuMs:controller.cpuMs,serviceStarted:new Date(0).toISOString(),
                workerStarted:new Date(t+1).toISOString(),appStarted:new Date(t+2).toISOString(),logonUiPresent:i===3};
            for(const key of Object.keys(controller))active[key]=controller[key]+workspace[key];
            return {round:i+1,pid:7,session:8,...active,active};
        });
        const summary=processSummary(rows,scenario);
        assert.equal(summary.lifetimes,restart?8:1);
        assert.equal(summary.controller.handles.last,118);
        assert.equal(summary.workspace.privateMiB.max,3);
        assert.deepEqual(summary.logonUiChanges,[4,5]);
        for(const mutate of [
            r=>r[1].active.controller.handles++,
            r=>r[1].active.workspace.cpuMs=NaN,
            r=>delete r[1].active.logonUiPresent,
            r=>r[1].active.workerStarted=restart?r[0].active.workerStarted:new Date(0).toISOString(),
            r=>r[1].active.appStarted=restart?r[0].active.appStarted:new Date(4000).toISOString()
        ]){
            const copy=structuredClone(rows);
            mutate(copy);
            assert.throws(()=>processSummary(copy,scenario));
        }
    }
});
