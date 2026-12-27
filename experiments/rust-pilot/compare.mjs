// Compare the same Win32 host responsibilities, independently of the Skill.
// Node measures request-to-readback times. Query memory only outside timed loops.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {observe} from '../../tests/observe.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const stage=realpathSync(process.argv[2]);
assert.equal(dirname(stage),realpathSync(resolve(here,'../../bin/rust-lab')));
assert.match(basename(stage),/^run-[0-9a-f]{32}$/);
const executables={rust:'desktop-probe.exe',cs:'desktop-cs.exe'};
const clicks=1000;
const median=values=>{
  const a=values.slice().sort((x,y)=>x-y);
  return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
};
function sample(id,exe) {
  const cmd=String.raw`$ErrorActionPreference='Stop'
    $p=Get-Process -Id ([int]$env:QC_SAMPLE_PID)
    if($p.Path -ne $env:QC_SAMPLE_EXE){throw 'unexpected host'}
    $v=Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter ('IDProcess='+$p.Id)
    if(!$v.WorkingSetPrivate){throw 'missing counter'}
    [pscustomobject]@{privateMiB=$v.WorkingSetPrivate/1MB;commitMiB=$p.PrivateMemorySize64/1MB;
      cpuMs=$p.TotalProcessorTime.TotalMilliseconds} | ConvertTo-Json -Compress
    # Let the process-tree observer account for this short-lived helper.
    Start-Sleep -Milliseconds 420`;
  const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{
    windowsHide:true,timeout:8000,encoding:'utf8',
    env:{...process.env,QC_SAMPLE_PID:String(id),QC_SAMPLE_EXE:exe}
  });
  if(r.error) throw r.error;
  assert.equal(r.status,0,r.stderr);
  return JSON.parse(r.stdout);
}

async function run(host,verify) {
  const exe=join(stage,executables[host]);
  const env={...process.env,LOCALAPPDATA:join(stage,'profile'),
    QUIETCONTROL_WATCH_TEST:randomUUID().replaceAll('-','')};
  const start=performance.now();
  const child=spawn(exe,[],{cwd:stage,windowsHide:true,env});
  const done=once(child,'close');
  child.stderr.pipe(process.stderr);
  const input=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let desktop,background,window;
  async function step(cmd,open,count,ok=true){
    if(cmd) child.stdin.write(cmd+'\n');
    const {done,value}=await input.next();
    assert(!done,'Unexpected host exit');
    const s=JSON.parse(value);
    if(!cmd){
      desktop=s.desktopId;
      background=s.background;
      assert.match(desktop,/^[a-f0-9]{32}$/);
      assert(Number.isSafeInteger(background)&&background>0);
    }
    const active=cmd!=='exit';
    assert(s.ok===ok && s.pid===child.pid && !s.paused && s.ready===active &&
      s.isolated===active && s.open===open && s.count===count && s.desktopId===desktop &&
      s.background===(active?background:0) && s.width===(active?1280:0) &&
      s.height===(active?720:0),'Invalid host state after '+cmd);
    if(open && cmd==='open') window=s.window;
    assert(open?(s.window===window && Number.isSafeInteger(window) && window>0 && window!==background)
      :s.window===0,'Window identity changed');
  }
  const timeout=setTimeout(()=>{ if(child.exitCode===null) child.kill(); },24000);
  try {
    await step(null,false,0);
    const readyMs=performance.now()-start;
    verify([child.pid]);
    const idle=sample(child.pid,exe);
    await step('status',false,0);
    await step('unknown',false,0,false);
    await step('open',true,0);
    for(let n=1;n<=20;n++) await step('click',true,n);
    const startClicks=performance.now();
    for(let n=1;n<=clicks;n++) await step('click',true,n+20);
    const batchMs=performance.now()-startClicks;
    const after=sample(child.pid,exe);
    await step('close',false,0);
    await step('open',true,0);
    await step('click',true,1);
    await step('close',false,0);
    await step('exit',false,0);
    child.stdin.end();
    assert.equal((await done)[0],0);
    return {host,readyMs,clicks,batchMs,usPerClick:1000*batchMs/clicks,
      idleMiB:idle.privateMiB,activeMiB:after.privateMiB,activeCommitMiB:after.commitMiB,
      processCpuMs:after.cpuMs-idle.cpuMs};
  } finally {
    if(!child.stdin.writableEnded) child.stdin.end();
    await done;
    clearTimeout(timeout);
  }
}

const rows=[];
await observe(join(stage,'FocusProbe.exe'),async (status,verify)=>{
  // One untimed rehearsal per host, then six pairs rotating the first host.
  for(const host of ['rust','cs']) await run(host,verify);
  for(let round=1;round<=6;round++){
    for(const host of (round%2?['cs','rust']:['rust','cs'])){
      const result=await run(host,verify);
      rows.push({round,...result});
      console.log(round,host,result.readyMs.toFixed(1)+' ms',result.idleMiB.toFixed(2)+' MiB');
    }
  }
});
const focus=JSON.parse(readFileSync(join(stage,'focus.json'),'utf8'));
copyFileSync(join(stage,'focus.json'),join(stage,'focus-compare.json'));
assert.equal(focus.taskIds,focus.taskIdsTracked);
assert.equal(focus.unavailable+focus.missedChildren,0);
const summary=Object.keys(executables).map(host=>{
  const subset=rows.filter(r=>r.host===host);
  const result={host};
  for(const key of ['readyMs','idleMiB','activeMiB','activeCommitMiB','usPerClick','processCpuMs'])
    result[key]=+median(subset.map(r=>r[key])).toFixed(2);
  return result;
});
writeFileSync(join(stage,'compare.json'),JSON.stringify({summary,rows},null,2)+'\n');
console.table(summary);
