// Counterbalance both A/B/B/A and B/A/A/B in a single sample. The private DWM destination
// has the live window's paint path. No image probes, no input desktop viewer.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {availableParallelism,cpus} from 'node:os';
import {laboratory,until} from './private-run.mjs';
import {createSampler} from './duel-sampler.mjs';

const {dir,approved,here,compile,run,exercise}=laboratory('watchbench');
// Sample machine time between phases only. This never enumerates windows,
// captures desktop contents or polls any individual user process.
function cpuTotals(){
  const host=cpus();
  assert(host.length>0);
  return host.reduce((sum,{times:t})=>({idle:sum.idle+t.idle,
    all:sum.all+t.idle+t.user+t.sys+t.nice+t.irq}),{idle:0,all:0});
}
function loadBetween(a,b){
  const elapsed=b.all-a.all;
  return elapsed>0?100*(1-(b.idle-a.idle)/elapsed):null;
}
assert.equal(process.argv.length,3,'node measure-view.mjs <host>');
const exe=join(approved,'LiveSurface.exe');
compile(exe,'winexe',['/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'],join(here,'ProjectForm.cs'));
const reports=[];
const ticks=24;
const order=[false,true,true,false,true,false,false,true];
for(const [index,watch] of order.entries()){
  let report;
  await exercise(watch?'--watch-bench':'',async({server,launch,stop,checked,call,metrics})=>{
    const s=await launch(exe);
    const sampler=createSampler(run,server,s.pid,exe,watch?'rust-view':'rust-project');
    try{
      const w=await until(async()=>{
        const rows=await call('list_windows');
        return rows.length===1 && rows[0].enabled && rows[0].pid===s.pid &&
          rows[0].title==='ProjectForm '+s.pid && rows[0].window;
      });
      const inspect=()=>call('inspect_window',{window:w});
      const initial=await inspect();
      assert(initial.items.some(i=>i.id==='image' && i.name===exe));
      const current=await until(async()=>{
        const state=await checked(exe);
        return !watch?state:state.viewer?.windows===1 && state;
      });
      assert(!watch || current.viewer.open);
      assert(!existsSync(join(dir,'viewer-'+server+'.jsonl')),'pixel test active');
      async function toggle(i){
        const start=performance.now();
        const page=await inspect();
        const readMs=performance.now()-start;
        const button=page.items.filter(item=>item.id==='toggle' && item.name==='Review');
        assert.equal(button.length,1);
        const [x,y]=button[0].xy;
        const reply=await call('desktop_click',{window:w,x,y,readback:true});
        assert(reply.dispatched && reply.page.rows.some(row=>row[3]==='status' && row[0]===(i%2===0?'Ready':'Draft')));
        return {ms:performance.now()-start,readMs};
      }
      await sampler.sample();
      for(let i=0;i<4;i++)await toggle(i);
      const warm=await sampler.sample();
      const beforeIdle=cpuTotals();
      const idleAt=performance.now();
      await wait(6000);
      const idle=await sampler.sample();
      const idleMs=performance.now()-idleAt;
      const before=metrics();
      const beforeAction=cpuTotals();
      const activeUtc=Date.now();
      const activeAt=performance.now();
      const latencies=[],readTimes=[];
      for(let i=0;i<ticks;i++){
        const step=await toggle(i);
        latencies.push(step.ms);
        readTimes.push(step.readMs);
      }
      const activeMs=performance.now()-activeAt;
      const afterAction=cpuTotals();
      const stats=metrics();
      const active=await sampler.sample();
      const done=await checked(exe);
      assert(!watch || done.viewer.open && done.viewer.windows===1);
      assert(!existsSync(join(dir,'viewer-'+server+'.jsonl')));
      assert.equal(stats.calls-before.calls,2*ticks);
      report={index,watch,server,app:s.pid,ticks,idleMs,activeUtc,activeMs,readTimes,
        machineIdlePhasePct:loadBetween(beforeIdle,beforeAction),
        machineActionPhasePct:loadBetween(beforeAction,afterAction),wireBytes:stats.bytes-before.bytes,
        idleCpuMs:idle.cpuMs-warm.cpuMs,idlePrivateMiB:idle.privateMiB,
        activeCpuMs:active.cpuMs-idle.cpuMs,activePrivateMiB:active.privateMiB,latencies};
    } finally {
      await sampler.close();
    }
    await stop();
  });
  const focus=JSON.parse(readFileSync(join(dir,'focus.json'),'utf8'));
  for(const key of ['fgSamples','focusSamples','fgEvents','focusEvents']) assert.equal(focus[key].unknown,0);
  assert.equal(focus.unavailable+focus.uncertainTaskIds,0);
  assert.equal(focus.taskStarts,2);
  assert.equal(focus.taskStartsTracked,2);
  reports.push({...report,focus});
  writeFileSync(join(dir,'round-'+index+'.json'),JSON.stringify(reports.at(-1),null,2)+'\n',{flag:'wx'});
}
const sum=list=>list.reduce((n,x)=>n+x,0);
const processorCount=availableParallelism();
function summary(watch){
  const group=reports.filter(r=>r.watch===watch);
  const ms=group.flatMap(r=>r.latencies).sort((a,b)=>a-b);
  return {watch,n:ms.length,medianMs:(ms[ms.length/2-1]+ms[ms.length/2])/2,p95Ms:ms[Math.ceil(ms.length*.95)-1],
    idleCpuMs:sum(group.map(r=>r.idleCpuMs)),idleMs:sum(group.map(r=>r.idleMs)),
    privateMiB:sum(group.map(r=>r.idlePrivateMiB))/group.length,cpuMs:sum(group.map(r=>r.activeCpuMs)),
    wireBytes:sum(group.map(r=>r.wireBytes)),focusSamples:sum(group.map(r=>r.focus.samples)),
    unobserved:sum(group.map(r=>r.focus.missedChildren))};
}
const result={processorCount,order,off:summary(false),on:summary(true)};
writeFileSync(join(dir,'summary.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log('Completed',JSON.stringify(result));
