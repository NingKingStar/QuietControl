// node test-desktop-auto.mjs [path/to/QuietDesktop.exe]
// The CLI, servers and GUI fixture share only this run's private profile.
import assert from 'node:assert/strict';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,relative,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {observe} from './tests/observe.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const parent=realpathSync(tmpdir());
const temp=mkdtempSync(join(parent,'quiet-auto-'));
const profile=join(temp,'user');
const output=join(temp,'server');
const exe=process.argv[2]?resolve(process.argv[2]):join(output,'QuietDesktop.exe');
const run=randomUUID().replaceAll('-','');
const focus=join(temp,'FocusProbe.exe');
const trusted=join(temp,'授权目录 [A&B]');
const name='QcAuto'+run.slice(0,10)+'.exe';
const fixture=join(trusted,'build',name);
const sibling=join(trusted+'-other',name);
const outside=join(temp,'outside',name);
const system=process.env.SystemRoot;
const options={windowsHide:true,cwd:temp,env:{
  SystemRoot:system,WINDIR:system,PATH:join(system,'System32'),
  LOCALAPPDATA:profile,APPDATA:profile,USERPROFILE:profile,HOME:profile,TEMP:temp,TMP:temp,
  QUIETCONTROL_WATCH_TEST:run
}};

function compile(path,source,...flags) {
  const csc=join(system,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  execFileSync(csc,['/nologo','/platform:x64','/codepage:65001','/utf8output','/optimize+',
    '/out:'+path,...flags,join(root,'tests',source)],{...options,stdio:'inherit',timeout:30000});
}

function policy(state,scope) {
  assert.deepEqual(state,{enabled:scope!=='none',scope,folder:scope==='folder'?trusted:null});
}

function configure(scope,...args) {
  const result=spawnSync(exe,args,{...options,timeout:8000});
  if(result.error) throw result.error;
  if(!scope) {
    assert(result.status>0,'invalid CLI arguments accepted');
    return;
  }
  assert.equal(result.status,0,result.stderr.toString());
  const json=new TextDecoder('utf-8',{fatal:true}).decode(result.stdout);
  policy(JSON.parse(json),scope);
}

async function session(scope,exercise) {
  const child=spawn(exe,['--mcp-desktop','--interactive'],options);
  const closed=once(child,'close');
  const timeout=setTimeout(()=>child.kill(),45000);
  child.stderr.pipe(process.stderr);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=data=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n');
  let id=0;
  async function rpc(method,params={}) {
    send({id:++id,method,params});
    const line=await lines.next();
    assert(!line.done,'server disconnected');
    const reply=JSON.parse(line.value);
    assert.equal(reply.id,id);
    assert(!reply.error);
    return reply.result;
  }
  async function call(name,args={},error=false) {
    const result=await rpc('tools/call',{name,arguments:args});
    const item=result.content[0];
    assert.equal(item.type,'text');
    assert.equal(result.isError,error,name+' '+JSON.stringify(args)+' '+item.text);
    if(error) { assert(item.text);return }
    return JSON.parse(item.text);
  }
  async function idle() {
    const state=await call('desktop_status');
    assert.deepEqual([state.mode,state.pid,state.ready,state.isolated,state.paused],['idle',0,false,false,false]);
    policy(state.autoLaunch,scope);
  }
  async function reject(args) {
    await call('desktop_start',args,true);
    await idle();
  }
  try {
    const info=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},
      clientInfo:{name:'auto-launch-test',version:'1'}});
    assert.equal(info.serverInfo.name,'quiet-desktop');
    send({method:'notifications/initialized'});
    const {tools}=await rpc('tools/list');
    assert.deepEqual(tools.map(t=>t.name).sort(),['desktop_click','desktop_drag','desktop_plan',
      'desktop_screenshot','desktop_start','desktop_status','desktop_stop','desktop_type','inspect_window','list_windows']);
    // Check that pick remains available without ever dispatching it.
    const schema=tools.find(t=>t.name==='desktop_start').inputSchema;
    assert.deepEqual(schema.required,['mode']);
    assert.deepEqual([...schema.properties.mode.enum].sort(),['app','charmap','demo','existing','pick']);
    assert.equal(schema.properties.pid.type,'integer');
    assert.equal(schema.properties.path.type,'string');
    await idle();
    const change=(next,...args)=>{configure(next,...args);scope=next;return idle()};
    await exercise({idle,call,reject,change});
  } finally {
    child.stdin.end();
    const force=setTimeout(()=>child.kill(),5000);
    try { assert.equal((await closed)[0],0,'server did not shut down cleanly') }
    finally {clearTimeout(timeout);clearTimeout(force)}
  }
}

const app=path=>({mode:'app',path});
async function checkGone(pid) {
  for(let i=0;i<30;i++) {
    try { process.kill(pid,0) } catch(e) { if(e.code==='ESRCH') return;throw e }
    await delay(50);
  }
  assert.fail('temporary process survived desktop_stop');
}

async function click({call,idle},path,audit,conflict=false) {
  const launched=await call('desktop_start',app(path));
  const {pid}=launched;
  function ready(s) {
    assert(s.mode==='app' && s.ready && s.isolated && !s.paused && pid>0 && s.pid===pid,s.status);
    assert.equal(s.path,path);
  }
  ready(launched);
  await audit(pid);
  ready(await call('desktop_status'));
  let window;
  for(let i=0;i<60 && !window;i++) {
    await delay(80);
    const windows=await call('list_windows');
    assert(windows.every(w=>w.pid===pid));
    window=windows.find(w=>w.enabled && w.title==='AutoSurface '+pid)?.window;
  }
  assert(window,'missing fixture window');
  if(conflict) {
    await call('desktop_start',app(path),true);
    // A second server is idle, so only the running-process check can block it.
    await session('folder',s=>s.reject(app(path)));
    ready(await call('desktop_status'));
  }
  const inspect=async ()=>(await call('inspect_window',{window})).items;
  const before=await inspect();
  assert.equal(before.find(i=>i.id==='image')?.name,path);
  assert.equal(before.find(i=>i.id==='result')?.name,'0');
  const [x,y]=before.find(i=>i.id==='counter').xy;
  const result=await call('desktop_click',{window,x,y,readback:true});
  assert.equal(result.dispatched,true);
  const {columns,rows}=result.page;
  assert(rows.some(row=>row[columns.indexOf('id')]==='result' && row[columns.indexOf('name')]==='1'));
  assert.equal((await inspect()).find(i=>i.id==='result')?.name,'1');
  assert((await call('desktop_stop')).stopped);
  await idle();
  await checkGone(pid);
  return window;
}

async function exercise(status,verifyTasks) {
  // A small GUI may finish before the observer's next periodic process scan.
  async function audit(pid) {
    verifyTasks([pid]);
    await status('tracking '+pid);
  }
  if(!process.argv[2]) {
    const ps=join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
    execFileSync(ps,['-NoProfile','-NonInteractive','-File','build.ps1','-OutputDirectory',output],
      {...options,cwd:root,stdio:'inherit',timeout:120000});
  }
  compile(fixture,'AutoSurface.cs','/target:winexe','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll');
  for(const copy of [sibling,outside,fixture+'.txt']) copyFileSync(fixture,copy);
  const invalid=join(trusted,'invalid.exe');
  writeFileSync(invalid,'not a GUI executable');

  await session('none',async server=>{
    await server.reject(app(fixture));
    await server.change('folder','--trust-folder',trusted);
    configure(null,'--trust-folder',fixture);
    configure(null,'--trust-local','extra');
    await server.idle();
    for(const args of [
      app(outside),app(sibling),app(relative(temp,fixture)),app(trusted+'\\..\\outside\\'+name),
      app(fixture+'.txt'),app(invalid),app(join(trusted,'missing.exe')),app(fixture+' --option'),
      app(fixture+'\\'),app(fixture+'/'),app(join(trusted,'*.exe')),app(fixture+':secret.exe'),
      app(''),app(123),{mode:'app'},{mode:'demo',path:fixture},
      {...app(fixture),args:['extra']},{...app(fixture),cwd:trusted}
    ]) await server.reject(args);
    const link=join(trusted,'alias');
    symlinkSync(dirname(outside),link,'junction');
    try {await server.reject(app(join(link,name)))} finally {unlinkSync(link)}
    console.log('PASS default deny, invalid arguments, folder boundary, sibling prefix and junction');
    const first=await click(server,fixture,audit,true);
    const second=await click(server,fixture,audit);
    assert.notEqual(first,second);
    console.log('PASS two isolated launches, process conflict, click and verified readback');
  });
  await session('folder',async server=>{
    await click(server,fixture,audit);
    await server.change('local','--trust-local');
    await click(server,outside,audit);
    await server.change('none','--revoke-trust');
    await server.reject(app(outside));
    await server.reject(app(fixture));
  });
  await session('none',s=>s.reject(app(fixture)));
  console.log('PASS restart with retained grant, local scope, revocation and restart without grant');
}

try {
  assert(process.argv.length<=3 && basename(exe).toLowerCase()==='quietdesktop.exe',
    'usage: node test-desktop-auto.mjs [path/to/QuietDesktop.exe]');
  for(const folder of [profile,dirname(fixture),dirname(sibling),dirname(outside)]) mkdirSync(folder,{recursive:true});
  compile(focus,'FocusProbe.cs','/target:exe','/reference:System.Web.Extensions.dll');
  await observe(focus,exercise);
} finally {
  assert.equal(realpathSync(temp),temp);
  assert.equal(dirname(temp),parent);
  rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
