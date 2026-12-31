// Run only our own compiled GUI programs inside the server's private desktop.
// All negative cases use an ephemeral profile. --existing-grant is read-only.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,
        symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,relative,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {observe} from '../../tests/observe.mjs';
import {verifyFormSize} from './form-image.mjs';
import {createSampler} from './duel-sampler.mjs';
import {verifyOwner} from './project-process.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const root=realpathSync(resolve(here,'../..'));
const live=process.argv[3]==='--existing-grant';
const bench=process.argv[3]==='--benchmark';
assert.equal(process.argv.length,live||bench?4:3,'node project-check.mjs <stage> [--existing-grant|--benchmark]');
const stage=realpathSync(process.argv[2]);
assert.equal(dirname(stage),realpathSync(join(root,'bin/rust-lab')));
assert.match(basename(stage),/^run-[0-9a-f]{32}$/);
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
function binary(name){
  const f=join(stage,name);
  assert.equal(realpathSync(f),f);
  return f;
}
const rust=binary('quiet-rust.exe'),cs=binary('QuietDesktop.exe'),probe=binary('FocusProbe.exe');
const rustHash=hash(join(dirname(stage),'dual-build/release/quiet-rust.exe'));
assert.equal(hash(rust),rustHash);
assert.equal(hash(cs),'998fcf3544d7283a9db2a1812df8816f7d78ed864fe0c435669e7ec35bc7212a');
const run=mkdtempSync(join(stage,live?'live-project-':bench?'app-bench-':'project-'));
const dir=name=>{const d=join(run,name); mkdirSync(d); assert.equal(realpathSync(d),d); return d;};
const approved=dir('应用 A'),sibling=dir('应用 A2'),other=dir('其他'),home=dir('profile');
const nested=join(approved,'bin');
mkdirSync(nested);
const settings=join(home,'QuietControl','auto-launch.txt');
mkdirSync(dirname(settings));
const grant=live?join(process.env.LOCALAPPDATA,'QuietControl','auto-launch.txt'):undefined;
const before=live?hash(grant):null;
const token=randomUUID().replaceAll('-','').slice(0,15);
const csc=join(process.env.WINDIR,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
function compile(kind,output,source,flags=[]){
  const file=join(output,'QC'+kind+token+'.exe');
  assert(!existsSync(file));
  execFileSync(csc,['/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
    '/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/out:'+file,...flags,source],
    {cwd:run,windowsHide:true,timeout:30000});
  assert.equal(realpathSync(file),file);
  return file;
}
const form=bench?null:compile('Review',nested,join(here,'ProjectForm.cs'));
const counter=compile('Count',approved,join(root,'tests/AutoSurface.cs'),['/define:LIVE_MCP_TEST']);
const binaries=new Map([form,counter].filter(Boolean).map(f=>[f,hash(f)]));
const output={rustHash,live,denied:[],compatible:[],verified:[],autoReadbacks:0,layoutChanges:0};
const app=path=>({mode:'app',path});
function writePolicy(content){
  assert(!live);
  assert.equal(realpathSync(dirname(settings)),join(run,'profile','QuietControl'));
  if(existsSync(settings)) assert(!lstatSync(settings).isSymbolicLink());
  writeFileSync(settings,content);
}
const authorized='v3:projects\nP:'+approved;
const startArguments=['--mcp-desktop','--interactive'];
const envFor=actual=>{
  const env={...process.env};
  if(!actual) env.LOCALAPPDATA=home;
  for(const key of ['QC_DIRECT_WORKFLOW','QUIET_TEST_CASE','QC_VIEWER_TEST','QC_CAPTURE_TEST',
    'QUIETCONTROL_WATCH_TEST','QC_DUEL_TRACE']) delete env[key];
  return env;
};
async function until(check){
  const start=performance.now();
  while(performance.now()-start<7000){
    const result=await check();
    if(result) return result;
    await wait(60);
  }
  assert.fail('Read-only verification timed out');
}
async function released(pid){
  await until(()=>{
    try {process.kill(pid,0);return false;}
    catch(e){if(e.code==='ESRCH')return true; throw e;}
  });
}
function verifyProcess(exe,server,target,child){
  assert.equal(hash(target),binaries.get(target));
  const check=verifyOwner+String.raw`$ErrorActionPreference='Stop'
    $s=[int]$env:QC_VERIFY_SERVICE
    $p=[int]$env:QC_VERIFY_CHILD
    $rows=Get-CimInstance Win32_Process -Filter ("ProcessId=$s OR ProcessId=$p")
    $service=$rows | Where-Object ProcessId -eq $s
    $app=$rows | Where-Object ProcessId -eq $p
    if($service.ParentProcessId -ne [int]$env:QC_VERIFY_PARENT -or $service.ExecutablePath -ne $env:QC_VERIFY_EXE -or
       $service.CommandLine -cnotmatch $env:QC_VERIFY_MODE -or
       $app.CreationDate -lt $service.CreationDate -or $app.ExecutablePath -ne $env:QC_VERIFY_TARGET -or
       $app.CommandLine.Trim() -cne ('"'+$env:QC_VERIFY_TARGET+'"')){throw 'Unexpected server, process or command line'}
    $null=Get-VerifiedOwner $service $app ($env:QC_VERIFY_REMOTE -eq 'yes')
    Start-Sleep -Milliseconds 380`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',check],{
    windowsHide:true,timeout:12000,env:{...process.env,QC_VERIFY_SERVICE:String(server),QC_VERIFY_CHILD:String(child),
      QC_VERIFY_PARENT:String(process.pid),QC_VERIFY_EXE:exe,QC_VERIFY_TARGET:target,QC_VERIFY_REMOTE:exe===rust?'yes':'no',
      QC_VERIFY_MODE:exe===rust?'\\s--mcp-desktop\\s+--interactive\\s+--project\\s*$':'\\s--mcp-desktop\\s+--interactive\\s*$'}
  });
}
async function session(exe,verify,body) {
  assert(!live || exe===rust);
  const args=exe===rust?[...startArguments,'--project']:startArguments;
  const proc=spawn(exe,args,{env:envFor(live),cwd:run,windowsHide:true});
  const done=once(proc,'close');
  const lines=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  proc.stderr.pipe(process.stderr);
  let id=0,active=0,busy=false,wireBytes=0,sampler;
  async function rpc(method,params,notify=false){
    const request={jsonrpc:'2.0',...(!notify?{id:++id}:{}),method,params};
    assert(!busy);
    busy=!notify;
    const bytes=JSON.stringify(request)+'\n';
    wireBytes+=Buffer.byteLength(bytes);
    proc.stdin.write(bytes);
    if(notify) return;
    const line=await lines.next();
    assert(!line.done,'Server disconnected during '+(params.name||method));
    wireBytes+=Buffer.byteLength(line.value)+1;
    const message=JSON.parse(line.value);
    assert.equal(message.id,id,'Unexpected dialog or out-of-order reply');
    assert(!message.error && message.result);
    busy=false;
    return message.result;
  }
  async function call(name,args={},error=false){
    const reply=await rpc('tools/call',{name,arguments:args});
    assert.equal(reply.isError,error,name+' unexpected response: '+reply.content[0]?.text?.slice(0,130));
    const part=reply.content[0];
    if(error) return part.text;
    if(name==='desktop_screenshot')return part;
    return JSON.parse(part.text);
  }
  const state=()=>call('desktop_status');
  async function idle(){
    const s=await state();
    assert(s.mode==='idle' && !s.ready && !s.isolated && !s.paused && s.pid===0);
    return s;
  }
  async function reject(label,a,pattern){
    await idle();
    const failure=await call('desktop_start',a,true);
    assert(failure);
    if(pattern)assert.match(failure,pattern);
    await idle();
    output.denied.push(label);
  }
  async function stop(){
    const pid=active;
    assert(pid>0);
    assert((await call('desktop_stop')).stopped);
    await released(pid);
    active=0;
    await idle();
  }
  async function open(target){
    assert.equal(hash(target),binaries.get(target));
    const current=await idle();
    assert(current.autoLaunch.enabled);
    if(live){
      assert(current.autoLaunch.projects?.some(f=>f.toLowerCase()===root.toLowerCase()),'Missing explicit real project grant');
      assert.equal(hash(grant),before);
    }
    const t=performance.now();
    const started=await call('desktop_start',app(target));
    const elapsed=performance.now()-t;
    active=started.pid;
    assert(Number.isSafeInteger(active) && active>0 && active!==proc.pid);
    verify([proc.pid,active]);
    function ready(s){
      assert(s.mode==='app' && s.path===target && s.pid===active && s.ready===true &&
        s.isolated===true && s.paused===false,'App is not safe to operate');
    }
    ready(started);
    ready(await state());
    if(bench){
      assert(!sampler && target===counter);
      const mode=exe===rust?'rust-project':'cs-project';
      sampler=createSampler(exe,proc.pid,active,target,mode);
      await sampler.sample();
      assert.equal(hash(target),binaries.get(target));
    }else verifyProcess(exe,proc.pid,target,active);
    ready(await state());
    const [{window,title,enabled,pid}]=await until(async()=>{
      const windows=await call('list_windows');
      if(!windows.length) return;
      assert.equal(windows.length,1);
      return windows;
    });
    assert(window && enabled && pid===active);
    assert.equal(title,(target===form?'ProjectForm ':'AutoSurface ')+active);
    const initial=await call('inspect_window',{window});
    assert(!initial.scope && initial.view);
    assert.equal(one(initial,'image').name,target);
    const record={host:exe===rust?'rust':'cs',server:proc.pid,pid,file:basename(target),startMs:+elapsed.toFixed(2)};
    output.verified.push(record);
    const check=async()=>ready(await state());
    return {window,initial,pid,check,record,sampler};
  }
  const timeout=setTimeout(()=>{if(proc.exitCode===null)proc.kill();},90000);
  try{
    const init=await rpc('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'quiet-project-check',version:'1'},capabilities:{}});
    assert(init.serverInfo);
    await rpc('notifications/initialized',{},true);
    const {tools}=await rpc('tools/list',{});
    assert.equal(tools.length,exe===rust&&tools.some(t=>t.name==='desktop_scroll')?11:10);
    const schema=tools.find(x=>x.name==='desktop_start').inputSchema;
    if(exe===rust) assert.deepEqual(schema.properties.mode.enum,['app','existing']);
    await idle();
    verify([proc.pid]);
    await body({call,idle,reject,state,open,stop,wire:()=>wireBytes});
  } finally {
    // Pipe close is also an explicit disconnect test. No retry on uncertain input.
    proc.stdin.end();
    const force=setTimeout(()=>{if(proc.exitCode===null)proc.kill();},5000);
    try {
      assert.equal((await done)[0],0);
      if(active)await released(active);
    } finally {clearTimeout(timeout);clearTimeout(force);await sampler?.close();}
  }
}
function items(p){
  return p.items??p.rows.map(row=>Object.fromEntries(p.columns.map((key,i)=>[key,row[i]])));
}
function one(page,id){
  const matches=items(page).filter(i=>i.id===id);
  assert.equal(matches.length,1,'Not a unique '+id);
  return matches[0];
}
function point(page,id){
  const [x,y]=one(page,id).xy;
  assert(Number.isInteger(x) && Number.isInteger(y) && x>=0 && y>=0 && x<600 && y<240);
  return {x,y};
}
async function count(s,exercise){
  const w=await s.open(counter);
  const {window,initial,check}=w;
  assert.equal(one(initial,'result').name,'0');
  if(exercise)await exercise(w);
  await check();
  const clicked=await s.call('desktop_click',{window,...point(initial,'counter'),readback:true});
  assert(clicked.dispatched);
  assert.equal(one(clicked.page,'result').name,'1');
  const result=await s.call('inspect_window',{window});
  assert.equal(one(result,'result').name,'1');
  await check();
  w.record.result='clicked exactly once';
  return w;
}
async function review(s){
  const {window,initial,pid,check,record}=await s.open(form);
  assert.equal(one(initial,'status').name,'Draft');
  assert(!items(initial).some(i=>i.id==='save'));
  const expected='核对任务 '+pid+' · QuietControl';
  const saved=join(nested,'confirmed-'+pid+'.txt');
  assert(!existsSync(saved));
  await check();
  const typed=await s.call('desktop_type',{window,...point(initial,'entry'),text:expected,readback:true});
  assert(typed.dispatched && typed.page.scope==='known');
  assert.equal(one(typed.page,'entry').state,expected);
  output.autoReadbacks++;
  let page=typed.page;
  // A newly created, removed or recreated child HWND invalidates the fast path.
  for(const present of [true,false,true]){
    await check();
    const change=await s.call('desktop_click',{window,...point(page,'toggle'),readback:true});
    assert(change.dispatched && !change.page.scope && !change.page.partial);
    page=change.page;
    assert.equal(one(page,'status').name,present?'Ready':'Draft');
    assert.equal(items(page).some(i=>i.id==='save'),present);
    assert.equal(one(page,'entry').state,expected);
    output.layoutChanges++;
  }
  await check();
  const shot=await s.call('desktop_screenshot',{window});
  assert(shot.type==='image' && shot.mimeType==='image/png');
  const png=Buffer.from(shot.data,'base64');
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const clientSize=page.clientSize===undefined?[600,240]:page.clientSize;
  verifyFormSize(clientSize);
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],clientSize);
  writeFileSync(join(run,'review-'+pid+'.png'),png,{flag:'wx'});
  const fresh=await s.call('inspect_window',{window});
  assert(!fresh.scope,'Image must end the refresh chain');
  assert.deepEqual(fresh.items,items(page));
  const auto=await s.call('inspect_window',{window});
  assert(auto.scope==='known' && auto.partial);
  assert.deepEqual(auto.items,fresh.items);
  await check();
  const confirmed=expected+' · 确认';
  const accepted=await s.call('desktop_plan',{window,view:auto.view,readback:true,
    steps:[{action:'type',...point(auto,'entry'),text:confirmed},
      {action:'click',...point(auto,'save'),expectName:'Saved'}]});
  assert(accepted.ok && accepted.completed===2 && accepted.attempted===2,accepted.reason);
  assert.equal(one(accepted.page,'entry').state,confirmed);
  assert.equal(one(accepted.page,'status').name,'Saved');
  assert.equal(realpathSync(saved),saved);
  assert.equal(readFileSync(saved,'utf8'),confirmed);
  const final=await s.call('inspect_window',{window,refreshKnown:false});
  assert(!final.scope && one(final,'status').name==='Saved' && one(final,'entry').state===confirmed);
  const recheck=await s.call('inspect_window',{window});
  assert.equal(recheck.scope,'known');
  await wait(3100); // an idle document must be rediscovered, even if HWNDs match
  const rediscovered=await s.call('inspect_window',{window});
  assert(!rediscovered.scope);
  assert.deepEqual(rediscovered.items,final.items);
  await check();
  record.result='typed, changed controls, verified PNG and saved UTF-8';
  record.fileBytes=readFileSync(saved).length;
}
async function temporary(verify){
  const cases=[
    ['disabled','broken'],
    ['v1-local','v1:local'],
    ['v1-folder','v1:folder:'+approved],
    ['v2','v2:projects\n'+approved+'\n'+other],
    ['v3',authorized],
    ['v3-mixed','v3:projects\nL:'+approved+'\nP:'+other],
    ['v3-local','v3:local\nP:'+approved],
    ['bom','\uFEFF'+authorized],
    ['bad-record',authorized+'\nX:'+other],
    ['no-project','v3:projects\nL:'+approved],
    ['too-long',authorized+'\n'+'a'.repeat(65536)],
  ];
  const deployed=new Map();
  await session(cs,verify,async c=>{
    for(const [label,text] of cases){
      writePolicy(text);
      const {autoLaunch,existingProjects}=await c.idle();
      deployed.set(label,{autoLaunch,existingProjects});
    }
    writePolicy(authorized);
    await count(c);
    await c.stop();
  });
  await session(rust,verify,async s=>{
    for(const [label,text] of cases){
      writePolicy(text);
      const read=await s.idle();
      assert.deepEqual(read.autoLaunch,deployed.get(label).autoLaunch,'Grant disagreement on '+label);
      assert.deepEqual(read.existingProjects,deployed.get(label).existingProjects,'Existing permissions differ on '+label);
      output.compatible.push(label);
      if(!read.autoLaunch.enabled) await s.reject(label,app(counter));
    }
    writePolicy(Buffer.concat([Buffer.from(authorized),Buffer.from([255])]));
    await s.reject('non-utf8',app(counter));
    assert.equal(realpathSync(settings),settings);
    unlinkSync(settings);
    await s.reject('missing-file',app(counter));
    assert(!existsSync(settings),'Unexpected authorization write');
    writePolicy(authorized);
    const outside=join(other,basename(counter));
    const prefix=join(sibling,basename(counter));
    copyFileSync(counter,outside);
    copyFileSync(counter,prefix);
    const invalid=join(approved,'not-a-gui.exe'),consoleApp=join(approved,'TestConsole.exe');
    writeFileSync(invalid,'not an executable',{flag:'wx'});
    copyFileSync(probe,consoleApp);
    const badRequests=[
      ['outside',app(outside)],['prefix',app(prefix)],['relative',app(relative(run,counter))],
      ['escape',app(approved+'\\..\\'+basename(other)+'\\'+basename(counter))],
      ['invalid',app(invalid)],['console',app(consoleApp)],['missing',app(join(approved,'absent.exe'))],
      ['trailing-slash',app(counter+'/')],['argument',app(counter+' --quiet')],['ads',app(counter+':named.exe')],
      ['not-exe',app(counter+'.com')],['wildcard',app(join(approved,'*.exe'))],['null',app(null)],
      ['consent',{...app(counter),consent:true}],['directory',{...app(counter),cwd:other}],
      ['arguments',{...app(counter),args:[]}],['existing',{mode:'existing',pid:process.pid}],
      ['pick',{mode:'pick'}],['demo',{mode:'demo'}]
    ];
    for(const [label,a] of badRequests) await s.reject(label,a);
    const link=join(approved,'alias');
    symlinkSync(other,link,'junction');
    try{
      assert(lstatSync(link).isSymbolicLink() && realpathSync(link)===other);
      await s.reject('junction',app(join(link,basename(counter))),/路径/);
    }finally{
      if(lstatSync(link).isSymbolicLink())unlinkSync(link);
    }
    const alias=join(approved,'linked.exe');
    linkSync(outside,alias);
    await s.reject('hardlink',app(alias),/路径/);
    // Do not hold the grant open for the lifetime of an application.
    const w=await count(s,async ({check})=>{
      await s.call('desktop_start',app(counter),true);
      await check();
      await session(rust,verify,async second=>{
        await second.reject('duplicate-name',app(counter),/同名/);
        await wait(450);
      });
      await check();
    });
    writePolicy('v3:projects\nP:'+other);
    const paused=await s.state();
    assert(paused.paused && !paused.ready && !paused.isolated && paused.pid===w.pid);
    await s.call('inspect_window',{window:w.window},true);
    writePolicy(authorized);
    assert((await s.state()).paused,'Grant changes cannot revive paused input');
    await s.stop();
    output.revocation=true;
    await s.reject('not-allowed-after-revoke',app(outside));
    await review(s);
    await s.stop();
    writePolicy('v3:projects\nP:'+other+'\nL:'+approved);
    await count(s); // launch-only records still allow app mode
    await s.stop();
    writePolicy(authorized);
  });
  await session(rust,verify,async s=>{
    await count(s); // deliberate EOF with an app still running
  });
  assert.equal(readFileSync(settings,'utf8'),authorized);
  output.privateProfilePreserved=true;
}

const rounds=4,iterations=16;
const quantile=(input,p)=>{
  const values=[...input].sort((a,b)=>a-b);
  const index=(values.length-1)*p;
  const a=values[Math.floor(index)],b=values[Math.ceil(index)];
  return +(a+(b-a)*(index%1)).toFixed(3);
};
async function measureProject(verify){
  writePolicy(authorized);
  for(let i=1;i<=rounds;i++){
    for(const exe of i%2?[cs,rust]:[rust,cs]){
      await session(exe,verify,async s=>{
        const {window,initial,check,record,sampler:helper}=await s.open(counter);
        try{
          assert.equal(one(initial,'result').name,'0');
          let hits=0;
          const task=async n=>{
            const t=performance.now();
            const before=await s.call('inspect_window',{window});
            assert.equal(one(before,'result').name,String(n-1));
            const change=await s.call('desktop_click',{window,...point(before,'counter'),readback:true});
            assert(change.dispatched && one(change.page,'result').name===String(n));
            const after=await s.call('inspect_window',{window});
            assert.equal(one(after,'result').name,String(n));
            for(const p of [before,change.page,after]) if(p.scope==='known') hits++;
            return performance.now()-t;
          };
          await task(1);
          const idle=await helper.sample();
          const waitStart=performance.now();
          await wait(2000);
          const still=await helper.sample();
          record.idleMs=performance.now()-waitStart;
          record.idleCpuMs=still.cpuMs-idle.cpuMs;
          // Independent status requests also include the current authorization
          // check, process liveness, current desktop and the IPC round trip.
          const checks=[];
          for(let k=0;k<32;k++){
            const t=performance.now();
            await check();
            checks.push(performance.now()-t);
          }
          record.statusMs=quantile(checks,.5);
          const first=await helper.sample();
          const wire=s.wire(),times=[];
          hits=0;
          for(let n=2;n<=iterations+1;n++)times.push(await task(n));
          const bytes=s.wire()-wire;
          const last=await helper.sample();
          const result=await s.call('inspect_window',exe===rust?{window,refreshKnown:false}:{window});
          assert(!result.scope && one(result,'result').name===String(iterations+1));
          assert(exe===rust?hits>0:hits===0);
          await check();
          Object.assign(record,{round:i,iterations,hits,times,privateMiB:last.privateMiB,
            commitMiB:last.commitMiB,controllerCpuMs:last.cpuMs-first.cpuMs,
            targetCpuMs:last.appCpuMs-first.appCpuMs,bytesPerTask:bytes/iterations,
            ms:quantile(times,.5),p95:quantile(times,.95),result:'verified every count'});
          console.log(i,record.host,'PASS',iterations,'clicks',record.ms,'ms median',hits,'auto reads');
        }finally{await helper.close();}
        await s.stop();
      });
    }
  }
  output.benchmark=['cs','rust'].map(host=>{
    const rows=output.verified.filter(r=>r.host===host);
    assert.equal(rows.length,rounds);
    const timings=rows.flatMap(r=>r.times);
    const summary={host,iterations:timings.length,ms:quantile(timings,.5),p95:quantile(timings,.95)};
    for(const key of ['startMs','privateMiB','commitMiB','idleCpuMs','controllerCpuMs','targetCpuMs','statusMs','bytesPerTask'])
      summary[key]=quantile(rows.map(r=>r[key]),.5);
    return summary;
  });
  console.table(output.benchmark);
  assert.equal(readFileSync(settings,'utf8'),authorized);
}

console.log('Project check',run);
await observe(probe,async (_,verify)=>{
  if(bench)await measureProject(verify);
  else if(live){
    await session(rust,verify,async s=>{
      await count(s);
      await s.stop();
      await review(s);
      await s.stop();
    });
    await session(rust,verify,async s=>{await count(s);});
    output.existingGrantUnchanged=hash(grant)===before;
    assert(output.existingGrantUnchanged);
  }else await temporary(verify);
});
output.focus=JSON.parse(readFileSync(join(stage,'focus.json'),'utf8'));
copyFileSync(join(stage,'focus.json'),join(run,'focus.json'));
const f=output.focus;
// Keep partial observations available for diagnosis. The aggregator only
// accepts results.json, written after all attribution assertions pass.
writeFileSync(join(run,'observations.json'),JSON.stringify(output,null,2)+'\n',{flag:'wx'});
assert.equal(f.taskIds,f.taskIdsTracked);
assert.equal(f.missedChildren+f.unavailable,0);
for(const key of ['fgSamples','focusSamples','fgEvents','focusEvents'])assert.equal(f[key].unknown,0);
assert.equal(output.layoutChanges,bench?0:3);
assert.equal(output.autoReadbacks,bench?0:1);
assert.equal(output.verified.length,bench?rounds*2:live?3:5);
assert.equal(hash(rust),rustHash);
writeFileSync(join(run,'results.json'),JSON.stringify(output,null,2)+'\n',{flag:'wx'});
console.log('PASS',JSON.stringify({existingGrant:live,grants:output.compatible.length,blocked:output.denied.length,
  verified:output.verified.length,changedLayouts:output.layoutChanges,revocation:output.revocation,disconnect:!bench}));
