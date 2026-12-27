// Offline only. Reject incomplete runs or mixed builds.
import assert from 'node:assert/strict';
import {readFileSync,realpathSync,readdirSync,writeFileSync} from 'node:fs';
import {dirname,basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const base=realpathSync(resolve(dirname(fileURLToPath(import.meta.url)),'../../bin/rust-lab'));
const stage=realpathSync(process.argv[2]);
assert.equal(dirname(stage),base);
assert.match(basename(stage),/^run-[0-9a-f]{32}$/);
const dirs=(d,prefix)=>readdirSync(d,{withFileTypes:true}).filter(e=>e.isDirectory() && e.name.startsWith(prefix)).map(e=>join(d,e.name));
const input=(...p)=>{
  const file=join(...p);
  assert.equal(file,realpathSync(file));
  return JSON.parse(readFileSync(file,'utf8'));
};
const workflowsOnly=process.argv[3]==='--workflows-only';
assert.equal(process.argv.length,workflowsOnly?4:3,'node summarize-dual.mjs <stage> [--workflows-only]');
const hosts=['cs','rust'];
const kinds=['order','twins','wpf','grid','note','guards','color','font','modal','files'];
const flows=dirs(stage,'flows-').map(root=>({...input(root,'workflows.json'),root})).sort((a,b)=>a.round-b.round);
assert(flows.length);
assert.deepEqual(flows.map(run=>run.round),Array.from({length:flows.length},(_,i)=>i+1),
  'Missing, repeated or unidentified workflow round');
const hash=file=>createHash('sha256').update(readFileSync(join(stage,file))).digest('hex');
const build={cs:hash('QuietDesktop.exe'),rust:hash('quiet-rust.exe'),fixture:hash('WorkflowHost.exe')};
const focus=[];
const summary={build,workflows:[],failures:[],guards:{},performance:[]};
const controlRounds=workflowsOnly?{}:summarizeControllers();
function summarizeControllers(){
  const duel=input(stage,'duel.json');
  const reverse=input(stage,'duel-reverse.json');
  assert.deepEqual(reverse.hosts,duel.hosts);
  assert.equal(reverse.pairs,duel.pairs);
  assert.equal(reverse.rounds,duel.rounds);
  assert.equal(duel.rows[0].host,'cs');
  assert.equal(reverse.rows[0].host,'rust');
  duel.rows.push(...reverse.rows);
  duel.rounds+=reverse.rounds;
  assert(duel.rounds>=3 && duel.pairs>=10 && duel.rows.length===duel.rounds*2);
  const guardRuns=dirs(stage,'guards-');
  assert.equal(guardRuns.length,1,'Use a fresh Run-Dual directory');
  const guards=dirs(guardRuns[0],'').map(d=>input(d,'result.json'));
  focus.push(duel.focus,reverse.focus);
  const projectReport=prefix=>{
    const runs=dirs(stage,prefix);
    assert.equal(runs.length,1,'Use a fresh stage with exactly one '+prefix+' report');
    const report=input(runs[0],'results.json');
    assert.equal(report.rustHash,build.rust);
    assert.deepEqual(report.focus,input(runs[0],'focus.json'));
    focus.push(report.focus);
    return report;
  };
  const policy=projectReport('project-');
  assert(!policy.live && policy.privateProfilePreserved && policy.revocation && policy.layoutChanges===3 &&
    policy.autoReadbacks===1 && policy.verified.length===5 && policy.compatible.length>=11);
  for(const name of ['outside','prefix','duplicate-name','escape','junction','hardlink','missing-file','consent','console'])
    assert(policy.denied.includes(name),'Missing refusal: '+name);
  const app=projectReport('app-bench-');
  assert(!app.live && app.benchmark.length===2 && app.verified.length===8);
  for(const host of hosts){
    const rows=app.verified.filter(r=>r.host===host);
    assert.equal(rows.length,4);
    for(const r of rows){
      assert(r.iterations===16 && r.times.length===16 && r.times.every(t=>t>0) &&
        r.idleMs>=2000 && r.privateMiB>0 && (host==='cs'?r.hits===0:r.hits>0));
    }
  }
  summary.project={compatible:policy.compatible.length,blocked:policy.denied.length,revocation:true,
    temporary:policy.verified.length,benchmark:app.benchmark,existingGrant:null};
  if(dirs(stage,'live-project-').length){
    const real=projectReport('live-project-');
    assert(real.live && real.existingGrantUnchanged && real.verified.length===3 &&
      real.layoutChanges===3 && real.autoReadbacks===1);
    assert.equal(new Set(real.verified.map(r=>r.server)).size,2);
    summary.project.existingGrant={launches:real.verified.length,unchanged:true};
  }

  for(const host of hosts){
    assert.equal(duel.hosts[host].hash,build[host]);
    const rows=duel.rows.filter(r=>r.host===host);
    assert.equal(rows.length,duel.rounds);
    for(const r of rows){
      assert.equal(r.successfulPairs,2*duel.pairs+2);
      assert(host==='rust' ? r.automatic>0 : r.automatic===0);
      assert.equal(r.chainLatencies.length,duel.pairs);
      assert.equal(r.latencies.length,duel.pairs);
    }
    const stats={host,successfulPairs:rows.reduce((n,r)=>n+r.successfulPairs,0)};
    stats.automaticReads=rows.reduce((n,r)=>n+r.automatic,0);
    for(const key of ['idleMs','readyMs','firstInspectMs','batchMiB','afterMiB','batchCommitMiB',
      'batchCpuMs','batchAppCpuMs','chainCpuMs','chainAppCpuMs','msPerPair','chainMsPerPair',
      'bytesPerPair','replyTextBytesPerPair','chainBytesPerPair','screenshotMs','pngBytes','singleMs']){
      assert(rows.every(r=>Number.isFinite(r[key])));
      stats[key]=median(rows.map(r=>r[key]));
    }
    for(const key of ['latencies','chainLatencies']){
      const times=rows.flatMap(r=>r[key]).sort((x,y)=>x-y);
      stats[key+'P50']=median(times);
      stats[key+'P95']=+times[Math.ceil(.95*times.length)-1].toFixed(2);
      stats[key+'Max']=+times.at(-1).toFixed(2);
    }
    if(rows.some(r=>r.pairTimings)){
      for(const r of rows){
        assert.equal(r.pairTimings.length,duel.pairs);
        r.pairTimings.forEach((t,i)=>{
          assert.equal(t.totalMs,r.latencies[i]);
          assert([t.beforeInspectMs,t.planMs,t.afterInspectMs].every(x=>Number.isFinite(x) && x>=0));
        });
      }
      const timings=rows.flatMap(r=>r.pairTimings);
      for(const key of ['beforeInspectMs','planMs','afterInspectMs']){
        const values=timings.map(t=>t[key]).sort((a,b)=>a-b);
        stats[key+'P50']=median(values);
        stats[key+'P95']=+values[Math.ceil(.95*values.length)-1].toFixed(2);
      }
    }
    summary.performance.push(stats);
    const g=guards.find(r=>r.host===host);
    assert(g && !g.error && g.sliderVerified && g.releasedOnEOF && g.restarted && g.stopped && g.rejected>=11);
    if(host==='rust') {
      assert(g.viewer.some(e=>e.phase==='live' && e.layers>0 && e.changed>0));
      assert(g.refreshVerified && g.automaticVerified,'Missing cold, automatic, refresh and subset checks');
    }
    summary.guards[host]=g.rejected;
    focus.push(g.focus);
  }
  // Keep explicit full/compact separate from normal calls using the default behavior.
  const known=input(stage,'known.json');
  assert.deepEqual(known.hosts,duel.hosts);
  assert(known.rounds>=4 && known.pairs===duel.pairs);
  for(const host of ['rust','known']){
    const rows=known.rows.filter(r=>r.host===host);
    assert.equal(rows.length,known.rounds);
    for(const r of rows){
      assert.equal(r.refreshed,host==='known'?3+known.pairs*2:0);
      assert.equal(r.successfulPairs,2+known.pairs*2);
      assert.equal(r.pairTimings.length,known.pairs);
    }
  }
  focus.push(known.focus);
  summary.refreshComparison={rounds:known.rounds,pairsPerRound:known.pairs,results:known.summary};
  return {benchmark:duel.rounds,pairsPerSeries:duel.pairs};
}
// Independently compare the final bytes of both programs' own test files.
// Build paths from the checked case kind and PID, never from application text.
const exportsByKind={order:['order'],twins:['order-A','order-B'],wpf:['picking'],
  grid:['stock'],note:['memo'],files:['memo']};
function exported(run,row,stem){
  assert(row.dir.startsWith(row.kind+'-'+row.host+'-') && basename(row.dir)===row.dir);
  assert(Number.isSafeInteger(row.appPid) && row.appPid>0);
  const ext=stem==='picking'||stem==='memo'?'.txt':'.csv';
  const file=join(run.root,row.dir,stem+'-'+row.appPid+ext);
  assert.equal(realpathSync(file),file);
  return readFileSync(file);
}
summary.filePairs=0;
for(const run of flows){
  assert.equal(run.hashes['WorkflowHost.exe'],build.fixture);
  assert.equal(run.hashes['quiet-rust.exe'],build.rust);
  assert.equal(run.rows.length,kinds.length*2);
  for(const r of run.rows){
    assert.equal(r.round,run.round);
    assert(r.processVerified && r.exitCode===0 && r.actionMs>0 && !r.harnessError &&
      !r.stopError && !r.exitError && !r.timeout, 'Incomplete observation '+r.kind+' '+r.host);
    if(!r.ok) {
      assert(r.error);
      summary.failures.push({host:r.host,kind:r.kind,dir:r.dir,error:r.error.split('\n')[0]});
    } else {
      assert(r.result && (r.exact || (r.kind==='font' && r.result.exact===false && r.result.dpi>0 && Number.isInteger(r.result.pixels))));
      // Verify that the harness actually passed the variant index. Retain
      // both the requested value and any native pixel rounding.
      if(r.kind==='font'){
        const requested=[18,24,11,30,36][r.round-1]+' pt';
        assert.equal(r.exact?r.result.value:r.result.expected,requested);
        if(!r.exact){
          assert.equal(r.result.pixels,Math.round(parseFloat(requested)*r.result.dpi/72));
          assert.equal(r.result.value,Number((r.result.pixels*72/r.result.dpi).toFixed(2))+' pt');
        }
      }
      if(r.kind==='color')assert.equal(r.result.value,['#2080C8','#000000','#FFFFFF','#FF000F','#11CC44'][r.round-1]);
      if(r.kind==='wpf')assert.equal(r.result.batch,r.round%2===0);
      if(r.kind==='grid')assert.equal(r.result.qty,String([19,0,123,31,202][r.round-1]));
      if(r.kind==='twins')assert.equal(r.result.saved[0].tag,r.round%2?'A':'B');
    }
    focus.push(r.focus);
  }
  for(const [kind,stems] of Object.entries(exportsByKind)){
    const [cs,rust]=hosts.map(host=>run.rows.find(r=>r.host===host && r.kind===kind));
    if(!cs?.ok || !rust?.ok)continue;
    for(const name of stems){
      const left=exported(run,cs,name),right=exported(run,rust,name);
      assert(left.length && left.equals(right),'Different saved bytes: '+kind+' in round '+run.round);
      summary.filePairs++;
    }
  }
}

// Count action replies only. Connection setup, first window discovery,
// Rust's additional refresh assertions and teardown are outside actionMs.
// Require a known envelope so new or partial traces cannot bias the totals.
function responseVolume(row) {
  const {trace}=row;
  const rust=row.host==='rust';
  const prefix=rust ? ['desktop_status','desktop_start','desktop_status'] :
    ['desktop_status','desktop_status'];
  const suffix=rust ? ['desktop_status','desktop_stop','desktop_status'] : [];
  if(rust && ['order','grid','wpf'].includes(row.kind))
    suffix.unshift('desktop_status','inspect_window','inspect_window');
  let begin=prefix.length;
  const end=trace.length-suffix.length;
  assert.deepEqual(trace.slice(0,begin).map(t=>t.name),prefix);
  assert.deepEqual(trace.slice(end).map(t=>t.name),suffix);
  while(begin<end && trace[begin].name==='list_windows')begin++;
  assert(begin>prefix.length && begin<end,'Missing window discovery or actions');
  const ops=trace.slice(begin,end);
  let textBytes=0,pngBytes=0;
  for(const op of ops){
    assert(!['desktop_status','desktop_start','desktop_stop'].includes(op.name));
    assert(Number.isSafeInteger(op.bytes)!==Number.isSafeInteger(op.pngBytes));
    assert((op.bytes??op.pngBytes)>0,'Invalid reply size');
    textBytes+=op.bytes??0;
    pngBytes+=op.pngBytes??0;
  }
  return {calls:ops.length,textBytes,pngBytes};
}
function pairedVolume(flows,hosts,kinds) {
  let pairs=0;
  const totals=Object.fromEntries(hosts.map(host=>[host,{calls:0,textBytes:0,pngBytes:0}]));
  for(const run of flows)for(const kind of kinds) {
    const rows=hosts.map(host=>run.rows.find(r=>r.host===host&&r.kind===kind));
    if(!rows.every(r=>r?.ok))continue;
    pairs++;
    for(const row of rows) {
      const usage=responseVolume(row);
      for(const k of Object.keys(usage))totals[row.host][k]+=usage[k];
    }
  }
  return {pairs,...totals};
}
summary.replyVolume=pairedVolume(flows,hosts,kinds);
summary.workflowOutcomes=hosts.map(host=>{
  const rows=flows.flatMap(run=>run.rows.filter(r=>r.host===host));
  return {host,total:rows.length,exact:rows.filter(r=>r.ok && r.exact).length,
    rounded:rows.filter(r=>r.ok && !r.exact).length,failed:rows.filter(r=>!r.ok).length};
});
function median(a) {
  a.sort((x,y)=>x-y);
  return +((a[(a.length-1)>>1]+a[a.length>>1])/2).toFixed(2);
}
for(const kind of kinds){
  const result={kind};
  for(const host of hosts){
    const rows=flows.map(r=>r.rows.filter(x=>x.kind===kind && x.host===host));
    assert(rows.every(matches=>matches.length===1));
    const times=rows.filter(([r])=>r.ok).map(([r])=>r.actionMs);
    result[host+'Pass']=times.length;
    result[host+'Ms']=times.length?median(times):null;
    result[host+'Rounded']=rows.filter(([r])=>r.ok && !r.exact).length;
  }
  summary.workflows.push(result);
}
let unattributed=0;
for(const f of focus){
  assert(f && f.samples && f.fgHook && f.focusHook && f.taskIds===f.taskIdsTracked);
  assert.equal(f.missedChildren+f.unavailable+f.treeErrors,0);
  for(const key of ['fgEvents','focusEvents','fgSamples','focusSamples']){
    const a=f[key];
    assert.equal(a.owned+a.taskMatches,0,'Unexpected test focus');
    unattributed+=a.unknown;
  }
}
const totals=keys=>Object.fromEntries(keys.map(k=>[k,focus.reduce((n,f)=>n+f[k],0)]));
summary.focus={reports:focus.length,unattributed,matched:0,...totals(['samples','taskIdsTracked','pointerChanges','clipboardChanges','focusChanges','foregroundChanges','olderProcessSightings'])};
summary.rounds={workflow:flows.length,...controlRounds};
summary.notes='Workflow times are medians of successful runs excluding startup. See failures for all unsuccessful tasks. Pointer and clipboard counters are system-wide. Viewer off for timing. CPU in milliseconds per series. Memory is service private working set. replyVolume counts UTF-8 response text and decoded PNG bytes during paired successful actions, excluding setup, audit, teardown and JSON-RPC framing. Wire bytes are not tokens.';
console.table(summary.workflows);
console.table(summary.workflowOutcomes);
console.log('Paired action replies', JSON.stringify(summary.replyVolume));
console.log(JSON.stringify(summary.focus));
writeFileSync(join(stage,workflowsOnly?'workflow-comparison.json':'comparison.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
if(summary.failures.length){ console.error(summary.failures); process.exitCode=1; }
if(unattributed){ console.error('Incomplete focus attribution:',unattributed); process.exitCode=1; }
