// node test-desktop-existing.mjs [path/to/development/QuietDesktop.exe]
// No installed service, user profile, input desktop windows, or real applications.
// Layer 1 checks an unmodified server. Layer 2 uses current sources, with ONLY
// GetForegroundWindow replaced at build time. Both use real GUI twins and UIA.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {observe} from './tests/observe.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const parent=realpathSync(tmpdir());
const temp=mkdtempSync(join(parent,'qc-existing-'));
const run=randomUUID().replaceAll('-','');
const folder=join(temp,'project');
const fixture=join(folder,'bin','Fixture'+run+'.exe');
const other=join(folder,'bin','Other'+run+'.exe');
const profile=join(temp,'profile');
const settings=join(profile,'QuietControl','auto-launch.txt');
const output=join(temp,'server');
const simulated=join(temp,'simulated');
const setSignal=pid=>writeFileSync(join(simulated,'foreground.txt'),String(pid));
const host=join(temp,'ExistingHost.exe');
const focus=join(temp,'FocusProbe.exe');
const system=process.env.SystemRoot;
const framework=join(system,'Microsoft.NET','Framework64','v4.0.30319');
const env={
  SystemRoot:system,WINDIR:system,PATH:join(system,'System32'),
  LOCALAPPDATA:profile,APPDATA:profile,USERPROFILE:profile,HOME:profile,TEMP:temp,TMP:temp,
  QUIETCONTROL_WATCH_TEST:run
};
const options={windowsHide:true,cwd:temp,env};
const buildOpts={...options,stdio:'inherit',timeout:30000};
function compile(exe,...args) {
  execFileSync(join(framework,'csc.exe'),['/nologo','/platform:x64','/codepage:65001','/utf8output',
    '/optimize+','/out:'+exe,...args],buildOpts);
}
function build() {
  assert(process.argv.length<=3,'usage: node test-desktop-existing.mjs [path/to/development/QuietDesktop.exe]');
  for(const dir of [profile,dirname(fixture),join(folder,'.git'),simulated]) mkdirSync(dir,{recursive:true});
  if(process.argv[2]) {
    const file=resolve(process.argv[2]);
    assert.equal(basename(file).toLowerCase(),'quietdesktop.exe');
    mkdirSync(output);
    copyFileSync(file,join(output,'QuietDesktop.exe'));
  } else {
    const ps=join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
    execFileSync(ps,['-NoProfile','-NonInteractive','-File','build.ps1','-OutputDirectory',output],
      {...buildOpts,cwd:root,timeout:120000});
  }
  compile(host,'/target:exe',join(root,'tests','ExistingHost.cs'));
  compile(focus,'/target:exe','/r:System.Web.Extensions.dll',join(root,'tests','FocusProbe.cs'));
  compile(fixture,'/target:winexe','/r:System.Windows.Forms.dll','/r:System.Drawing.dll',join(root,'tests','AutoSurface.cs'));
  copyFileSync(fixture,other);

  // No environment flag or test hook in the shipped program. Assert the exact
  // declaration before replacing it in the temporary source copy.
  const source=readFileSync(join(root,'Engine.cs'),'utf8');
  const native='[DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();';
  assert.equal(source.split(native).length,2,'review Engine.GetForegroundWindow before testing');
  const engine=join(simulated,'Engine.cs');
  writeFileSync(engine,source.replace(native,'internal static IntPtr GetForegroundWindow() { return ExistingForeground.Read(); }'));
  const refs=['WindowsBase','PresentationCore','PresentationFramework','UIAutomationClient','UIAutomationTypes'];
  compile(join(simulated,'QuietDesktop.exe'),'/target:winexe','/define:DESKTOP_SERVER','/link:'+join(root,'Interop.UIA.dll'),
    '/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.Web.Extensions.dll','/r:System.Xaml.dll',
    ...refs.map(name=>'/r:'+join(framework,'WPF',name+'.dll')),
    ...readdirSync(root).filter(f=>f.endsWith('.cs') && f!=='Engine.cs').map(f=>join(root,f)),
    engine,join(root,'tests','ExistingForeground.cs'));
}

async function withHost(kind,audit,task) {
  const child=kind==='app'?spawn(join(output,'QuietDesktop.exe'),['--mcp-desktop','--interactive'],options)
    :spawn(host,kind==='fixtures'?[]:['--'+kind],options);
  const done=once(child,'close');
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const timeout=setTimeout(()=>child.kill(),kind==='fixtures'?120000:30000);
  child.stderr.pipe(process.stderr);
  audit([child.pid]);
  async function read() {
    const line=await lines.next();
    assert(!line.done,'private test helper disconnected');
    return JSON.parse(line.value);
  }
  try {
    await task(read,line=>child.stdin.write(line+'\n'),child.pid);
  } finally {
    child.stdin.end();
    const force=setTimeout(()=>child.kill(),6000);
    try { assert.equal((await done)[0],0,'private process did not shut down cleanly'); }
    finally {clearTimeout(force);clearTimeout(timeout)}
  }
}

async function client({foreground,app=false},status,audit,test) {
  if(foreground) setSignal(foreground);
  await withHost(app?'app':foreground?'simulated':'server',audit,async(read,write,hostPid)=>{
    const pid=app?hostPid:await read();
    audit([pid]);
    await status('tracking server '+pid);
    let seq=0;
    const send=body=>write(JSON.stringify({jsonrpc:'2.0',...body}));
    async function rpc(method,params={},decision) {
      const id='request-'+(++seq);
      send({id,method,params});
      let reply=await read();
      if(decision) {
        assert.equal(reply.method,'elicitation/create',JSON.stringify(reply));
        const {message,requestedSchema}=reply.params;
        assert.deepEqual(requestedSchema,{type:'object',properties:{}});
        assert(message.includes(fixture) && message.includes('PID '+params.arguments.pid));
        assert(message.split(/\r?\n/).some(line=>line.endsWith(folder)));
        assert(!existsSync(settings),'premature grant');
        send({id:reply.id,result:{action:decision,content:{}}});
        reply=await read();
      }
      assert.equal(reply.jsonrpc,'2.0');
      assert.equal(reply.id,id,JSON.stringify(reply));
      assert(!reply.error,JSON.stringify(reply.error));
      return reply.result;
    }
    async function call(name,args={},fail=false,decision) {
      const result=await rpc('tools/call',{name,arguments:args},decision);
      assert.equal(result.content.length,1);
      const item=result.content[0];
      assert.equal(item.type,'text');
      assert.equal(result.isError,fail,item.text);
      assert(item.text);
      return fail?item.text:JSON.parse(item.text);
    }
    async function idle(granted=false) {
      const s=await call('desktop_status');
      assert.deepEqual([s.mode,s.pid,s.ready,s.paused,s.isolated],['idle',0,false,false,false]);
      assert.deepEqual(s.existingProjects,granted?[folder]:[]);
      assert.equal(s.autoLaunch.enabled,granted);
      if(granted) assert.deepEqual(s.autoLaunch.projects,[folder]);
      assert.equal(existsSync(settings),granted);
    }
    const info=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{elicitation:{form:{}}},
      clientInfo:{name:'private-existing-test',version:'1'}});
    assert.equal(info.serverInfo.name,'quiet-desktop');
    send({method:'notifications/initialized'});
    const {tools}=await rpc('tools/list');
    assert.equal(tools.length,10);
    const fields=tools.find(t=>t.name==='desktop_start').inputSchema.properties;
    assert(fields.mode.enum.includes('existing') && fields.mode.enum.includes('app'));
    assert.equal(fields.pid.type,'integer');
    await test({call,idle,pid});
    assert.deepEqual(await rpc('ping'),{});
  });
}

async function exercise(status,audit) {
  await withHost('fixtures',audit,async(read,write)=>{
    const [first,second,signal]=await read();
    assert.notEqual(first,second);
    audit([first,second]);
    await status('tracking private GUI twins');
    const target={mode:'existing',path:fixture,pid:first};
    async function twins() {
      write('check');
      const pair=await read();
      assert.deepEqual(pair.slice(0,2),[first,second],'original windows must survive detach and MCP EOF');
    }
    async function attach(call,pid=first,decision) {
      const started=await call('desktop_start',{...target,pid},false,decision);
      for(const state of [started,await call('desktop_status')]) {
        assert.deepEqual([state.mode,state.pid,state.path,state.ready,state.isolated,state.paused],
          ['existing',pid,fixture,true,false,false],state.status);
      }
      await twins();
      const rows=await call('list_windows');
      assert(rows.length && rows.every(w=>w.pid===pid));
      const chosen=rows.find(w=>w.enabled && w.title==='AutoSurface '+pid);
      assert(chosen,'missing expected fixture');
      return chosen.window;
    }
    async function inspect(call,window,count) {
      const {view,items}=await call('inspect_window',{window});
      assert(view && items.some(row=>row.id==='image' && row.name===fixture));
      assert(items.some(row=>row.id==='result' && row.name===String(count)),JSON.stringify(items));
      const button=items.find(row=>row.id==='counter' && row.name==='Count');
      assert(button && button.action==='点击' && button.token);
      return {window,view,steps:[{token:button.token,action:button.action,expectName:String(count+1)}]};
    }

    await client({},status,audit,async({call,idle,pid})=>{
      await idle();
      for(const bad of [{path:other},{pid},{pid:0},{pid:String(first)},{pid:undefined},{approved:true}]) {
        await call('desktop_start',{...target,...bad},true);
        await idle();
      }
      assert.equal(signal,0,'expected no foreground on private desktop');
      const error=await call('desktop_start',target,true);
      assert.match(error,/无法确认目标在后台/);
      await idle();
    });
    await twins();
    console.log('PASS unmodified server rejected wrong pid/path and unknown foreground without a grant');

    // The foreground signal alone is simulated from here on. The guard must
    // still block the designated foreground twin, even after project consent.
    await client({foreground:second},status,audit,async({call,idle})=>{
      await idle();
      await call('desktop_start',target,true,'decline');
      await idle();
      await call('desktop_start',target,true);
    });
    await client({foreground:second},status,audit,async({call,idle})=>{
      await idle();
      const window=await attach(call,first,'accept');
      const original=await inspect(call,window,0);
      await call('desktop_start',target,true);
      await call('desktop_screenshot',{window},true);
      await call('desktop_click',{window,x:50,y:80},true);
      await call('desktop_type',{window,x:50,y:80,text:'x'},true);
      await call('desktop_drag',{window,x:50,y:80,endX:60,endY:90},true);
      await call('desktop_plan',{...original,steps:[{action:'点击',x:50,y:80,expectName:'1'}]},true);
      const plan=await inspect(call,window,0);
      await call('desktop_plan',original,true);
      const result=await call('desktop_plan',plan);
      assert(result.ok && result.completed===1 && result.attempted===1,JSON.stringify(result));
      await call('desktop_plan',plan,true);
      const next=await inspect(call,window,1);
      // Change the read-only signal between inspection and dispatch. The
      // target must stay paused even after the simulated conflict is gone.
      setSignal(first);
      await call('desktop_plan',next,true);
      setSignal(second);
      const paused=await call('desktop_status');
      assert.deepEqual([paused.pid,paused.ready,paused.paused],[first,false,true]);
      await call('list_windows',{},true);
      assert.deepEqual(await call('desktop_stop'),{stopped:true,detached:true});
      await idle(true);
      await twins();
      await call('desktop_start',{...target,pid:second},true);
      await call('desktop_start',{...target,path:other},true);
      await idle(true);
      const again=await attach(call);
      await call('inspect_window',{window},true);
      await inspect(call,again,1);
      // Disconnect with the window still attached.
    });
    await twins();
    await client({foreground:first},status,audit,async({call,idle})=>{
      await idle(true);
      await call('desktop_start',target,true);
      await inspect(call,await attach(call,second),0);
    });
    await twins();
    await client({foreground:second},status,audit,async({call,idle})=>{
      await idle(true);
      await inspect(call,await attach(call),1);
      await call('desktop_stop');
      await idle(true);
    });
    await twins();
    console.log('PASS simulated foreground, real UIA: consent, PID scoping, token-only click, latched pause, detach and EOF');
  });
  // All private helpers and both twins have exited. Use the unmodified server
  // normally so it creates its own isolated desktop. Reuse only the profile.
  await client({app:true},status,audit,async({call,idle})=>{
    await idle(true);
    const launched=await call('desktop_start',{mode:'app',path:other});
    const {pid}=launched;
    audit([pid]);
    await status('tracking isolated app '+pid);
    for(const s of [launched,await call('desktop_status')])
      assert.deepEqual([s.mode,s.pid,s.path,s.ready,s.isolated,s.paused],['app',pid,other,true,true,false],s.status);
    let window;
    for(let i=0;i<60 && !window;i++) {
      await delay(80);
      const rows=await call('list_windows');
      assert(rows.every(w=>w.pid===pid));
      window=rows.find(w=>w.enabled && w.title==='AutoSurface '+pid)?.window;
    }
    assert(window,'missing isolated AutoSurface');
    const inspect=async()=>(await call('inspect_window',{window})).items;
    const before=await inspect();
    assert.equal(before.find(i=>i.id==='image')?.name,other);
    assert.equal(before.find(i=>i.id==='result')?.name,'0');
    const [x,y]=before.find(i=>i.id==='counter' && i.name==='Count').xy;
    assert((await call('desktop_click',{window,x,y})).dispatched);
    assert.equal((await inspect()).find(i=>i.id==='result')?.name,'1');
    assert.deepEqual(await call('desktop_stop'),{stopped:true});
    await idle(true);
  });
  console.log('PASS unmodified server reused the project grant for an isolated app, clicked, read back and stopped');
}

try {
  build();
  await observe(focus,exercise);
} finally {
  assert.equal(realpathSync(temp),temp);
  assert.equal(dirname(temp),parent);
  rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
