// Cross-process regression for the viewer transport. Only the isolated demo
// runs, never the visible viewer, application picker or a user application.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {observe} from './tests/observe.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const bin=join(root,'bin');
mkdirSync(bin,{recursive:true});
const dir=mkdtempSync(join(bin,'watch-'));
const app=join(dir,'app'), exe=join(app,'QuietDesktop.exe');
const probe=join(dir,'WatchProbe.exe'), focus=join(dir,'FocusProbe.exe');
const namespace=()=>randomUUID().replaceAll('-','');
const run=namespace();
const marker='viewer-'+namespace();
const csc=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
const compile=(out,...sources)=>execFileSync(csc,['/nologo','/platform:x64','/target:exe','/codepage:65001',
  '/optimize+','/utf8output','/reference:System.Web.Extensions.dll','/reference:System.Drawing.dll',
  '/out:'+out,...sources.map(source=>join(root,source))],{cwd:root,windowsHide:true,stdio:'inherit',timeout:30000});

// EOF shuts down the service and its job even if an assertion fails.
function start(file,args=[],group=run) {
  const peer=spawn(file,args,{cwd:dir,windowsHide:true,
    env:{...process.env,QUIETCONTROL_WATCH_TEST:group}});
  const done=once(peer,'close');
  const timer=setTimeout(()=>peer.kill(),45000);
  peer.stderr.pipe(process.stderr);
  const lines=createInterface({input:peer.stdout})[Symbol.asyncIterator]();
  return {
    send(value) { peer.stdin.write(value+'\n') },
    async request(value) {
      this.send(value);
      const line=await lines.next();
      assert(!line.done,'peer disconnected: '+file);
      return JSON.parse(line.value);
    },
    async close() {
      peer.stdin.end();
      const force=setTimeout(()=>peer.kill(),5000);
      try { assert.equal((await done)[0],0,'abnormal shutdown: '+file) }
      finally { clearTimeout(timer); clearTimeout(force) }
    }
  };
}

function point(page,id) {
  const items=page.items.filter(item=>item.id===id);
  assert.equal(items.length,1,'expected one '+id);
  const [x,y]=items[0].xy;
  return {x,y};
}
function checkHistory(rows,pid,title) {
  assert(rows.length>0,'empty activity history');
  for(const text of [title,marker,'QuietControl 42','已点击 1 次']) {
    assert(!JSON.stringify(rows).includes(text),'private data leaked into viewer metadata');
  }
  const task=rows[0].Task;
  assert(task);
  for(const [i,r] of rows.entries()) {
    assert.equal(r.Pid,pid);
    assert.equal(r.Mode,'demo');
    assert.equal(r.Task,task);
    assert(!i || r.Sequence>rows[i-1].Sequence);
    assert(r.Outcome && Number.isFinite(Date.parse(r.time)));
  }
  return task;
}
async function exercise(_status,audit) {
  const server=start(exe,['--mcp-desktop','--interactive']);
  let viewer,id=0;
  async function rpc(method,params={}) {
    const response=await server.request(JSON.stringify({jsonrpc:'2.0',id:++id,method,params}));
    assert.equal(response.id,id);
    assert(!response.error);
    return response.result;
  }
  async function call(name,args={},fail=false) {
    const result=await rpc('tools/call',{name,arguments:args});
    const item=result.content[0];
    assert.equal(result.isError,fail,fail?'expected rejection':item.text);
    if(fail) return;
    if(item.type==='image') {
      assert.equal(item.mimeType,'image/png');
      return createHash('sha256').update(Buffer.from(item.data,'base64')).digest('base64');
    }
    return JSON.parse(item.text);
  }
  async function demo() {
    const s=await call('desktop_start',{mode:'demo'});
    assert(s.mode==='demo' && s.ready && s.isolated && !s.paused && s.pid>0);
    audit([s.pid]);
    for(let i=0;i<50;i++) {
      await delay(100);
      const windows=await call('list_windows');
      if(windows.length===1 && windows[0].pid===s.pid && windows[0].enabled) return windows[0];
    }
    assert.fail('demo window missing');
  }
  async function stop() {
    assert((await call('desktop_stop')).stopped);
    const s=await call('desktop_status');
    assert(s.mode==='idle' && !s.ready && s.pid===0);
  }
  try {
    const info=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},
      clientInfo:{name:'viewer-test',version:'1'}});
    assert.equal(info.serverInfo.name,'quiet-desktop');
    server.send(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}));
    assert.equal((await rpc('tools/list')).tools.length,10);
    assert.equal((await call('desktop_status')).mode,'idle');

    const first=await demo(),target={window:first.window};
    const before=await call('inspect_window',target);
    await call('desktop_type',{...target,...point(before,'input'),text:marker});
    const verified=await call('inspect_window',{...target,ids:['input']});
    assert.equal(verified.items[0].state,marker);
    viewer=start(probe);
    const early=await viewer.request('read');
    const firstTask=checkHistory(early,first.pid,first.title);
    assert(early.some(r=>r.Kind==='type') && early.every(r=>!r.bytes));
    const unrelated=start(probe,[],namespace());
    try { assert.deepEqual(await unrelated.request('read'),[]) }
    finally { await unrelated.close() }
    await stop();
    console.log('PASS late attachment, metadata-only history, separate test namespaces');

    // No probe commands for longer than the four-second heartbeat lease.
    await delay(4300);
    const {window,pid,title}=await demo();
    await call('inspect_window',{window});
    const digest=await call('desktop_screenshot',{window});
    const page=await call('inspect_window',{window});
    const edit=point(page,'input'),counter=point(page,'counter');
    const plan=await call('desktop_plan',{window,view:page.view,readback:true,resultsOnly:true,steps:[
      {action:'type',...edit,text:'QuietControl 42'},
      {action:'click',...counter,expectName:'已点击 1 次'},
      {action:'drag',x:120,y:285,endX:475,endY:285,expectName:'PASS'}
    ]});
    assert(plan.ok && plan.completed===3 && plan.attempted===3);
    for(const [column,value] of [['name','PASS'],['name','已点击 1 次'],['state','QuietControl 42']]) {
      assert(plan.page.rows.some(r=>r[plan.page.columns.indexOf(column)]===value));
    }
    await call('desktop_type',{window:first.window,...edit,text:marker},true);
    await stop();
    const history=await viewer.request('read');
    assert.deepEqual(await viewer.request('read'),history,'idle poll dropped the current snapshot');
    assert(history.some(r=>r.Task===firstTask && r.Kind==='stop'));
    const rows=history.filter(r=>r.Task!==firstTask);
    checkHistory(rows,pid,title);
    const kinds=rows.map(r=>r.Kind);
    let pos=-1;
    for(const kind of ['start','window','inspect','screenshot','inspect','type','click','drag','error','stop']) {
      pos=kinds.indexOf(kind,pos+1);
      assert(pos>=0,'missing '+kind+' in '+kinds.join(','));
    }
    const frames=rows.filter(r=>['screenshot','type','click','drag'].includes(r.Kind));
    assert.equal(frames.length,4);
    for(const frame of frames) {
      assert(frame.bytes>0 && frame.width===640 && frame.height===400,frame.Kind+' missing client frame');
    }
    assert.equal(frames[0].digest,digest,'image differs from explicit client screenshot');
    assert.equal(new Set(frames.map(r=>r.digest)).size,4,'reused a stale step image');
    assert.deepEqual(frames.slice(1).map(r=>[r.X,r.Y]),[[edit.x,edit.y],[counter.x,counter.y],[120,285]]);
    assert.deepEqual([frames[3].EndX,frames[3].EndY],[475,285]);
    console.log('PASS heartbeat, isolated screenshot, three distinct plan frames, positions and rejected stale input');

    await viewer.close();
    viewer=start(probe);
    const old=await viewer.request('read');
    assert.equal(old.length,history.length);
    assert(old.every(r=>!r.bytes),'last reader left images behind');
    const last=await demo(),doc={window:last.window};
    const editor=point(await call('inspect_window',doc),'input');
    assert.deepEqual(await viewer.request('clear'),[]);
    await viewer.close();
    viewer=null;
    // Clearing/closing the viewer must not invalidate the last UIA observation.
    await call('desktop_type',{...doc,...editor,text:marker});
    assert.equal((await call('inspect_window',{...doc,ids:['input']})).items[0].state,marker);
    viewer=start(probe);
    const reopened=await viewer.request('read');
    checkHistory(reopened,last.pid,last.title);
    assert(reopened.some(r=>r.Kind==='type') && reopened.every(r=>!r.bytes && r.Kind!=='start'));
    await stop();
    assert.deepEqual(await viewer.request('clear'),[]);
    console.log('PASS clear and close preserve active task, no retained frames on reopen');
  } finally {
    try { if(viewer) await viewer.close() } finally { await server.close() }
  }
}

console.log('Test output',dir);
compile(focus,'tests/FocusProbe.cs');
compile(probe,'WatchBus.cs','tests/WatchProbe.cs');
await observe(focus,async (status,audit)=>{
  execFileSync(probe,['--ring'],{cwd:dir,windowsHide:true,stdio:'inherit',timeout:10000,
    env:{...process.env,QUIETCONTROL_WATCH_TEST:namespace()}});
  console.log('PASS renderer gating, capture failure, oversized frame, 160 events / 16 frame rollover');
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File','build.ps1','-OutputDirectory',app],
    {cwd:root,windowsHide:true,stdio:'inherit',timeout:120000});
  await exercise(status,audit);
});
