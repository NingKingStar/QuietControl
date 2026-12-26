// Cross-process live viewer regression. No visible viewer, user application,
// permission prompt or input to the user's desktop.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {observe} from './tests/observe.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const bin=join(root,'bin');
mkdirSync(bin,{recursive:true});
const dir=mkdtempSync(join(bin,'watch-'));
const app=join(dir,'app'), exe=join(app,'QuietDesktop.exe');
const probe=join(dir,'WatchProbe.exe'), focus=join(dir,'FocusProbe.exe'), surface=join(dir,'LiveSurface.exe');
const namespace=()=>randomUUID().replaceAll('-','');
const run=namespace(),marker='viewer-'+namespace();
const framework=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319');
function compile(out,sources,options=['/target:exe']) {
  execFileSync(join(framework,'csc.exe'),['/nologo','/platform:x64','/codepage:65001','/optimize+','/utf8output',
    '/reference:System.Web.Extensions.dll','/reference:System.Drawing.dll','/out:'+out,...options,
    ...sources.map(source=>resolve(root,source))],{cwd:root,windowsHide:true,stdio:'inherit',timeout:30000});
}

// A redirected PrintWindow may not send WM_PRINT. Count both independently.
// Only the disposable fixture build gets a fail-closed counter in place of
// the native import. The normal demo uses the unmodified production build.
function compileSurface() {
  const sources=readdirSync(root).filter(name=>name.endsWith('.cs'));
  const declaration=/\[DllImport\("user32\.dll"\)\]\s*static extern bool PrintWindow(\([^;]+\));/g;
  let imports=0;
  for(const [i,name] of sources.entries()) {
    const src=readFileSync(join(root,name),'utf8');
    const patched=src.replace(declaration,(_,args)=>{
      imports++;
      return 'static bool PrintWindow'+args+' { return LiveSurface.RejectCapture(); }';
    });
    if(patched===src) continue;
    sources[i]=join(dir,name);
    writeFileSync(sources[i],patched);
  }
  assert.equal(imports,1,'check PrintWindow instrumentation against the current declaration');
  const refs=['WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes'];
  compile(surface,[...sources,'tests/LiveSurface.cs'],['/target:winexe','/main:LiveSurface',
    '/reference:System.Windows.Forms.dll','/reference:System.Xaml.dll','/link:Interop.UIA.dll',
    ...refs.map(name=>'/reference:'+join(framework,'WPF',name+'.dll'))]);
}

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

async function until(reason,check,timeout=4000) {
  const start=performance.now();
  do {
    const value=await check();
    if(value) return value;
    await delay(35);
  } while(performance.now()-start<timeout);
  assert.fail('timeout: '+reason);
}

function client(file,audit) {
  const server=start(file,['--mcp-desktop','--interactive']);
  let id=0,pid;
  async function rpc(method,params={}) {
    const response=await server.request(JSON.stringify({jsonrpc:'2.0',id:++id,method,params}));
    assert.equal(response.id,id);
    assert(!response.error);
    return response.result;
  }
  async function call(name,args={}) {
    const result=await rpc('tools/call',{name,arguments:args});
    const item=result.content[0];
    assert.equal(result.isError,false,item.text);
    assert.equal(item.type,'text');
    return JSON.parse(item.text);
  }
  async function idle() {
    const s=await call('desktop_status');
    assert(s.mode==='idle' && !s.ready && s.pid===0);
  }
  async function launch() {
    const info=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},
      clientInfo:{name:'viewer-test',version:'1'}});
    assert.equal(info.serverInfo.name,'quiet-desktop');
    server.send(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}));
    assert.equal((await rpc('tools/list')).tools.length,10);
    await idle();
    const s=await call('desktop_start',{mode:'demo'});
    assert(s.mode==='demo' && s.ready && s.isolated && !s.paused && s.pid>0);
    pid=s.pid;
    audit([pid]);
    return pid;
  }
  async function identify() {
    const status=await call('desktop_status');
    assert(status.ready && status.isolated && !status.paused && status.mode==='demo' && status.pid===pid);
    return until('isolated test window',async ()=>{
      const rows=await call('list_windows');
      if(rows.length===1 && rows[0].pid===pid && rows[0].enabled) return rows[0];
    });
  }
  async function stop() {
    assert((await call('desktop_stop')).stopped);
    await idle();
    await until('isolated process exit',()=>{
      try { process.kill(pid,0);return false }
      catch(e) { if(e.code==='ESRCH') return true;throw e }
    });
  }
  return {launch,identify,call,stop,close:server.close};
}

function point(page,id) {
  const items=page.items.filter(item=>item.id===id);
  assert.equal(items.length,1,'expected one '+id);
  const [x,y]=items[0].xy;
  return {x,y};
}

async function tasks(viewer,...pids) {
  return until('discover PIDs '+pids.join(','),async ()=>{
    const rows=await viewer.request('tasks');
    assert(rows.every(r=>r.Mode==='demo' && r.Task && r.source===0));
    if(rows.length===pids.length && pids.every(pid=>rows.some(r=>r.Pid===pid)))
      return pids.map(pid=>rows.find(r=>r.Pid===pid));
  });
}

async function update(viewer,task,accept=()=>true) {
  return until('live window for '+task.Pid,async ()=>{
    const r=await viewer.request('read');
    if(!r) return;
    assert.equal(r.Task,task.Task,'crossed task boundary');
    assert.equal(r.Pid,task.Pid);
    assert.equal(r.Mode,'demo');
    if(!r.source) {
      assert.notEqual(r.Outcome,'直播中','missing DWM source window');
      return;
    }
    assert.equal(r.Outcome,'直播中');
    assert.match(r.desktop,/^[0-9a-f]{32}$/);
    assert.notEqual(r.desktop,'0'.repeat(32));
    if(task.expectedDesktop) assert.equal(r.desktop,task.expectedDesktop,'wrong desktop');
    else task.expectedDesktop=r.desktop;
    if(task.source) assert.equal(r.source,task.source,'wrong source window');
    if(task.changingWidth) {
      assert(r.Height===270 && r.Width>=480 && r.Width<=540 && r.Width%4===0);
    } else assert(r.Width===640 && r.Height===400);
    assert(Number.isFinite(Date.parse(r.time)) && r.Sequence>0);
    return accept(r) && r;
  });
}

// Nothing here can trigger an MCP observation, screenshot or input.
async function moving(viewer,task,previous=0) {
  const samples=[];
  for(let n=0;n<8;n++) {
    const r=await update(viewer,task);
    assert(!n || r.Sequence>samples[n-1].Sequence);
    samples.push(r);
  }
  const widths=new Set(samples.map(r=>r.Width));
  // The sender increments its per-task counter before every update.
  // Allow one in-flight and one skipped update on changing subscriptions.
  assert(samples[0].Sequence>previous && samples[0].Sequence<=previous+3,'updated while detached');
  assert(widths.size>=4,'stale source window dimensions');
  const elapsed=Date.parse(samples.at(-1).time)-Date.parse(samples[0].time);
  assert(elapsed>0);
  console.log('PASS idle source:',samples.length,'updates,',widths.size,'client widths over',elapsed,'ms');
  return samples.at(-1).Sequence;
}

async function exercise(audit) {
  const live=client(surface,audit),demo=client(exe,audit);
  let viewer;
  try {
    const first=await live.launch();
    const target=await live.identify();
    async function inspectSurface() {
      const page=await live.call('inspect_window',{window:target.window});
      assert.equal(page.items.find(i=>i.id==='prints').name,'0','unexpected WM_PRINT or WM_PRINTCLIENT');
      const handle=Number(page.items.find(i=>i.id==='source').name);
      assert(Number.isSafeInteger(handle) && handle>0);
      return handle;
    }
    const handle=await inspectSurface();
    await delay(800);
    viewer=start(probe);
    const [dynamic]=await tasks(viewer,first);
    dynamic.source=handle;
    dynamic.changingWidth=true;
    const unrelated=start(probe,[],namespace());
    try { assert.deepEqual(await unrelated.request('tasks'),[]) }
    finally { await unrelated.close() }
    assert.equal(await viewer.request('read'),null);
    assert.equal(await viewer.request('select '+dynamic.Task),dynamic.Task);
    const initial=await moving(viewer,dynamic);
    // Exceed the transport lease without calling MCP or reading from Node.
    // Both the producer and hidden viewer must renew their own heartbeats.
    await delay(2750);
    assert.equal((await tasks(viewer,first))[0].Task,dynamic.Task);
    const renewed=await update(viewer,dynamic);
    assert(renewed.Sequence>initial+5,'old metadata after idle');
    console.log('PASS late attachment, isolated discovery and idle heartbeat');

    // Select a new process before the model has listed or inspected a window.
    const second=await demo.launch();
    const [old,practice]=await tasks(viewer,first,second);
    assert.equal(old.Task,dynamic.Task);
    assert.notEqual(practice.Task,dynamic.Task);
    const last=await update(viewer,dynamic);
    assert.equal(await viewer.request('select '+practice.Task),practice.Task);
    const before=await update(viewer,practice);
    assert.notEqual(before.source,handle);
    assert.notEqual(before.desktop,last.desktop);
    practice.source=before.source;
    await delay(500);
    const {window,title}=await demo.identify();
    const page=await demo.call('inspect_window',{window});
    const edit=point(page,'input');
    assert((await demo.call('desktop_type',{window,...edit,text:marker})).dispatched);
    const typed=await update(viewer,practice,r=>r.Kind==='type' && r.Sequence>before.Sequence);
    assert.deepEqual([typed.X,typed.Y],[edit.x,edit.y]);
    const current=await demo.call('inspect_window',{window});
    assert.equal(current.items.find(i=>i.id==='input').state,marker);
    const plan=await demo.call('desktop_plan',{window,view:current.view,readback:true,resultsOnly:true,steps:[
      {action:'type',...point(current,'input'),text:'QuietControl 42'},
      {action:'click',...point(current,'counter'),expectName:'已点击 1 次'},
      {action:'drag',x:120,y:285,endX:475,endY:285,expectName:'PASS'}
    ]});
    assert(plan.ok && plan.completed===3 && plan.attempted===3,plan.reason);
    for(const [column,value] of [['name','PASS'],['name','已点击 1 次'],['state','QuietControl 42']]) {
      assert(plan.page.rows.some(r=>r[plan.page.columns.indexOf(column)]===value));
    }
    // A live update during the plan can report a partial drag.
    // Wait for the live pointer to reach the destination without replaying input.
    const drag=await update(viewer,practice,r=>r.Kind==='drag' && r.EndX===475 && r.Sequence>typed.Sequence);
    assert.deepEqual([drag.X,drag.Y,drag.EndX,drag.EndY],[120,285,475,285]);
    assert.match(drag.Actions,/输入.*点击.*拖动/);
    const metadata=JSON.stringify([await viewer.request('tasks'),typed,drag]);
    for(const text of [target.title,title,marker,'QuietControl 42','已点击 1 次'])
      assert(!metadata.includes(text),'private data in metadata');
    console.log('PASS automatic window discovery, switching and concurrent verified MCP input');

    await viewer.request('select '+dynamic.Task);
    const switched=await update(viewer,dynamic);
    assert(switched.Sequence>last.Sequence && switched.Sequence<=last.Sequence+3);
    assert.equal(await viewer.request('detach'),null);
    await delay(800);
    assert.equal(await viewer.request('read'),null);
    await viewer.request('select '+dynamic.Task);
    const resumed=await update(viewer,dynamic);
    assert(resumed.Sequence>switched.Sequence && resumed.Sequence<=switched.Sequence+3);
    await viewer.close();
    viewer=null;
    await delay(800);

    viewer=start(probe);
    await tasks(viewer,first,second);
    assert.equal(await viewer.request('read'),null);
    await viewer.request('select '+dynamic.Task);
    await moving(viewer,dynamic,resumed.Sequence);
    assert.equal(await inspectSurface(),handle);
    await live.stop();
    await tasks(viewer,second);
    await viewer.request('select '+practice.Task);
    await update(viewer,practice);
    await demo.stop();
    await tasks(viewer);
    await viewer.request('detach');
    assert.equal(await viewer.request('read'),null);
    console.log('PASS unsubscribe, close, reconnect, process exit and task retirement');
  } finally {
    await Promise.all([viewer?.close(),live.close(),demo.close()]);
  }
}

console.log('Test output',dir);
compile(focus,['tests/FocusProbe.cs']);
await observe(focus,async (_status,audit)=>{
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File','build.ps1','-OutputDirectory',app],
    {cwd:root,windowsHide:true,stdio:'inherit',timeout:120000});
  compile(probe,['WatchBus.cs','tests/WatchProbe.cs']);
  execFileSync(probe,['--transport'],{cwd:dir,windowsHide:true,stdio:'inherit',timeout:10000,
    env:{...process.env,QUIETCONTROL_WATCH_TEST:namespace()}});
  console.log('PASS latest metadata only, concurrent viewers, reconnect race, pause and retire');
  compileSurface();
  await exercise(audit);
  console.log('PASS zero PrintWindow calls or WM_PRINT messages in dynamic test');
});
