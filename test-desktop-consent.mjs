// node test-desktop-consent.mjs [path/to/development/QuietDesktop.exe | path/to/quiet-rust.exe]
// Simulated MCP clients connect only to private child servers. No picker,
// installed service, user profile or external application is involved.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {observe} from './tests/observe.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const parent=realpathSync(tmpdir());
const temp=mkdtempSync(join(parent,'qc-consent-'));
const output=join(temp,'server');
const exe=process.argv[2]?resolve(process.argv[2]):join(output,'QuietDesktop.exe');
const rust=basename(exe).toLowerCase()==='quiet-rust.exe';
const run=randomUUID().replaceAll('-','');
const focus=join(temp,'FocusProbe.exe');
const folder=join(temp,'测试项目 [A&B]');
const fixture=join(folder,'bin','Debug','QcForm'+run.slice(0,10)+'.exe');
const nested=join(folder,'bin','Release',basename(fixture));
const outside=join(folder+'-other',basename(fixture));
const siblingRoot=folder+'-sibling';
const sibling=join(siblingRoot,'build',basename(fixture));
const dotnet=join(temp,'CSharp');
const projectFile=join(dotnet,'bin','Debug','net48',basename(fixture));
const workspace=join(temp,'workspace');
const project=join(workspace,'客户端项目 #1');
const clientFile=join(project,'output',basename(fixture));
const neighbor=join(workspace,'another',basename(fixture));
const parentFile=join(workspace,'output',basename(fixture));
const invalid=join(folder,'invalid.exe');
const system=process.env.SystemRoot;
const legacy={elicitation:{}},form={elicitation:{form:{}}};
const withRoots={...form,roots:{}};
const app=path=>({mode:'app',path});
const grantPath=profile=>join(temp,profile,'QuietControl','auto-launch.txt');

function options(profile) {
  const home=join(temp,profile);
  mkdirSync(home,{recursive:true});
  return {windowsHide:true,cwd:temp,env:{
    SystemRoot:system,WINDIR:system,PATH:join(system,'System32'),
    LOCALAPPDATA:home,APPDATA:home,USERPROFILE:home,HOME:home,TEMP:temp,TMP:temp,
    ...(rust?{}:{QUIETCONTROL_WATCH_TEST:run})
  }};
}

function compile(path,source,...flags) {
  const csc=join(system,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  execFileSync(csc,['/nologo','/platform:x64','/codepage:65001','/utf8output','/optimize+',
    '/out:'+path,...flags,join(root,'tests',source)],{...options('build'),stdio:'inherit',timeout:30000});
}

// Strict ordering makes an unexpected second prompt, late grant or reply to
// a cancelled request fail the next read, even when the server stays alive.
async function startSession(status,audit,profile,capabilities,test) {
  const opts=options(profile);
  const child=spawn(exe,['--mcp-desktop','--interactive',...(rust?['--project']:[])],opts);
  const closed=once(child,'close');
  const timeout=setTimeout(()=>child.kill(),profile==='timeout'?145000:30000);
  child.stderr.pipe(process.stderr);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=msg=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
  let sequence=0;
  function request(method,params={}) {
    const id='client-'+(++sequence);
    send({id,method,params});
    return id;
  }
  async function receive() {
    const line=await lines.next();
    assert(!line.done,'disconnected during '+profile);
    const msg=JSON.parse(line.value);
    assert.equal(msg.jsonrpc,'2.0');
    return msg;
  }
  async function response(id) {
    const msg=await receive();
    assert.equal(msg.method,undefined,'unexpected message: '+JSON.stringify(msg));
    assert.equal(msg.id,id);
    assert(!msg.error,JSON.stringify(msg.error));
    return msg.result;
  }
  const rpc=(method,params)=>response(request(method,params));
  const tool=(name,args)=>request('tools/call',{name,arguments:args});
  async function result(id,fail=false) {
    const reply=await response(id);
    const item=reply.content[0];
    assert.equal(item.type,'text');
    assert.equal(reply.isError,fail,item.text);
    if(fail) { assert(item.text);return }
    return JSON.parse(item.text);
  }
  const call=(name,args={},fail=false)=>result(tool(name,args),fail);
  async function idle(consent,granted=[]) {
    const s=await call('desktop_status');
    assert.deepEqual([s.mode,s.pid,s.ready,s.isolated,s.paused],['idle',0,false,false,false]);
    assert.equal(s.consent,consent);
    if(granted.autoLaunch) {
      assert.deepEqual(s.autoLaunch,granted.autoLaunch);
      assert.deepEqual(s.existingProjects,granted.existingProjects);
    } else {
      const projects=Array.isArray(granted)?granted:[granted];
      assert.deepEqual(s.autoLaunch,projects.length
        ?{enabled:true,scope:'folder',folder:projects[0],projects}
        :{enabled:false,scope:'none',folder:null});
      assert.deepEqual(s.existingProjects,projects);
    }
  }
  async function begin(file,roots) {
    const outer=tool('desktop_start',app(file));
    if(!capabilities.roots) return {outer};
    const list=await receive();
    assert.equal(list.method,'roots/list');
    assert(['string','number'].includes(typeof list.id));
    send({id:list.id,result:{roots:roots.map(path=>({uri:pathToFileURL(path).href}))}});
    return {outer,rootsId:list.id};
  }
  async function prompt({file=fixture,directory=folder,roots,prior}={}) {
    const {outer,rootsId}=await begin(file,roots);
    const msg=await receive();
    assert.equal(msg.method,'elicitation/create',JSON.stringify(msg));
    assert(['string','number'].includes(typeof msg.id));
    assert.notEqual(msg.id,rootsId,'form reused the roots/list request ID');
    const {requestedSchema:schema,message}=msg.params;
    assert(message.includes(file),'missing target in consent prompt');
    assert.match(message,/隔离/,'the approval must disclose isolated launches');
    assert.match(message,/指定/,'the approval must require a user-specified window');
    assert.match(message,/(?:已有|已打开|已经打开|现有).*窗口/,'the approval must disclose existing windows');
    // A mere path prefix in the executable name is not a visible grant boundary.
    assert(message.split(/\r?\n/).some(line=>line.endsWith(directory)),'missing exact project root: '+message);
    assert.deepEqual(schema,{type:'object',properties:{}});
    assert.deepEqual(await rpc('ping'),{});
    await idle('pending',prior);
    if(!prior) assert(!existsSync(grantPath(profile)),'premature grant');
    const reply=(action,content)=>send({id:msg.id,result:{action,content}});
    return {outer,inner:msg.id,reply};
  }
  async function accept(target,content) {
    const p=await prompt(target);
    p.reply('accept',content);
    // The original request must complete. Never resend the launch.
    return result(p.outer);
  }
  try {
    const info=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities,
      clientInfo:{name:'consent-test',version:'1'}});
    assert.equal(info.serverInfo.name,'quiet-desktop');
    // Short refusal and disconnect sessions can end between tree scans.
    // Keep the server alive until the independent observer has refreshed.
    audit([child.pid],{distinctStarts:true});
    await status();
    send({method:'notifications/initialized'});
    const {tools}=await rpc('tools/list');
    assert.equal(tools.length,10);
    const start=tools.find(t=>t.name==='desktop_start').inputSchema;
    assert.deepEqual(Object.keys(start.properties).sort(),rust?['mode','path','pid','workspace']:['mode','path','pid']);
    assert.deepEqual([...start.properties.mode.enum].sort(),rust?['app','existing']:['app','charmap','demo','existing','pick']);
    assert.equal(start.properties.pid.type,'integer');
    await test({send,receive,rpc,tool,call,result,idle,begin,prompt,accept});
    assert.deepEqual(await rpc('ping'),{});
  } finally {
    child.stdin.end();
    const force=setTimeout(()=>child.kill(),5000);
    try {assert.equal((await closed)[0],0,'server did not shut down cleanly')}
    finally {clearTimeout(timeout);clearTimeout(force)}
  }
}

// Build all versions before sampling. During the grant test the file still
// changes in place, without a short compiler process inside the tested tree.
const alternate=join(folder,'tools','Another'+run.slice(0,10)+'.exe');
const rebuilt=join(temp,'rebuilt',basename(fixture));
const otherBuild=join(dirname(rebuilt),basename(alternate));
function prepareFixtures() {
  if(!process.argv[2]) {
    const ps=join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
    execFileSync(ps,['-NoProfile','-NonInteractive','-File','build.ps1','-OutputDirectory',output],
      {...options('build'),cwd:root,stdio:'inherit',timeout:120000});
  }
  const buildApp=(path,...extra)=>compile(path,'AutoSurface.cs','/target:winexe','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
    ...(rust?['/define:LIVE_MCP_TEST']:[]),...extra);
  buildApp(fixture);
  mkdirSync(dirname(rebuilt));
  buildApp(rebuilt,'/optimize-');
  buildApp(otherBuild);
  for(const copy of [nested,outside,sibling,projectFile,clientFile,neighbor,parentFile]) copyFileSync(fixture,copy);
  mkdirSync(join(folder,'.git'));
  mkdirSync(join(siblingRoot,'.git'));
  writeFileSync(join(dotnet,'Example.csproj'),'<Project />');
  writeFileSync(invalid,'Not a GUI executable');
}

async function exercise(status,audit) {
  const session=(...args)=>startSession(status,audit,...args);
  async function click({call,idle},path,projects,started) {
    const s=started??await call('desktop_start',app(path));
    const {pid}=s;
    for(const state of [s,await call('desktop_status')]) {
      assert(state.mode==='app' && state.pid===pid && pid>0 && state.path===path &&
        state.ready && state.isolated && !state.paused,state.status);
    }
    audit([pid],{distinctStarts:true});
    await status('tracking '+pid);
    let window;
    for(let i=0;i<60 && !window;i++) {
      await delay(80);
      const rows=await call('list_windows');
      assert(rows.every(w=>w.pid===pid));
      window=rows.find(w=>w.enabled && w.title==='AutoSurface '+pid)?.window;
    }
    assert(window,'missing isolated AutoSurface');
    const inspect=async ()=>(await call('inspect_window',{window})).items;
    const before=await inspect();
    // WinForms may return forward slashes after a literal # in a path.
    assert.equal(resolve(before.find(i=>i.id==='image').name),path);
    assert.equal(before.find(i=>i.id==='result')?.name,'0');
    const [x,y]=before.find(i=>i.id==='counter').xy;
    assert((await call('desktop_click',{window,x,y})).dispatched);
    assert.equal((await inspect()).find(i=>i.id==='result')?.name,'1');
    assert((await call('desktop_stop')).stopped);
    await idle('granted',projects);
  }

  for(const [profile,capabilities] of [['chat',{}],['url-only',{elicitation:{url:{}}}]]) {
    await session(profile,capabilities,async s=>{
      await s.idle('chat');
      await s.call('desktop_start',app(fixture),true);
      await s.idle('chat');
    });
  }
  await session('invalid',form,async s=>{
    await s.idle('form');
    for(const args of [app(invalid),app(join(folder,'missing.exe')),
      {...app(fixture),scope:'local'},{...app(fixture),consent:'accept'}]) {
      await s.call('desktop_start',args,true);
      await s.idle('form');
    }
  });
  console.log('PASS no silent grant for unsupported clients, invalid applications or tool arguments');

  if(rust) {
    // A workspace is an attachment to a live, authorized task. It cannot
    // initialize an idle service or approve another project.
    const profile='multi-application',other=join(dirname(nested),'Second'+run.slice(0,10)+'.exe');
    copyFileSync(fixture,other);
    let workspaceKey,record;
    await session(profile,withRoots,async s=>{
      await s.idle('form');
      await s.call('desktop_start',{...app(fixture),workspace:'a'.repeat(16)},true);
      await s.idle('form');
      const first=await s.accept({file:fixture,directory:folder,roots:[folder]},{});
      assert(first.ready && first.isolated && !first.paused && first.pid>0 && first.path===fixture);
      workspaceKey=first.workspace;
      assert.match(workspaceKey,/^[a-f0-9]{16}$/);
      record=readFileSync(grantPath(profile),'utf8');
      await s.call('desktop_start',{...app(outside),workspace:workspaceKey},true);
      const second=await s.call('desktop_start',{...app(other),workspace:workspaceKey});
      assert(second.pid===first.pid && second.startedPid>0 && second.startedPid!==first.pid);
      const owners=new Map([[first.pid,fixture],[second.startedPid,other]]);
      audit([...owners.keys()],{distinctStarts:true});
      // Refresh the process tree while both short-lived apps are still connected.
      await status('tracking workspace '+[...owners.keys()].join(' '));
      const state=await s.call('desktop_status');
      assert(state.ready && state.isolated && !state.paused && state.pid===first.pid &&
        state.path===fixture && state.workspace===workspaceKey);
      assert.deepEqual(state.companions,[{pid:second.startedPid,path:other}]);
      let rows=[];
      for(let i=0;i<60 && rows.length<2;i++) {
        await delay(80);
        rows=await s.call('list_windows');
        assert(rows.every(w=>owners.has(w.pid) && w.title==='AutoSurface '+w.pid && w.enabled));
      }
      assert.equal(new Set(rows.map(w=>w.pid)).size,2);
      for(const {window,pid} of rows) {
        const page=await s.call('inspect_window',{window,refreshKnown:false});
        assert.equal(resolve(page.items.find(i=>i.id==='image').name),owners.get(pid));
        assert.equal(page.items.find(i=>i.id==='result')?.name,'0');
      }
      assert.equal(readFileSync(grantPath(profile),'utf8'),record);
      // Disconnect with both apps live. The next connection must find no
      // old workspace or surviving process, and need no second form.
    });
    await session(profile,withRoots,async s=>{
      await s.idle('granted',folder);
      await s.call('desktop_start',{...app(other),workspace:workspaceKey},true);
      await click(s,other,folder);
      assert.equal(readFileSync(grantPath(profile),'utf8'),record);
    });
    console.log('PASS one project form, two direct starts, disconnect, stale workspace denial and reuse');
  }

  for(const action of ['decline','cancel','forged','null-content','cancel-request','stop']) {
    await session(action,form,async s=>{
      await s.idle('form');
      const p=await s.prompt();
      if(action==='cancel-request' || action==='stop') {
        const stop=action==='stop'?s.tool('desktop_stop',{}):null;
        if(!stop) s.send({method:'notifications/cancelled',params:{requestId:p.outer,reason:'cancel test'}});
        const cancel=await s.receive();
        assert.equal(cancel.method,'notifications/cancelled');
        assert.equal(cancel.params.requestId,p.inner);
        if(stop) {
          await s.result(p.outer,true);
          assert((await s.result(stop)).stopped);
        }
        p.reply('accept',{}); // Simulate a response already in flight.
        assert.deepEqual(await s.rpc('ping'),{});
      } else {
        if(action==='forged') p.reply('accept',{scope:'local'});
        else if(action==='null-content') p.reply('accept',null);
        else p.reply(action);
        await s.result(p.outer,true);
      }
      await s.idle('blocked');
      await s.call('desktop_start',app(fixture),true);
      await s.idle('blocked');
    });
  }
  await session('disconnect',form,s=>s.prompt());
  await session('disconnect',form,s=>s.idle('form'));
  console.log('PASS decline, cancel, fabricated scope, stop, disconnect and late acceptance');

  if(process.env.QC_TEST_CONSENT_TIMEOUT==='1') {
    await session('timeout',form,async s=>{
      const p=await s.prompt();
      const cancel=await s.receive();
      assert.equal(cancel.method,'notifications/cancelled');
      assert.equal(cancel.params.requestId,p.inner);
      await s.result(p.outer,true);
      p.reply('accept');
      await s.idle('blocked');
    });
    await session('timeout',form,s=>s.idle('form'));
    console.log('PASS real consent timeout and ignored late acceptance after expiry');
  }

  await session('race',form,async waiting=>{
    const p=await waiting.prompt({file:projectFile,directory:dotnet});
    await waiting.call('desktop_start',app(outside),true);
    waiting.send({id:p.inner+'-other',result:{action:'accept',content:{}}});
    await waiting.idle('pending');
    await session('race',legacy,async first=>{
      await click(first,fixture,folder,await first.accept());
    });
    // A stale form cannot replace a newer grant for a different project.
    p.reply('accept',{});
    await waiting.result(p.outer,true);
    await waiting.idle('granted',folder);
    await waiting.call('desktop_start',app(projectFile),true);
  });
  console.log('PASS duplicate start, unrelated reply and stale concurrent grant');

  await session('shared',form,async owner=>{
    const approval=await owner.prompt();
    await session('shared',withRoots,async other=>{
      const duplicate=await other.begin(nested,[folder]);
      // A second form here would fail result() on the unexpected request.
      await other.result(duplicate.outer,true);
      assert(!existsSync(grantPath('shared')));
      approval.reply('accept',{});
      await click(owner,fixture,folder,await owner.result(approval.outer));
      await click(other,nested,folder);
    });
  });
  await session('slow-roots',withRoots,async waiting=>{
    const outer=waiting.tool('desktop_start',app(nested));
    const list=await waiting.receive();
    assert.equal(list.method,'roots/list');
    await session('slow-roots',form,async first=>{
      await click(first,fixture,folder,await first.accept());
    });
    waiting.send({id:list.id,result:{roots:[{uri:pathToFileURL(folder).href}]}});
    await click(waiting,nested,folder,await waiting.result(outer));
  });
  console.log('PASS only one prompt across concurrent clients and delayed workspace discovery');

  const both=[folder,siblingRoot];
  await session('folder',legacy,async s=>{
    await s.idle('form');
    await click(s,fixture,folder,await s.accept());
    await s.call('desktop_start',app(outside),true);
    await s.idle('granted',folder);
    await click(s,nested,folder);
    const other={file:sibling,directory:siblingRoot,prior:folder};
    await click(s,sibling,both,await s.accept(other,{}));
    await click(s,fixture,both);
  });
  await session('folder',form,async s=>{
    await s.idle('granted',both);
    await click(s,nested,both);
    await click(s,sibling,both);
  });
  await session('dotnet',form,async s=>{
    await s.idle('form');
    await click(s,projectFile,dotnet,await s.accept({file:projectFile,directory:dotnet},{}));
    const p=await s.prompt({prior:dotnet});
    p.reply('decline');
    await s.result(p.outer,true);
    await s.idle('granted',dotnet);
    await s.call('desktop_start',app(fixture),true);
    await click(s,projectFile,dotnet);
  });
  console.log('PASS empty form, Git and csproj roots, Debug/Release, retained grants on restart and on decline');

  // Only the first call is allowed to ask. Every subsequent launch consumes
  // exactly one tools/call result, even from a brand new host connection.
  const userA='first-user',userB='second-user';
  const grant=grantPath(userA);
  await session(userA,form,async s=>{
    await s.idle('form');
    await click(s,fixture,folder,await s.accept());
    await click(s,fixture,folder);
  });
  const saved=readFileSync(grant);
  // Share only the binaries. A second profile must not inherit the first
  // user's choice, nor may declining a request revoke the first user's grant.
  await session(userB,form,async s=>{
    await s.idle('form');
    const p=await s.prompt();
    p.reply('decline');
    await s.result(p.outer,true);
    await s.idle('blocked');
    await s.call('desktop_start',app(fixture),true);
  });
  assert(!existsSync(grantPath(userB)),'declining wrote a project grant');
  assert.deepEqual(readFileSync(grant),saved,'another profile changed the first grant');
  const previous=readFileSync(fixture);
  copyFileSync(rebuilt,fixture);
  assert(!previous.equals(readFileSync(fixture)),'expected a different build');
  mkdirSync(dirname(alternate));
  copyFileSync(otherBuild,alternate);
  for(const [client,path] of [[withRoots,fixture],[{},alternate],[legacy,nested]]) {
    await session(userA,client,async s=>{
      await s.idle('granted',folder);
      await click(s,path,folder);
    });
    assert.deepEqual(readFileSync(grant),saved,'reusing consent modified the grant');
  }
  console.log('PASS one approval for five launches across four connections, rebuild and another project executable');

  // A later explicit task in a fresh connection can obtain B's own approval.
  await session(userB,form,async s=>{
    await s.idle('form');
    await click(s,fixture,folder,await s.accept());
  });
  const secondSaved=readFileSync(grantPath(userB));
  await session(userB,withRoots,async s=>{
    await s.idle('granted',folder);
    await click(s,alternate,folder);
    await click(s,nested,folder);
  });
  assert.deepEqual(readFileSync(grantPath(userB)),secondSaved);
  assert.deepEqual(readFileSync(grant),saved);
  console.log('PASS two profiles share the project, each grants once, independent decline and restart');

  // Simulate a single affirmative chat reply in a client without forms.
  // The CLI runs against this fixture's disposable profile only.
  const chatUser='chat-user';
  await session(chatUser,{},async s=>{
    await s.idle('chat');
    assert(!existsSync(grantPath(chatUser)));
    execFileSync(exe,['--allow-project',folder],{...options(chatUser),timeout:10000});
    await s.idle('granted',folder);
    await click(s,fixture,folder);
  });
  await session(chatUser,form,async s=>{
    await s.idle('granted',folder);
    await click(s,alternate,folder);
  });
  console.log('PASS one chat approval picked up by the open connection and another client');

  // Older releases described launches only. Reading and consuming these
  // grants must neither upgrade them nor silently authorize existing windows.
  for(const [profile,setting,autoLaunch] of [
    ['old-v1','v1:folder:'+folder,{enabled:true,scope:'folder',folder}],
    ['old-local','v1:local',{enabled:true,scope:'local',folder:null}],
    ['old-v2','v2:projects\n'+folder+'\n'+siblingRoot,{enabled:true,scope:'folder',folder,projects:both}]
  ]) {
    const file=grantPath(profile);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,setting);
    const old={autoLaunch,existingProjects:[]};
    await session(profile,form,async s=>{
      await s.idle('granted',old);
      await click(s,fixture,old);
    });
    assert.equal(readFileSync(file,'utf8'),setting,'old grant was rewritten without consent');
    if(profile==='old-v2') {
      const mixed={autoLaunch:{...autoLaunch,projects:[...both,dotnet]},existingProjects:[dotnet]};
      await session(profile,form,async s=>{
        const approved=await s.accept({file:projectFile,directory:dotnet,prior:old});
        await click(s,projectFile,mixed,approved);
      });
      await session(profile,withRoots,async s=>{
        await s.idle('granted',mixed);
        await click(s,sibling,mixed);
      });
    }
  }
  console.log('PASS v1 and v2 remain launch-only until explicit consent');

  // No on-disk project marker. The client supplies overlapping roots and the
  // URI includes non-ASCII, spaces and a literal # in the directory name.
  const target={file:clientFile,directory:project,roots:[workspace,project]};
  await session('roots',withRoots,async s=>{
    await s.idle('form');
    await click(s,clientFile,project,await s.accept(target,{}));
    const other={file:neighbor,directory:dirname(neighbor),roots:[dirname(neighbor),workspace],prior:project};
    const projects=[project,dirname(neighbor)];
    await click(s,neighbor,projects,await s.accept(other));
    const {outer}=await s.begin(parentFile,[workspace]);
    await s.result(outer,true); // Never expand either project to its parent.
    await s.idle('granted',projects);
    await click(s,clientFile,projects);
  });
  await session('outside-roots',withRoots,async s=>{
    await s.idle('form');
    const {outer}=await s.begin(sibling,[folder]);
    await s.result(outer,true); // No form, despite an independent Git marker.
    await s.idle('blocked');
  });
  await session('changed-roots',withRoots,async s=>{
    const p=await s.prompt(target);
    s.send({method:'notifications/roots/list_changed'});
    const cancel=await s.receive();
    assert.equal(cancel.method,'notifications/cancelled');
    assert.equal(cancel.params.requestId,p.inner);
    await s.result(p.outer,true);
    p.reply('accept');
    await s.idle('blocked');
  });
  console.log('PASS deepest workspace roots, parent and outside-root denials, root change during pending consent');
  // A broad workspace or monorepo must not swallow an identified subproject.
  mkdirSync(join(workspace,'.git'));
  writeFileSync(join(project,'Client.csproj'),'<Project />');
  for(const [profile,client] of [['wide-workspace',withRoots],['monorepo',form]]) {
    await session(profile,client,async s=>{
      const first=await s.accept({file:clientFile,directory:project,roots:[workspace]});
      await click(s,clientFile,project,first);
      if(client.roots) {
        const {outer}=await s.begin(neighbor,[workspace]);
        await s.result(outer,true);
      } else await s.call('desktop_start',app(neighbor),true);
      await s.idle('granted',project);
    });
  }
  console.log('PASS a project inside a workspace or monorepo never includes its sibling');
}

try {
  assert(process.argv.length<=3 && (basename(exe).toLowerCase()==='quietdesktop.exe' || rust),
    'usage: node test-desktop-consent.mjs [path/to/QuietDesktop.exe | path/to/quiet-rust.exe]');
  for(const path of [fixture,nested,outside,sibling,projectFile,clientFile,neighbor,parentFile])
    mkdirSync(dirname(path),{recursive:true});
  compile(focus,'FocusProbe.cs','/target:exe','/reference:System.Web.Extensions.dll');
  prepareFixtures();
  await observe(focus,exercise);
} finally {
  assert.equal(realpathSync(temp),temp);
  assert.equal(dirname(temp),parent);
  rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
