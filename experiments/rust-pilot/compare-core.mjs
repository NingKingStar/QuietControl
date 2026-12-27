// Fixed test executables only. One hidden controller and one fresh demo per run.
// Never query memory within the timed command loop. No UI events are replayed.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {observe} from '../../tests/observe.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const sustained=process.argv[3]==='--sustained';
assert.equal(process.argv.length,sustained?4:3,'Usage: node compare-core.mjs <stage> [--sustained]');
const batch=sustained?900:30;
const key=sustained?'core-sustained':'core';
const stage=realpathSync(process.argv[2]);
assert.equal(dirname(stage),realpathSync(resolve(here,'../../bin/rust-lab')));
assert.match(basename(stage),/^run-[0-9a-f]{32}$/);
function binary(name) {
  const path=join(stage,name);
  assert.equal(realpathSync(path),path,'Expected staged file');
  return path;
}
const cores={rust:binary('core-rust.exe'),cs:binary('core-cs.exe')};
const target=binary('QuietDesktop.exe');
const targetHash=createHash('sha256').update(readFileSync(target)).digest('hex');
assert.equal(targetHash,'998fcf3544d7283a9db2a1812df8816f7d78ed864fe0c435669e7ec35bc7212a');

// Resolve both live image paths independently of the controller's JSON.
// Sample just the controller. Do not count the driver, sampler, viewer or demo.
function sample(exe,id,app) {
  const cmd=String.raw`$ErrorActionPreference='Stop'
    $coreId=[int]$env:QC_CORE_ID
    $appId=[int]$env:QC_APP_ID
    $list=Get-CimInstance Win32_Process -Filter ("ProcessId=$coreId OR ProcessId=$appId")
    $core=$list | Where-Object ProcessId -eq $coreId
    $demo=$list | Where-Object ProcessId -eq $appId
    if($core.ExecutablePath -ne $env:QC_CORE_PATH -or $core.ParentProcessId -ne [int]$env:QC_RUNNER_ID -or
       $demo.ExecutablePath -ne $env:QC_DEMO_PATH -or $demo.ParentProcessId -ne $coreId -or
       $demo.CreationDate -lt $core.CreationDate -or $demo.CommandLine -cnotmatch '\s--child-surface\s*$'){
        throw 'Unknown controller or child'
    }
    $perf=Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter ("IDProcess=$coreId")
    if(!$perf.WorkingSetPrivate){throw 'Missing private working set'}
    $p=Get-Process -Id $coreId
    if($p.Path -ne $env:QC_CORE_PATH){throw 'Controller changed'}
    [pscustomobject]@{privateMiB=$perf.WorkingSetPrivate/1MB;commitMiB=$p.PrivateMemorySize64/1MB;
        cpuMs=$p.TotalProcessorTime.TotalMilliseconds} | ConvertTo-Json -Compress
    # Ensure the background process observer can discover the sampler.
    Start-Sleep -Milliseconds 420`;
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{
    windowsHide:true,timeout:8000,encoding:'utf8',
    env:{...process.env,QC_CORE_ID:String(id),QC_RUNNER_ID:String(process.pid),QC_APP_ID:String(app),
      QC_CORE_PATH:exe,QC_DEMO_PATH:target}
  });
  if(result.error) throw result.error;
  assert.equal(result.status,0,result.stderr);
  const stats=JSON.parse(result.stdout);
  assert(stats.privateMiB>0 && stats.commitMiB>0 && stats.cpuMs>=0);
  return stats;
}

async function run(host,verify) {
  const exe=cores[host];
  const env={...process.env,LOCALAPPDATA:mkdtempSync(join(stage,'core-profile-')),
    QUIETCONTROL_WATCH_TEST:randomUUID().replaceAll('-','')};
  const start=performance.now();
  const child=spawn(exe,[],{cwd:stage,windowsHide:true,env});
  const done=once(child,'close');
  child.stderr.pipe(process.stderr);
  const input=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let app=0;
  async function exchange(cmd,count) {
    if(cmd) child.stdin.write(cmd+'\n');
    const line=await input.next();
    assert(!line.done,'Controller exited during '+(cmd||'initialization'));
    const s=JSON.parse(line.value);
    const active=cmd!==null && cmd!=='stop';
    if(cmd==='start') {
      assert(Number.isSafeInteger(s.pid) && s.pid>0 && s.pid!==child.pid);
      app=s.pid;
    }
    assert(s.ok===true && s.mode===(active?'demo':'idle') && s.ready===active &&
      s.isolated===active && s.paused===false && s.pid===(active?app:0) &&
      s.count===count && s.text===(count?'QC-'+count:''),
      'Unexpected state after '+(cmd||'initialization')+' at count '+count);
  }
  async function pair(i) {
    await exchange('inspect',i-1);
    await exchange('step',i);
    await exchange('inspect',i);
  }
  const timeout=setTimeout(()=>{ if(child.exitCode===null) child.kill(); },32000);
  try {
    await exchange(null,0);
    await exchange('start',0);
    const readyMs=performance.now()-start;
    verify([child.pid,app]);
    const ready=sample(exe,child.pid,app);
    await pair(1);
    const warm=sample(exe,child.pid,app);
    const paced=[];
    for(let i=2;i<=11;i++) {
      const t=performance.now();
      await pair(i);
      paced.push(performance.now()-t);
      await delay(200);
    }
    const regular=sample(exe,child.pid,app);
    const t=performance.now();
    for(let i=12;i<12+batch;i++) await pair(i);
    const batchMs=performance.now()-t;
    const after=sample(exe,child.pid,app);
    await exchange('stop',0);
    child.stdin.end();
    assert.equal((await done)[0],0);
    return {host,corePid:child.pid,appPid:app,readyMs,readyMiB:ready.privateMiB,
      pacedMiB:regular.privateMiB,activeMiB:after.privateMiB,activeCommitMiB:after.commitMiB,
      pacedMsPerPair:median(paced),batchMs,msPerPair:batchMs/batch,
      pacedCpuMs:regular.cpuMs-warm.cpuMs,batchCpuMs:after.cpuMs-regular.cpuMs,
      paced,stats:{ready,warm,regular,after}};
  } finally {
    // An uncertain action is never resent. Closing this controller's own pipe
    // triggers cleanup of the controller's single-child job.
    if(!child.stdin.writableEnded) child.stdin.end();
    await done;
    clearTimeout(timeout);
  }
}

function median(values) {
  const a=values.slice().sort((a,b)=>a-b);
  return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
}
const rows=[];
await observe(binary('FocusProbe.exe'),async (_,verify)=>{
  for(let round=1;round<=4;round++) {
    for(const host of (round%2?['cs','rust']:['rust','cs'])) {
      const result=await run(host,verify);
      rows.push({round,...result});
      console.log(round,host,'PASS',11+batch,'pairs',result.pacedMiB.toFixed(2)+' MiB',
        result.msPerPair.toFixed(3)+' ms/pair');
    }
  }
});
const focus=JSON.parse(readFileSync(join(stage,'focus.json'),'utf8'));
copyFileSync(join(stage,'focus.json'),join(stage,'focus-'+key+'.json'));
assert.equal(focus.taskIds,focus.taskIdsTracked);
assert.equal(focus.unavailable+focus.missedChildren,0);
const summary=Object.keys(cores).map(host=>{
  const subset=rows.filter(r=>r.host===host);
  const result={host};
  for(const key of ['readyMs','readyMiB','pacedMiB','activeMiB','activeCommitMiB',
    'pacedMsPerPair','msPerPair','pacedCpuMs','batchCpuMs'])
    result[key]=+median(subset.map(r=>r[key])).toFixed(3);
  return result;
});
writeFileSync(join(stage,key+'-samples.json'),JSON.stringify({targetHash,batch,summary,rows},null,2)+'\n');
console.table(summary);
