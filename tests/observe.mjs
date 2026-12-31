import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {createInterface} from 'node:readline';

const counters=['cpuMs','tracked','treeErrors','missedChildren','olderProcessSightings',
  'taskStarts','taskStartsTracked','uncertainTaskIds','samples','unavailable',
  'pointerChanges','clipboardChanges','foregroundChanges','focusChanges'];
const attribution=['fgSamples','focusSamples','fgEvents','focusEvents'];

// Short callers keep the historical timeout. Longer tests checkpoint at safe
// boundaries; there must be time to finish a round before the old probe exits.
export function probeBudget(rounds,idle=0){
  assert(Number.isInteger(rounds)&&rounds>0&&rounds<=1000);
  assert(Number.isInteger(idle)&&idle>=0&&idle<=130);
  return {timeoutSeconds:Math.min(3600,Math.max(300,60+10*rounds+idle))};
}
function startProbe(file,seconds,continued){
  const child=spawn(file,[String(seconds),String(process.pid)],{windowsHide:true});
  child.stderr.pipe(process.stderr);
  child.stdin.on('error',()=>{}); // EOF is diagnosed by the ordered reader below.
  const done=once(child,'close');
  // Spawn errors can arrive before the pending read is rejected.
  done.catch(()=>{});
  const input=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function read(phase){
    let timer;
    try{
      const line=await Promise.race([input.next(),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('observer response timed out: '+phase)),12000);
      })]);
      assert(!line.done,'observer disconnected before '+phase);
      const r=JSON.parse(line.value);
      assert.equal(r.phase,phase,'unexpected observer phase; coverage lost');
      return r;
    }finally{clearTimeout(timer);}
  }
  const ids=new Set(continued),starts=[...continued];
  let strict=continued.length>0,closed=false;
  const verify=(pids,{distinctStarts=false}={})=>{
    assert(pids.length && pids.every(p=>Number.isSafeInteger(p) && p>0));
    if(distinctStarts)strict=true;
    for(const pid of pids){
      if(distinctStarts || !ids.has(pid))starts.push(pid);
      ids.add(pid);
    }
  };
  const status=async()=>{
    child.stdin.write('status\n');
    return read('running');
  };
  return {
    ids,verify,status,read,continued:continued.length,started:performance.now(),
    async stop(){
      assert(!closed);
      closed=true;
      if(ids.size)child.stdin.write('verify '+starts.join(' ')+'\n');
      child.stdin.end();
      const report=await read('stopped');
      assert.equal((await done)[0],0);
      return {report,ids,starts,strict,continued:continued.length};
    },
    async abort(){
      child.stdin.end();
      if(child.exitCode===null && child.signalCode===null)child.kill();
      await done.catch(()=>{});
    }
  };
}
function verifySegment({report:r,ids,starts,strict}){
  assert(r.fgHook && r.focusHook && r.tracked>1);
  assert.equal(r.treeErrors,0,'process discovery unavailable');
  if(r.missedReasons)assert.equal(Object.values(r.missedReasons).reduce((a,b)=>a+b,0),
    r.missedChildren,'incomplete process discovery diagnostics');
  assert.equal(r.taskIds,ids.size,'task PID audit missing');
  if(strict){
    assert.equal(r.taskStarts,starts.length,'workflow launch audit missing');
    assert.equal(r.taskStartsTracked,starts.length,'not all workflow process lifetimes were observed');
  }
  for(const key of attribution){
    assert.equal(r[key].owned,0,'test process matched '+key);
    assert.equal(r[key].taskMatches,0,'workflow PID matched '+key);
  }
}
export function summarizeSegments(segments,elapsedMs){
  assert(segments.length>0);
  if(segments.length===1)return segments[0].report;
  const out=structuredClone(segments[0].report);
  const count=(a,b)=>a+b;
  const continued=segments.map(s=>s.continued).reduce(count,0);
  for(const key of counters)out[key]=segments.map(s=>s.report[key]).reduce(count,0);
  out.taskStarts-=continued;
  out.taskStartsTracked-=continued;
  out.taskIds=new Set(segments.flatMap(s=>[...s.ids])).size;
  // Count a persistent PID only once. Every handoff checks its own lifetimes.
  out.taskIdsTracked=out.taskIds;
  out.missedReasons={};
  for(const {report} of segments){
    assert.equal(report.taskIds,report.taskIdsTracked,'unverified PID in segment');
    for(const [reason,n] of Object.entries(report.missedReasons||{}))
      out.missedReasons[reason]=(out.missedReasons[reason]||0)+n;
  }
  for(const key of attribution)for(const field in out[key])
    out[key][field]=segments.map(s=>s.report[key][field]).reduce(count,0);
  out.elapsedMs=Math.round(elapsedMs);
  out.segments=segments.length;
  out.overlappingSamples=true;
  return out;
}

// Only the test runner's process tree is attributed. No keyboard or mouse
// hooks. A rotation always starts the next probe before retiring the old one.
export async function observe(probe,task,{timeoutSeconds=300,rotateSeconds}={}){
  assert(Number.isInteger(timeoutSeconds)&&timeoutSeconds>=1&&timeoutSeconds<=3600);
  const rotate=rotateSeconds??timeoutSeconds*0.75;
  assert(rotate>0&&rotate<timeoutSeconds);
  const dir=dirname(probe),segments=[];
  const begin=performance.now();
  let current=startProbe(probe,timeoutSeconds,[]);
  const status=async label=>{
    const snapshot=await current.status();
    if(label)console.log(label,JSON.stringify(snapshot));
    return snapshot;
  };
  const verify=(pids,options)=>current.verify(pids,options);
  async function finish(segment){
    let record;
    try{record=await segment.stop();}
    catch(err){await segment.abort();throw err;}
    segments.push(record);
    const file=segments.length===1&&!current?'focus.json':'focus-'+String(segments.length).padStart(3,'0')+'.json';
    writeFileSync(join(dir,file),JSON.stringify(record.report,null,2)+'\n');
    verifySegment(record);
  }
  async function checkpoint(pids){
    if(performance.now()-current.started<rotate*1000)return false;
    assert(new Set(pids).size===pids.length && pids.every(id=>current.ids.has(id)),
      'only live, previously verified tasks can span probes');
    const next=startProbe(probe,timeoutSeconds,pids);
    try{
      const ready=await next.read('ready');
      assert(ready.fgHook&&ready.focusHook,'new observer unavailable');
      // A reply from the old observer after the new one is ready proves
      // overlap. Any early exit is a coverage failure, never an automatic reset.
      await current.status();
    }catch(e){await next.abort();throw e;}
    const old=current;
    current=next;
    await finish(old);
    return true;
  }
  let report;
  try{
    const ready=await current.read('ready');
    assert(ready.fgHook&&ready.focusHook,'observer unavailable');
  }catch(e){await current.abort();throw e;}
  let taskFailure;
  try{await task(status,verify,checkpoint);}
  catch(error){taskFailure={error};}
  try{
    const last=current;
    current=null;
    await finish(last);
    report=summarizeSegments(segments,performance.now()-begin);
    writeFileSync(join(dir,'focus.json'),JSON.stringify(report,null,2)+'\n');
    console.log('focus',JSON.stringify(report));
    const unknownEvents=report.fgEvents.unknown+report.focusEvents.unknown;
    const unknownSamples=report.fgSamples.unknown+report.focusSamples.unknown;
    const untrackedTasks=report.taskIds-report.taskIdsTracked;
    if(report.missedChildren || report.unavailable || unknownEvents || unknownSamples || untrackedTasks)
      console.warn('Incomplete attribution',JSON.stringify({unknownEvents,unknownSamples,
        unavailable:report.unavailable,missedChildren:report.missedChildren,untrackedTasks}));
  }catch(error){
    if(taskFailure)throw new AggregateError([taskFailure.error,error],'Both the task and the observer failed');
    throw error;
  }
  if(taskFailure)throw taskFailure.error;
  // A locked desktop must never produce a pass or hide a task failure.
  assert(segments.every(s=>s.report.samples>0),'FOCUS_UNAVAILABLE: no interactive desktop samples');
}
