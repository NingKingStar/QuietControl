// The two direct servers share the real project's acceptance assertions.
// Only their pinned private demo and, on Rust, an isolated viewer are involved.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {inflateSync} from 'node:zlib';
import {observe} from '../../tests/observe.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const stage=realpathSync(process.argv[2]),choice=process.argv[3]??'both';
assert(process.argv.length<=4 && ['rust','cs','both'].includes(choice),'node duel-guards.mjs <stage> [rust|cs|both]');
assert.equal(dirname(stage),realpathSync(join(root,'bin/rust-lab')));
assert.match(basename(stage),/^run-[0-9a-f]{32}$/);
const output=mkdtempSync(join(stage,'guards-'));
const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
function binary(name) {
  const file=join(stage,name);
  assert.equal(realpathSync(file),file);
  return file;
}
const target=binary('QuietDesktop.exe');
const demoHash='998fcf3544d7283a9db2a1812df8816f7d78ed864fe0c435669e7ec35bc7212a';
const source=readFileSync(join(root,'test-desktop-plan.mjs'),'utf8');
const [header,helpers,runner,test,stats]=['const exe=','const countLabel=','async function run(test)',
  'async function acceptance(','function stats(values)'].map(s=>source.indexOf(s));
assert(header>0 && helpers>header && runner>helpers && test>runner && stats>test,'Review changed acceptance boundaries');
const modulePath=join(output,'acceptance.mjs');
writeFileSync(modulePath,source.slice(0,header)+source.slice(helpers,runner)+source.slice(test,stats)+
  '\nexport {acceptance,until,point,countLabel};\n',{flag:'wx'});
const {acceptance,until,point,countLabel}=await import(pathToFileURL(modulePath).href);

// Check the actual PNG, including the blue handle, track and destination ring
// from ChildSurface.cs, before permitting the scripted drag coordinates.
function checkSlider(png) {
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(png.toString('ascii',12,16),'IHDR');
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[640,400]);
  const channels=png[25]===2?3:png[25]===6?4:0;
  assert(channels && png[24]===8 && png[28]===0,'Expected RGB or RGBA 8-bit PNG');
  const pieces=[];
  for(let i=8;i+12<=png.length;){
    const size=png.readUInt32BE(i);
    assert(i+12+size<=png.length);
    if(png.toString('ascii',i+4,i+8)==='IDAT') pieces.push(png.subarray(i+8,i+8+size));
    i+=12+size;
  }
  const stride=640*channels;
  const raw=inflateSync(Buffer.concat(pieces),{maxOutputLength:400*(stride+1)});
  assert.equal(raw.length,400*(stride+1));
  const row=Buffer.alloc(stride);
  for(let y=0;y<=285;y++){
    let i=y*(stride+1),upperLeft=0;
    const f=raw[i++];
    assert(f<=4);
    for(let x=0;x<stride;x++){
      const a=x<channels?0:row[x-channels],b=row[x],c=x<channels?0:row[x-channels];
      const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);
      const p=pa<=pb && pa<=pc?a:pb<=pc?b:c;
      row[x]=raw[i++]+[0,a,b,(a+b)>>1,p][f];
    }
  }
  const near=(x,rgb)=>rgb.every((v,k)=>Math.abs(row[x*channels+k]-v)<15);
  assert(near(120,[255,255,255]) && near(132,[24,101,199]) && near(295,[210,222,238]) &&
    near(501,[24,101,199]),'Unknown slider pixels, refusing drag');
}
function confirm(service,app,exe) {
  const script=String.raw`$ErrorActionPreference='Stop'
    $s=[int]$env:QC_GUARD_SERVER
    $p=[int]$env:QC_GUARD_APP
    $rows=Get-CimInstance Win32_Process -Filter ("ProcessId=$s OR ProcessId=$p")
    $service=$rows | Where-Object ProcessId -eq $s
    $demo=$rows | Where-Object ProcessId -eq $p
    if($service.ParentProcessId -ne [int]$env:QC_GUARD_PARENT -or $service.ExecutablePath -ne $env:QC_GUARD_EXE -or
       $service.CommandLine -cnotmatch '\s--mcp-desktop\s+--interactive\s*$' -or
       $demo.ParentProcessId -ne $s -or $demo.CreationDate -lt $service.CreationDate -or
       $demo.ExecutablePath -ne $env:QC_GUARD_TARGET -or $demo.CommandLine -cnotmatch '\s--child-surface\s*$'){
        throw 'Unexpected server or demo process'
    }
    Start-Sleep -Milliseconds 420`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true,timeout:8000,env:{...process.env,QC_GUARD_SERVER:String(service),QC_GUARD_APP:String(app),
      QC_GUARD_PARENT:String(process.pid),QC_GUARD_EXE:exe,QC_GUARD_TARGET:target}
  });
}
async function released(pid) {
  await until(()=>{
    try {process.kill(pid,0);return false;}
    catch(e){if(e.code==='ESRCH') return true;throw e;}
  },Boolean);
}
function checkViewer(pid) {
  const file=join(stage,'viewer-'+pid+'.jsonl');
  assert.equal(realpathSync(file),file);
  const events=readFileSync(file,'utf8').trim().split(/\r?\n/).map(s=>JSON.parse(s));
  const phases=[];
  for(const e of events) {
    assert(e.pixels>1000 && e.pixels===events[0].pixels);
    if(e.phase==='live') assert(e.layers===1 && e.changed>1000 && e.changed<=e.pixels);
    else assert(['initial','clear'].includes(e.phase) && e.layers===0 && e.changed===0);
    if(phases.at(-1)!==e.phase) phases.push(e.phase);
  }
  assert.deepEqual(phases,['initial','live','clear','live','clear'],'DWM did not clear both sessions');
  return events;
}
async function exercise(host,dir,verify,row){
  const rust=host==='rust';
  const exe=rust?binary('quiet-rust.exe'):target;
  assert.equal(hash(target),demoHash);
  if(rust) assert.equal(hash(exe),hash(join(dirname(stage),'dual-build/release/quiet-rust.exe')));
  const env={...process.env,LOCALAPPDATA:mkdtempSync(join(dir,'profile-')),
    QUIETCONTROL_WATCH_TEST:randomUUID().replaceAll('-','')};
  delete env.QC_DIRECT_WORKFLOW;
  delete env.QUIET_TEST_CASE;
  delete env.QC_VIEWER_TEST;
  if(rust) env.QC_VIEWER_TEST='1';
  const server=spawn(exe,['--mcp-desktop','--interactive'],{cwd:stage,windowsHide:true,env});
  const exited=once(server,'close');
  const timer=setTimeout(()=>{if(server.exitCode===null)server.kill();},60000);
  row.serverPid=server.pid;
  server.stderr.pipe(process.stderr);
  const lines=createInterface({input:server.stdout})[Symbol.asyncIterator]();
  let seq=0,active=0;
  const send=msg=>server.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
  async function rpc(method,params={}){
    send({id:++seq,method,params});
    const line=await lines.next();
    assert(!line.done,'Disconnected on '+(params.name||method));
    const r=JSON.parse(line.value);
    assert(r.jsonrpc==='2.0' && r.id===seq && !r.error,JSON.stringify(r.error));
    return r.result;
  }
  async function call(name,args={},reject=false){
    const r=await rpc('tools/call',{name,arguments:args});
    const part=r.content[0];
    assert.equal(r.isError,reject,name+' '+(part.text||'').slice(0,400));
    if(reject){row.rejected++;return;}
    if(name==='desktop_screenshot'){
      assert(part.type==='image' && part.mimeType==='image/png','Missing demo PNG');
      return Buffer.from(part.data,'base64');
    }
    assert.equal(part.type,'text');
    return JSON.parse(part.text);
  }
  function ready(s) {
    assert(s.pid===active && s.mode==='demo' && s.ready===true && s.isolated===true && s.paused===false);
  }
  async function idle() {
    const s=await call('desktop_status');
    assert(s.mode==='idle' && s.pid===0 && !s.ready && !s.isolated && !s.autoLaunch?.enabled);
  }
  async function begin(){
    const started=await call('desktop_start',{mode:'demo'});
    active=started.pid;
    assert(Number.isSafeInteger(active) && active>0 && active!==server.pid);
    ready(started);
    ready(await call('desktop_status'));
    confirm(server.pid,active,exe);
    verify([server.pid,active]);
    row.appPids.push(active);
    ready(await call('desktop_status'));
    const windows=await until(()=>call('list_windows'),w=>w.length>0);
    assert.equal(windows.length,1);
    const [{window,title,pid,enabled}]=windows;
    assert(window && title==='QuietControl · 子会话实测' && enabled && pid===active);
    const inspect=async()=>{
      const p=await call('inspect_window',{window});
      assert(typeof p.view==='string' && p.view);
      return p;
    };
    if(rust){
      const refresh=()=>call('inspect_window',{window,refreshKnown:true});
      const full=await refresh();
      assert.equal(full.scope,'full','Must rediscover on first read');
      const known=await refresh();
      assert(known.scope==='known' && known.partial && known.view!==full.view);
      const actual=known.rows.map(row=>Object.fromEntries(known.columns.map((key,i)=>[key,row[i]])));
      assert.deepEqual(actual,full.items);
      const auto=await inspect();
      assert(auto.scope==='known' && auto.partial && auto.view!==known.view);
      assert.deepEqual(auto.items,full.items,'Plain inspect must stay compatible');
      const forced=await call('inspect_window',{window,refreshKnown:false});
      assert(!forced.partial && !forced.scope);
      assert.deepEqual(forced.items,full.items);
      for(let i=0;i<8;i++){
        const next=await inspect();
        assert.equal(next.scope,'known');
        assert.deepEqual(next.items,full.items);
      }
      const periodic=await inspect();
      assert(!periodic.partial && !periodic.scope,'Auto reads must rediscover');
      assert.deepEqual(periodic.items,full.items);
      const paged=await call('inspect_window',{window,offset:0});
      assert(!paged.scope && !(await inspect()).scope,'No reuse across pagination');
      await call('inspect_window',{window,refreshKnown:'true'},true);
      assert(!(await inspect()).scope,'Invalid refresh must not preserve the observation');
      row.automaticVerified=true;
      await call('inspect_window',{window,refreshKnown:true,offset:0},true);
      await call('inspect_window',{window,refreshKnown:true,ids:['input']},true);
      const focused=await call('inspect_window',{window,ids:['input']});
      assert.equal(focused.items.length,1);
      assert.equal((await refresh()).scope,'full','Subset must not masquerade as a full page');
      row.refreshVerified=true;
    }
    const initial=await inspect();
    assert.equal(initial.items.find(i=>i.id==='input')?.state,'');
    assert(initial.items.some(i=>i.name==='已点击 0 次，请点击一次'));
    const input=point(initial.items,'input'),counter=point(initial.items,'counter');
    const type=text=>({action:'type',...input,text});
    const click=n=>({action:'click',...counter,expectName:countLabel(n)});
    async function checkedCall(name,args,reject=false){
      if(name==='desktop_plan' && !reject && args.steps.some(s=>s.action==='drag')){
        assert.equal(args.window,window);
        assert.deepEqual(args.steps,[{action:'drag',x:120,y:285,endX:475,endY:285,expectName:'PASS'}]);
        ready(await call('desktop_status'));
        const png=await call('desktop_screenshot',{window});
        writeFileSync(join(dir,'slider.png'),png,{flag:'wx'});
        checkSlider(png);
        const fresh=await inspect();
        assert.notEqual(fresh.view,args.view);
        assert.deepEqual(point(fresh.items,'counter'),counter);
        assert.deepEqual(point(fresh.items,'input'),input);
        assert.equal(fresh.items.find(i=>i.id==='input').state,'QuietControl 42');
        assert(fresh.items.some(i=>i.name===countLabel(1)));
        args={...args,view:fresh.view};
        row.sliderVerified=true;
      }
      return call(name,args,reject);
    }
    return {window,inspect,initial,input,counter,type,click,call:checkedCall};
  }
  try {
    const info=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'duel-guards',version:'1'}});
    assert.equal(info.protocolVersion,'2025-06-18');
    send({method:'notifications/initialized'});
    const list=(await rpc('tools/list')).tools.map(t=>t.name);
    for(const n of ['desktop_start','desktop_status','desktop_stop','list_windows','inspect_window','desktop_plan','desktop_screenshot'])
      assert(list.includes(n));
    await idle();
    const first=await begin();
    await acceptance(first);
    assert(row.sliderVerified);
    ready(await call('desktop_status'));
    assert((await call('desktop_stop')).stopped);
    await idle();
    await released(active);
    row.stopped=true;
    const second=await begin();
    assert.notEqual(first.window,second.window);
    // UIA can synthesize a numeric AutomationId from a new HWND on labels.
    // Never compare those handles across processes. All values, interactive
    // targets, stable IDs and geometry still have to match.
    const stable=items=>items.map(item=>item.xy===null && item.state===null &&
      /^\d+$/.test(item.id) ? {...item,id:'<generated>'} : item);
    assert.deepEqual(stable(second.initial.items),stable(first.initial.items));
    ready(await call('desktop_status'));
    row.restarted=true;
    // This is the disconnect test. No desktop_stop and no replay after EOF.
    server.stdin.end();
    assert.equal((await exited)[0],0);
    await released(active);
    row.releasedOnEOF=true;
    if(rust) row.viewer=checkViewer(server.pid);
  } finally {
    if(!server.stdin.writableEnded)server.stdin.end();
    const force=setTimeout(()=>{if(server.exitCode===null) server.kill();},5000);
    try {await exited;} finally {clearTimeout(force);clearTimeout(timer);}
  }
}
console.log('Guard outputs',output);
for(const host of choice==='both'?['cs','rust']:[choice]){
  const dir=mkdtempSync(join(output,host+'-')),probe=join(dir,'FocusProbe.exe');
  copyFileSync(binary('FocusProbe.exe'),probe);
  const row={host,appPids:[],rejected:0};
  try {
    await observe(probe,(_,verify)=>exercise(host,dir,verify,row));
    row.focus=JSON.parse(readFileSync(join(dir,'focus.json'),'utf8'));
    assert.equal(row.focus.taskIdsTracked,row.focus.taskIds);
    assert.equal(row.focus.unavailable+row.focus.missedChildren,0);
    console.log('PASS',host,'stop + clean restart + EOF',row.viewer??'');
  } catch(e){row.error=e.stack;console.error(host,e.stack);process.exitCode=1;}
  writeFileSync(join(dir,'result.json'),JSON.stringify(row,null,2)+'\n');
}
