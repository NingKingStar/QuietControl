// Exercise the project's unmodified task functions against both stdio services.
// Every case gets new binaries, output files, authorities and a focus observer.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,existsSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {observe} from '../../tests/observe.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const stage=realpathSync(process.argv[2]);
assert.equal(dirname(stage),realpathSync(join(root,'bin/rust-lab')));
assert.match(basename(stage),/^run-[0-9a-f]{32}$/);
const available=['order','twins','wpf','grid','note','guards','color','font','modal','files'];
const args=process.argv.slice(3);
const engine=['rust','cs','both'].includes(args[0])?args.shift():'both';
const roundArg=args[0]?.startsWith('--round=')?args.shift():'--round=1';
assert(/^--round=[1-5]$/.test(roundArg),'Expected --round=1 through --round=5');
const round=Number(roundArg.split('=')[1]);
const fontFields=args[0]==='--font-fields';
if(fontFields) {
  args.shift();
  assert.deepEqual(args,['font'],'--font-fields requires an explicit font task');
}
const probe=args[0]?.startsWith('--dialog=')?args.shift().slice(9):null;
const hung=probe==='hung' || probe==='disabled';
const stopExpected=Symbol('single blocked button');
if(probe!==null){
  assert(['slow','loading','hung','disabled'].includes(probe));
  assert.deepEqual(args,['files'],'Dialog tests only support the files task');
}
const cases=args.length?args:available;
assert(cases.every(c=>available.includes(c)) && new Set(cases).size===cases.length,
  'Usage: node duel-workflows.mjs <stage> [rust|cs|both] [--round=1] [--font-fields] [order twins wpf grid note guards color font modal files]');
const digest=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const tools=['WorkflowHost.exe','FocusProbe.exe'];
if(engine!=='cs') tools.push('quiet-rust.exe');
const hashes={};
for(const name of tools){
  const file=join(stage,name);
  assert.equal(file,realpathSync(file));
  hashes[name]=digest(file);
}
if(engine!=='cs') assert.equal(hashes['quiet-rust.exe'],
  digest(join(dirname(stage),'dual-build/release/quiet-rust.exe')),'Stale Rust build');
const delayed=join(stage,'delayed.sha256');
assert.equal(existsSync(delayed),!!probe,'Use a separate -DelayDialog build for --dialog=slow|loading|hung|disabled');
if(probe) assert.equal(readFileSync(delayed,'ascii'),hashes['WorkflowHost.exe'].toUpperCase());

// Select only imports and scenario declarations, never the original CLI or
// launcher. Fail closed if a future edit changes the boundaries.
const suite=mkdtempSync(join(stage,fontFields?'font-fields-':probe?'dialog-'+probe+'-':'flows-'));
const tests=join(root,'tests');
const source=readFileSync(join(tests,'workflows.mjs'),'utf8');
const header=source.indexOf('const rounds=');
const start=source.indexOf('async function until('),end=source.indexOf('function sample(pids)');
assert(header>0 && start>header && end>start,'Review changed tests/workflows.mjs boundaries');
writeFileSync(join(suite,'cases.mjs'),source.slice(0,header)+source.slice(start,end)+
  '\nexport {until,newWindow,order,twins,dialog,memo,guards};\n',{flag:'wx'});
for(const name of ['grid.mjs','wpf.mjs']) copyFileSync(join(tests,name),join(suite,name));
const load=name=>import(pathToFileURL(join(suite,name)).href);
const {until,newWindow,order,twins,dialog,memo,guards}=await load('cases.mjs');
const tasks={order,twins,guards,grid:(await load('grid.mjs')).grid,wpf:(await load('wpf.mjs')).wpf,
  color:dialog,font:dialog,modal:memo,files:memo,note:memo};
const save=(file,data)=>writeFileSync(file,JSON.stringify(data,null,2)+'\n');
const ms=t=>+(performance.now()-t).toFixed(2);
const gone=pid=>{
  try {process.kill(pid,0);return false;}
  catch(e){if(e.code==='ESRCH') return true;throw e;}
};

function confirm(service,app,exe,target,rust) {
  const cmd=String.raw`$ErrorActionPreference='Stop'
    $s=[int]$env:QC_RUN_SERVICE
    $p=[int]$env:QC_RUN_FIXTURE
    $list=Get-CimInstance Win32_Process -Filter ("ProcessId=$s OR ProcessId=$p")
    $server=$list | Where-Object ProcessId -eq $s
    $child=$list | Where-Object ProcessId -eq $p
    $suffix=if($env:QC_RUN_KIND -eq 'rust'){'\s--mcp-desktop\s+--interactive\s*$'}else{'\s--mcp-desktop\s*$'}
    if($server.ParentProcessId -ne [int]$env:QC_RUN_PARENT -or $server.ExecutablePath -ne $env:QC_RUN_EXE -or
       $server.CommandLine -cnotmatch $suffix -or $child.ParentProcessId -ne $s -or
       $child.CreationDate -lt $server.CreationDate -or $child.ExecutablePath -ne $env:QC_RUN_TARGET -or
       $child.CommandLine -cnotmatch '\s--child-surface\s*$'){throw 'Wrong workflow processes'}
    Start-Sleep -Milliseconds 420`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{
    windowsHide:true,timeout:8000,env:{...process.env,QC_RUN_SERVICE:String(service),QC_RUN_FIXTURE:String(app),
      QC_RUN_PARENT:String(process.pid),QC_RUN_EXE:exe,QC_RUN_TARGET:target,QC_RUN_KIND:rust?'rust':'cs'}
  });
}

async function exercise(row,dir,verify){
  const {kind,host}=row,rust=host==='rust',target=join(dir,'WorkflowHost.exe');
  const exe=rust?join(dir,'quiet-rust.exe'):target;
  const env={...process.env,LOCALAPPDATA:mkdtempSync(join(dir,'profile-')),QUIET_TEST_CASE:kind,
    QUIETCONTROL_WATCH_TEST:randomUUID().replaceAll('-','')};
  delete env.QC_DIRECT_WORKFLOW;
  delete env.QC_TEST_DIALOG;
  if(probe) env.QC_TEST_DIALOG=probe;
  if(rust) env.QC_DIRECT_WORKFLOW='1';
  const started=performance.now();
  const child=spawn(exe,rust?['--mcp-desktop','--interactive']:['--mcp-desktop'],{cwd:dir,env,windowsHide:true});
  const exit=once(child,'close');
  child.stderr.pipe(process.stderr);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const watchdog=setTimeout(()=>{row.timeout=true;if(child.exitCode===null)child.kill();},50000);
  let id=0,pending=false,app=0;
  row.servicePid=child.pid;
  const send=message=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  async function rpc(method,params={}){
    assert(!pending,'Outstanding request');
    pending=true;
    send({id:++id,method,params});
    const line=await lines.next();
    assert(!line.done,'Disconnected during '+(params.name||method));
    const r=JSON.parse(line.value);
    assert(r.jsonrpc==='2.0' && r.id===id,'Wrong response ID');
    pending=false;
    assert(!r.error,JSON.stringify(r.error));
    return r.result;
  }
  async function call(name,args={},mode){
    const op={name,mode};
    row.trace.push(op);
    const t=performance.now();
    const r=await rpc('tools/call',{name,arguments:args});
    op.ms=ms(t);
    op.isError=r.isError;
    const part=r.content[0];
    if(mode==='png'){
      assert(!r.isError && part.type==='image' && part.mimeType==='image/png','Preview unavailable');
      const png=Buffer.from(part.data,'base64');
      assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      op.pngBytes=png.length;
      writeFileSync(join(dir,'frame-'+id+'.png'),png,{flag:'wx'});
      return png;
    }
    const text=part.text;
    assert.equal(typeof text,'string',name+' should return text');
    op.bytes=Buffer.byteLength(text);
    if(hung && name==='desktop_click'){
      // The test fixture sleeps for 8 seconds before showing anything.
      // Never allow a second send or an additional read of the target.
      assert.equal(mode,'transition');
      assert.equal(r.isError,true);
      const budget=probe==='disabled'?5000:3000;
      assert(op.ms>=budget-200 && op.ms<budget+1700,'Unexpected button timeout '+op.ms);
      if(rust){
        const reply=JSON.parse(text);
        assert(reply.dispatched && reply.verified===false && reply.hint.includes('勿重复'));
        assert.match(reply.readbackError,/按钮超时/);
      } else assert.match(text,/应用未响应.*勿重试/);
      op.timeoutVerified=true;
      throw stopExpected;
    }
    if(mode==='blocked'){
      assert.equal(r.isError,true,'Unsafe action accepted by '+name);
      op.blocked=text.slice(0,180);
      return text;
    }
    if(r.isError && mode==='transition'){
      assert(text.startsWith('{'),name+' '+text);
      const change=JSON.parse(text);
      assert(change.dispatched && change.verified===false && change.readbackError && change.hint.includes('勿重复'));
      op.phase=change.phase;
      if(change.readbackError.includes('超时')){
        op.timedOut=true;
        throw new Error(name+' timed out after dispatch. No replay.');
      }
      return change;
    }
    assert.equal(r.isError,false,name+' '+(r.isError?text:''));
    const value=JSON.parse(text);
    if(name==='list_windows'){
      assert(value.every(w=>w.pid===app && typeof w.window==='string' && w.window),'Wrong window owner');
      op.windows=value.length;
    }
    // Do not log the contents of native file dialogs.
    if(name==='inspect_window'){
      const items=value.items??unpackKnown(value);
      op.count=items.length;
      if(kind!=='files') op.ids=items.map(i=>i.id).filter(Boolean).slice(0,24);
    }
    if(name==='desktop_plan') Object.assign(op,{ok:value.ok,attempted:value.attempted,
      completed:value.completed,reason:value.reason});
    return value;
  }
  const isIdle=s=>s.mode==='idle' && s.pid===0 && !s.ready && !s.isolated && !s.autoLaunch?.enabled;
  const isReady=s=>s.mode==='demo' && s.pid===app && s.ready===true && s.isolated===true && s.paused===false;
  try {
    const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'duel-flows',version:'1'}});
    assert.equal(init.protocolVersion,'2025-06-18');
    row.server=init.serverInfo;
    send({method:'notifications/initialized'});
    const list=(await rpc('tools/list')).tools.map(t=>t.name);
    for(const name of ['desktop_status','list_windows','inspect_window','desktop_plan']) assert(list.includes(name));
    if(rust) assert(isIdle(await call('desktop_status')),'Expected an idle Rust service');
    const initial=rust?await call('desktop_start',{mode:'demo'}):await call('desktop_status');
    assert(Number.isSafeInteger(initial.pid) && initial.pid>0 && initial.pid!==child.pid,'Missing fixture PID');
    row.appPid=app=initial.pid;
    assert(isReady(initial),'Expected isolated demo');
    verify([app,child.pid]);
    row.readyMs=ms(started);
    confirm(child.pid,app,exe,target,rust);
    row.processVerified=true;
    assert(isReady(await call('desktop_status')),'Session changed');
    const find=performance.now();
    const window=kind==='twins'?await until(()=>call('list_windows'),rows=>
      rows.length===2 && rows.every(r=>r.enabled && r.pid===app && r.title==='订单录入测试')):
      await newWindow(call,app);
    row.findMs=ms(find);
    const original=process.cwd();
    const t=performance.now();
    process.chdir(dir);
    // Optional comparison only. Keep the original receipt window, duplicate
    // ID handling, DPI rounding and final value assertions in both arms.
    let originalDialog=fontFields;
    const targeted=async(name,args={},mode)=>{
      if(name==='desktop_click') originalDialog=false;
      if(originalDialog && name==='inspect_window' && args.window===window){
        args={...args,ids:['1001','1']};
        row.filtered=(row.filtered??0)+1;
      }
      return call(name,args,mode);
    };
    try {
      row.result=await tasks[kind](fontFields?targeted:call,window,app,round-1,kind);
      if(fontFields) assert.equal(row.filtered,2);
    }
    catch(error){
      if(error!==stopExpected) throw error;
      row.result={timeoutVerified:true};
    }
    finally {process.chdir(original);row.actionMs=ms(t);}
    if(probe){
      const file=join(dir,'memo-'+app+'.txt');
      assert.deepEqual(readFileSync(file+'.save'),Buffer.from([1]));
      const clicks=row.trace.filter(t=>t.name==='desktop_click');
      if(hung){
        assert(row.result.timeoutVerified && clicks.length===1 && clicks[0].timeoutVerified);
        assert(!existsSync(file) && !existsSync(file+'.open'));
        if(!rust) await until(()=>gone(app),Boolean);
      } else {
        assert(row.result.reopened);
        assert.deepEqual(readFileSync(file+'.open'),Buffer.from([1]));
        const transitions=clicks.filter(t=>t.mode==='transition');
        assert.equal(transitions.length,4);
        const minimum=probe==='loading'?3200:1500;
        assert(transitions[0].ms>=minimum && transitions[2].ms>=minimum);
      }
      row.dialogProbe=probe;
    }
    row.exact=row.result.exact!==false;
    // Outside the action timer, verify compact native re-reads and require
    // full discovery for complex grids and virtualized WPF controls.
    if(rust && ['order','grid','wpf'].includes(kind)){
      assert(isReady(await call('desktop_status')));
      const full=await call('inspect_window',{window,refreshKnown:false});
      const next=await call('inspect_window',{window,refreshKnown:true});
      assert.notEqual(next.view,full.view);
      assert.equal(next.scope,kind==='order'?'known':'full');
      assert.equal(next.nextOffset,full.nextOffset);
      const items=next.scope==='full'?next.items:unpackKnown(next);
      assert.deepEqual(items,full.items,'Refresh changed the verified result');
      row.refreshScope=next.scope;
    }
  } catch(e){row.error=e.stack;}
  finally {
    // No replay or reconnect. Teardown is limited to our own verified fixture.
    if(rust && row.processVerified && !pending && child.exitCode===null){
      try {
        const status=await call('desktop_status');
        assert(status.mode==='demo' && status.pid===app,'Unexpected session before stop');
        const paused=status.paused===true && status.ready===false;
        assert(paused || isReady(status),'Unrecognized session state before stop');
        assert((await call('desktop_stop')).stopped);
        assert(isIdle(await call('desktop_status')),'Not idle after stop');
        assert.equal(paused,!!(hung && row.dialogProbe),'Unexpected pause state before stop');
      } catch(e){row.stopError=e.stack;}
    }
    child.stdin.end();
    const force=setTimeout(()=>{if(child.exitCode===null)child.kill();},5000);
    try {
      const [code,signal]=await exit;
      row.exitCode=code;
      assert.equal(code,0,'Unexpected service exit '+(signal||code));
      if(row.processVerified) await until(()=>gone(app),Boolean);
    } catch(e){row.exitError=e.stack;}
    finally {clearTimeout(force);clearTimeout(watchdog);}
  }
}

function unpackKnown(page){
  assert.equal(page.partial,true);
  assert.deepEqual(page.columns,['name','kind','state','id','xy']);
  return page.rows.map(row=>{
    assert.equal(row.length,page.columns.length);
    return Object.fromEntries(page.columns.map((col,i)=>[col,row[i]]));
  });
}

console.log('Outputs',suite,'round',round);
const rows=[];
for(const [index,kind] of cases.entries()){
  const order=engine==='both'?(index%2?['rust','cs']:['cs','rust']):[engine];
  for(const host of order){
    const dir=mkdtempSync(join(suite,kind+'-'+host+'-'));
    const row={host,kind,round,dir:basename(dir),trace:[]};
    const t=performance.now();
    try {
      for(const name of tools){
        const file=join(dir,name);
        copyFileSync(join(stage,name),file);
        assert.equal(digest(file),hashes[name],'Staged binary changed');
      }
      await observe(join(dir,'FocusProbe.exe'),(_,verify)=>exercise(row,dir,verify));
      const f=row.focus=JSON.parse(readFileSync(join(dir,'focus.json'),'utf8'));
      assert.equal(f.taskIds,2);
      assert.equal(f.taskIdsTracked,2);
      assert.equal(f.missedChildren+f.unavailable,0,'Incomplete focus observation');
      for(const key of ['fgSamples','focusSamples','fgEvents','focusEvents'])
        assert.equal(f[key].unknown,0,'Unknown focus attribution in '+key);
    } catch(e){row.harnessError=e.stack;}
    row.totalMs=ms(t);
    const failures=[row.error,row.stopError,row.exitError,row.harnessError].filter(Boolean);
    row.ok=!!row.result && !row.timeout && !failures.length;
    save(join(dir,'result.json'),row);
    rows.push(row);
    console.log(host,kind,row.ok?'PASS':'FAIL',row.actionMs+'ms',row.dir,JSON.stringify(row.result));
    if(!row.ok){
      process.exitCode=1;
      console.error(failures.join('\n'),JSON.stringify(row.trace.slice(-3)));
    }
  }
}
save(join(suite,'workflows.json'),{hashes,round,rows});
console.log('Verified',rows.filter(r=>r.ok).length,'of',rows.length,'report',join(suite,'workflows.json'));
