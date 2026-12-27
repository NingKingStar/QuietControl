// Both services speak MCP directly. No installed skill, viewer, broker or user app.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createSampler} from './duel-sampler.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {observe} from '../../tests/observe.mjs';

const quick=process.argv[3]==='--quick';
const reverse=process.argv[3]==='--reverse';
const compareKnown=process.argv[3]==='--known';
assert.equal(process.argv.length,quick||reverse||compareKnown?4:3,'Usage: node duel.mjs <stage> [--quick|--reverse|--known]');
const here=dirname(fileURLToPath(import.meta.url));
const stage=realpathSync(process.argv[2]);
assert.equal(dirname(stage),realpathSync(resolve(here,'../../bin/rust-lab')));
assert.match(basename(stage),/^run-[0-9a-f]{32}$/);
const prefix=quick?'duel-quick':reverse?'duel-reverse':compareKnown?'known':'duel',rounds=quick?1:compareKnown?4:3,pairs=quick?2:10;
const hash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
function staged(name) {
  const path=join(stage,name);
  assert.equal(realpathSync(path),path,'Not a staged binary');
  return {path,hash:hash(path)};
}
const hosts={cs:staged('QuietDesktop.exe'),rust:staged('quiet-rust.exe')};
const probe=staged('FocusProbe.exe');
assert.equal(hosts.cs.hash,'998fcf3544d7283a9db2a1812df8816f7d78ed864fe0c435669e7ec35bc7212a');
assert.equal(hosts.rust.hash,hash(join(dirname(stage),'dual-build','release','quiet-rust.exe')),
  'Stage does not match Build-Direct.ps1 output');
assert.notEqual(hosts.rust.hash,hosts.cs.hash);
const names=['desktop_status','desktop_start','desktop_stop','list_windows','inspect_window',
  'desktop_plan','desktop_type','desktop_click','desktop_drag','desktop_screenshot'].sort();

// Report direct service and target costs separately. Check the process tree at
// each boundary. The sampler is never invoked in a timed operation.
const label=i=>i?'已点击 '+i+' 次':'已点击 0 次，请点击一次';
const value=i=>i?'QC-测试-'+i:'';
function page(raw,text,n) {
  assert(raw && typeof raw.view==='string' && raw.view.length>0,'Missing view');
  const items=raw.items??raw.rows.map(row=>Object.fromEntries(raw.columns.map((k,i)=>[k,row[i]])));
  const edits=items.filter(i=>i.id==='input');
  assert.equal(edits.length,1,'Expected a unique input');
  assert.equal(edits[0].state,text,'Input mismatch');
  assert.equal(items.filter(i=>i.name===label(n)).length,1,'Counter mismatch at '+n);
  return {items,view:raw.view};
}
function point(p,id) {
  const found=p.items.filter(i=>i.id===id);
  assert.equal(found.length,1,'Ambiguous or missing '+id);
  const xy=found[0].xy;
  assert(Array.isArray(xy) && xy.length===2 && xy.every(Number.isInteger),'Invalid '+id+' coordinates');
  const [x,y]=xy;
  assert(x>=0 && y>=0 && x<640 && y<400);
  return {x,y};
}
function median(values) {
  const a=values.slice().sort((a,b)=>a-b);
  return (a[(a.length-1)>>1]+a[a.length>>1])/2;
}
const delta=(a,b)=>Object.fromEntries(Object.keys(a).map(k=>[k,b[k]-a[k]]));
async function run(host,round,verify) {
  for(const binary of Object.values(hosts)) assert.equal(hash(binary.path),binary.hash,'Binary changed');
  const known=host==='known';
  const exe=hosts[known?'rust':host].path;
  const env={...process.env,LOCALAPPDATA:mkdtempSync(join(stage,'duel-profile-')),
    QUIETCONTROL_WATCH_TEST:randomUUID().replaceAll('-','')};
  for(const key of ['QC_DIRECT_WORKFLOW','QUIET_TEST_CASE','QC_VIEWER_TEST','QC_CAPTURE_TEST']) delete env[key];
  const scans=host==='rust' && env.QC_DUEL_TRACE==='1'?[]:null;
  if(!scans) delete env.QC_DUEL_TRACE;
  const start=performance.now();
  const child=spawn(exe,['--mcp-desktop','--interactive'],{cwd:stage,env,windowsHide:true});
  const done=once(child,'close');
  if(scans){
    // Stderr and stdout are separate pipes. Record receipt time, not an inferred
    // request ID. Defer JSON parsing until all measurements have finished.
    createInterface({input:child.stderr,crlfDelay:Infinity}).on('line',line=>{
      if(line.startsWith('QC_SCAN ')) scans.push({receivedMs:performance.now()-start,raw:line.slice(8)});
      else process.stderr.write(line+'\n');
    });
  } else child.stderr.pipe(process.stderr);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const wire={calls:0,requestBytes:0,replyBytes:0,textBytes:0};
  let seq=0,app=0,pending=false,stopping=false;
  async function rpc(method,params={},notify=false) {
    const msg=JSON.stringify({jsonrpc:'2.0',...(!notify?{id:++seq}:{}),method,params})+'\n';
    pending=!notify;
    wire.requestBytes+=Buffer.byteLength(msg);
    child.stdin.write(msg);
    if(notify) return;
    wire.calls++;
    const line=await lines.next();
    assert(!line.done,'Service disconnected during '+(params.name||method));
    wire.replyBytes+=Buffer.byteLength(line.value)+1; // UTF-8 with LF framing
    const reply=JSON.parse(line.value);
    assert(reply.jsonrpc==='2.0' && reply.id===seq,'Unexpected MCP response');
    pending=false;
    assert(!reply.error && reply.result,JSON.stringify(reply.error));
    return reply.result;
  }
  async function call(name,args={}) {
    const result=await rpc('tools/call',{name,arguments:args});
    const part=result.content?.[0];
    assert(result.isError===false && result.content.length===1,name+' failed: '+part?.text);
    if(name==='desktop_screenshot') return part;
    assert.equal(part.type,'text');
    wire.textBytes+=Buffer.byteLength(part.text);
    return JSON.parse(part.text);
  }
  function idle(s) {
    assert(s.mode==='idle' && s.pid===0 && !s.ready && !s.isolated && !s.autoLaunch?.enabled,'Expected clean idle service');
  }
  function ready(s) {
    assert(s.mode==='demo' && s.pid===app && s.ready===true && s.isolated===true && s.paused===false,
      'Unexpected or paused demo');
  }
  async function stop() {
    stopping=true;
    ready(await call('desktop_status'));
    assert.equal((await call('desktop_stop')).stopped,true);
    idle(await call('desktop_status'));
    app=0;
  }
  let sampler;
  const timeout=setTimeout(()=>{if(child.exitCode===null) child.kill();},60000);
  try {
    const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'duel',version:'1'}});
    assert.equal(init.protocolVersion,'2025-06-18');
    assert(init.serverInfo.name && init.serverInfo.version);
    await rpc('notifications/initialized',{},true);
    assert.deepEqual((await rpc('tools/list')).tools.map(t=>t.name).sort(),names);
    idle(await call('desktop_status'));
    const idleMs=performance.now()-start;
    const launch=await call('desktop_start',{mode:'demo'});
    assert(Number.isSafeInteger(launch.pid) && launch.pid>0 && launch.pid!==child.pid);
    app=launch.pid;
    ready(launch);
    ready(await call('desktop_status'));
    verify([child.pid,app]);
    const readyMs=performance.now()-start;
    sampler=createSampler(exe,child.pid,app,hosts.cs.path);
    const stats={ready:await sampler.sample()};
    ready(await call('desktop_status'));
    const inspectStart=performance.now();
    let windows;
    do {
      windows=await call('list_windows');
      if(windows.length) break;
      await delay(40);
    } while(performance.now()-inspectStart<5000);
    assert.equal(windows.length,1);
    const [{window,title,pid,enabled}]=windows;
    assert(typeof window==='string' && window && title==='QuietControl · 子会话实测' && pid===app && enabled===true,
      'Unknown demo window');
    let refreshed=0,automatic=0,lastRead;
    const inspect=async(n,reuse=false)=>{
      // Full vs compact has explicit switches. Normal C#/Rust comparisons
      // use identical requests without any caller knowledge of the fast path.
      const raw=await call('inspect_window',compareKnown?{window,refreshKnown:known && reuse}:{window});
      if(!compareKnown && raw.scope==='known'){
        assert(host==='rust' && raw.partial && Array.isArray(raw.items));
        automatic++;
      }
      if(compareKnown && !(known && reuse)) assert(!raw.scope && !raw.partial && raw.items);
      if(known && reuse){
        assert.equal(raw.scope,'known','Fast path unavailable; cannot count a full scan as a refresh');
        refreshed++;
      }
      lastRead=page(raw,value(n),n);
      return lastRead;
    };
    const initial=await inspect(0);
    point(initial,'input');
    point(initial,'counter');
    const firstInspectMs=performance.now()-inspectStart;
    if(compareKnown){
      assert.deepEqual((await inspect(0,true)).items,initial.items);
      await inspect(0);
    }
    async function plan(i,targets,view) {
      const steps=[{action:'type',...point(targets,'input'),text:value(i)},
        {action:'click',...point(targets,'counter'),expectName:label(i)}];
      const r=await call('desktop_plan',{window,view,steps,readback:true,resultsOnly:true});
      assert(r.ok===true && r.completed===2 && r.attempted===2,r.reason||'Plan failed');
      assert(r.page?.partial && r.page.rows.length===2,'Expected two result rows');
      const next=page(r.page,value(i),i).view;
      assert.notEqual(next,view);
      return next;
    }
    async function pair(i) {
      const firstRpcId=seq+1,begin=performance.now();
      const before=await inspect(i-1,true);
      const planStart=performance.now();
      await plan(i,before,before.view);
      const afterStart=performance.now();
      await inspect(i,true);
      const end=performance.now();
      return {counter:i,firstRpcId,startMs:begin-start,beforeInspectMs:planStart-begin,
        planMs:afterStart-planStart,afterInspectMs:end-afterStart,totalMs:end-begin};
    }
    const warmupTiming=await pair(1);
    stats.warm=await sampler.sample();
    ready(await call('desktop_status'));
    const first={...wire},pairTimings=[];
    const batchStart=performance.now();
    for(let i=2;i<=pairs+1;i++){
      pairTimings.push(await pair(i));
    }
    const batchMs=performance.now()-batchStart;
    const latencies=pairTimings.map(t=>t.totalMs);
    const batchWire=delta(first,wire);
    assert.equal(batchWire.calls,3*pairs);
    stats.batch=await sampler.sample();
    if(compareKnown){
      const prior=lastRead.items;
      assert.deepEqual((await inspect(pairs+1)).items,prior,'Fresh discovery disagrees after the batch');
    }
    ready(await call('desktop_status'));
    const beforeShot={...wire},tShot=performance.now();
    const shot=await call('desktop_screenshot',{window});
    const screenshotMs=performance.now()-tShot,screenshotWire=delta(beforeShot,wire);
    assert(shot.type==='image' && shot.mimeType==='image/png','Expected a PNG, got '+shot.type);
    const png=Buffer.from(shot.data,'base64');
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(png.toString('ascii',12,16),'IHDR');
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[640,400]);
    assert.equal(png.toString('ascii',png.length-8,png.length-4),'IEND');
    writeFileSync(join(stage,prefix+'-'+host+'-'+round+'.png'),png);
    // Re-inspect after the screenshot. Single actions use only fresh control positions.
    const beforeSingle={...wire},tSingle=performance.now(),n=pairs+2;
    const before=await inspect(n-1);
    const typed=await call('desktop_type',{window,...point(before,'input'),text:value(n),readback:true});
    assert.equal(typed.dispatched,true);
    const changed=page(typed.page,value(n),n-1);
    const clicked=await call('desktop_click',{window,...point(changed,'counter'),readback:true});
    assert.equal(clicked.dispatched,true);
    if(host!=='cs') assert(typed.page.scope==='known' && clicked.page.scope==='known','Expected automatic readbacks');
    page(clicked.page,value(n),n);
    const targets=await inspect(n);
    const singleMs=performance.now()-tSingle,singleWire=delta(beforeSingle,wire);
    stats.after=await sampler.sample();
    // Simulate the assistant reusing compact readbacks between turns. Each
    // result must contain the exact next counter and text. Also inspect
    // the final window independently, outside this timed interval.
    ready(await call('desktop_status'));
    const chainStart=performance.now(),beforeChain={...wire},chainLatencies=[];
    let view=targets.view;
    for(let i=n+1;i<=n+pairs;i++){
      const t=performance.now();
      view=await plan(i,targets,view);
      chainLatencies.push(performance.now()-t);
    }
    const chainMs=performance.now()-chainStart,chainWire=delta(beforeChain,wire);
    assert.equal(chainWire.calls,pairs);
    stats.chain=await sampler.sample();
    await inspect(n+pairs);
    const appPid=app;
    await stop();
    child.stdin.end();
    assert.equal((await done)[0],0);
    const trace=scans?.map(({receivedMs,raw})=>{
      try {return {...JSON.parse(raw),host,round,receivedMs};}
      catch {
        process.stderr.write('QC_SCAN '+raw+'\n');
        return {host,round,receivedMs,malformed:true,raw};
      }
    });
    return {host,round,refreshed,automatic,server:init.serverInfo,servicePid:child.pid,appPid,successfulPairs:n+pairs,
      warmupTiming,pairTimings,...(trace?{trace}:{}),
      idleMs,readyMs,firstInspectMs,batchMs,msPerPair:batchMs/pairs,medianPairMs:median(latencies),latencies,
      chainLatencies,chainWire,chainMsPerPair:chainMs/pairs,chainBytesPerPair:(chainWire.requestBytes+chainWire.replyBytes)/pairs,
      chainCpuMs:stats.chain.cpuMs-stats.after.cpuMs,chainAppCpuMs:stats.chain.appCpuMs-stats.after.appCpuMs,
      batchAppCpuMs:stats.batch.appCpuMs-stats.warm.appCpuMs,batchCommitMiB:stats.batch.commitMiB,
      batchCpuMs:stats.batch.cpuMs-stats.warm.cpuMs,batchMiB:stats.batch.privateMiB,afterMiB:stats.after.privateMiB,
      bytesPerPair:(batchWire.requestBytes+batchWire.replyBytes)/pairs,replyTextBytesPerPair:batchWire.textBytes/pairs,
      screenshotMs,pngBytes:png.length,screenshotWire,singleMs,singleWire,batchWire,wire,stats};
  } finally {
    // No input retry. Only request teardown on this private, re-verified session.
    if(app && !pending && !stopping && child.exitCode===null && !child.stdin.writableEnded){
      try {await stop();} catch(e){console.warn('Fallback to private pipe close:',e.message);}
    }
    if(!child.stdin.writableEnded) child.stdin.end();
    const force=setTimeout(()=>{if(child.exitCode===null) child.kill();},4500);
    try {await done;} finally {clearTimeout(force);clearTimeout(timeout); await sampler?.close();}
  }
}
const rows=[];
const order=compareKnown?['rust','known']:['cs','rust'];
await observe(probe.path,async (_,verify)=>{
  for(let round=1;round<=rounds;round++){
    for(const host of ((round+Number(reverse))%2?order:order.slice().reverse())){
      const row=await run(host,round,verify);
      rows.push(row);
      console.log(round,host,'PASS',row.successfulPairs,'pairs',row.msPerPair.toFixed(2)+' ms/pair',row.batchMiB.toFixed(2)+' MiB');
    }
  }
});
const focus=JSON.parse(readFileSync(join(stage,'focus.json'),'utf8'));
copyFileSync(join(stage,'focus.json'),join(stage,'focus-'+prefix+'.json'));
const summary=order.map(host=>{
  const subset=rows.filter(r=>r.host===host);
  const result={host,successfulPairs:subset.reduce((n,r)=>n+r.successfulPairs,0)};
  for(const key of ['idleMs','readyMs','firstInspectMs','msPerPair','batchCpuMs','batchMiB','afterMiB',
    'batchAppCpuMs','batchCommitMiB','chainMsPerPair','chainCpuMs','chainAppCpuMs','chainBytesPerPair',
    'bytesPerPair','replyTextBytesPerPair','screenshotMs','pngBytes','singleMs'])
    result[key]=+median(subset.map(r=>r[key])).toFixed(3);
  for(const key of ['latencies','chainLatencies']){
    const values=subset.flatMap(r=>r[key]).sort((a,b)=>a-b);
    result[key+'P50']=+median(values).toFixed(3);
    result[key+'P95']=+values[Math.ceil(.95*values.length)-1].toFixed(3);
  }
  return result;
});
writeFileSync(join(stage,prefix+'.json'),JSON.stringify({hosts,probe,rounds,pairs,focus,summary,rows},null,2)+'\n');
assert.equal(focus.taskIds,focus.taskIdsTracked);
assert.equal(focus.unavailable+focus.missedChildren,0);
console.table(summary);
