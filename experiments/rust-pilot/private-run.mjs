// Standalone test harness. It never edits the installed service or user profile.
import {createInterface} from 'node:readline';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {observe} from '../../tests/observe.mjs';
import {createProjectAudit} from './duel-sampler.mjs';
import {verifyOwner} from './project-process.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const lab=realpathSync(join(here,'../../bin/rust-lab'));
export function laboratory(name){
const exe=realpathSync(process.argv[2]);
assert(exe.startsWith(lab+'\\') && /\\quiet-rust\.exe$/i.test(exe));
assert(/^[a-z]+$/.test(name));
const dir=mkdtempSync(join(lab,name+'-'));
const profile=join(dir,'profile'),approved=join(dir,'project'),probe=join(dir,'FocusProbe.exe');
mkdirSync(approved);
const standardFolders=['electron','wpsprobe'].includes(name);
const local=standardFolders?join(profile,'AppData','Local'):profile;
const internal=join(local,'QuietControl');
mkdirSync(internal,{recursive:true});
const digest=f=>createHash('sha256').update(readFileSync(f)).digest('hex').toUpperCase();
const run=join(dir,'audit.exe');
copyFileSync(exe,run);
assert.equal(digest(run),digest(exe));
const csc=join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
const compile=(file,target,extra,source)=>execFileSync(csc,
  ['/nologo','/codepage:65001','/platform:x64','/utf8output','/optimize+','/out:'+file,'/target:'+target,...extra,source],
  {windowsHide:true,cwd:dir,timeout:20000});
compile(probe,'exe',['/reference:System.Web.Extensions.dll'],join(here,'../../tests/FocusProbe.cs'));

const settings=join(internal,'auto-launch.txt');
const grant='v3:projects\nP:'+approved;
writeFileSync(settings,grant,{flag:'wx'});
console.log('Private test',dir);

async function exercise(viewer,body,probeOptions){
  assert(['--watch','--watch-test','--watch-bench',''].includes(viewer));
  await observe(probe,async(status,verify,rotate)=>{
    const env={
      SystemRoot:process.env.SystemRoot,PATH:join(process.env.SystemRoot,'System32'),WINDIR:process.env.SystemRoot,
      TEMP:profile,TMP:profile,LOCALAPPDATA:profile,APPDATA:profile,USERPROFILE:profile,
      PROGRAMDATA:profile,MOONTV_DATA_DIR:join(profile,'data'),WEBVIEW2_USER_DATA_FOLDER:join(profile,'WebView'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--disable-background-networking --disable-sync --no-first-run'
    };
    // Keep OS installation locations required by the system WebView loader.
    for(const k of ['SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles',
      'CommonProgramFiles(x86)','CommonProgramW6432','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS',
      'PATHEXT','OS','COMSPEC'])if(process.env[k])env[k]=process.env[k];
    if(standardFolders){
      env.LOCALAPPDATA=local;
      env.APPDATA=join(profile,'AppData','Roaming');
      env.TEMP=env.TMP=join(local,'Temp');
      for(const path of [env.TEMP,env.APPDATA])mkdirSync(path,{recursive:true});
    }
    if(name==='electron'){
      env.ELECTRON_ENABLE_LOGGING='file';
      env.ELECTRON_LOG_FILE=join(profile,'electron.log');
    }
    const args=['--mcp-desktop','--interactive','--project',...(viewer?[viewer]:[])];
    let otherOpened=false;
    async function runClient(body,primaryClient){
    const server=spawn(run,args,{cwd:dir,windowsHide:true,env});
    verify([server.pid],{distinctStarts:true});
    server.stderr.pipe(process.stderr);
    server.stdin.on('error',()=>{});
    const done=once(server,'close');
    const stream=createInterface({input:server.stdout})[Symbol.asyncIterator]();
    let id=0,wire=0,task=0,worker=0,disconnect=false,round=0,lostReply=false,brokenPipe='';
    const audit=[];
    const metrics=()=>({calls:id,bytes:wire});
    const recentTimings=offset=>{
      assert(Number.isSafeInteger(offset)&&offset>=0&&offset<=audit.length);
      return audit.slice(offset).map(row=>({...row}));
    };
    const checkpoint=(companions=[])=>rotate([server.pid,task,worker,...companions].filter(Boolean));
    const cycle=n=>{assert(Number.isSafeInteger(n)&&n>round);round=n;};
    async function rpc(method,params,phase){
      assert(!phase||/^[a-z-]{1,32}$/.test(phase));
      let request={jsonrpc:'2.0',id:++id,method,params};
      const start=performance.now();
      const msg=JSON.stringify(request)+'\n';
      server.stdin.write(msg);
      let timer;
      let next;
      try{
        next=await Promise.race([stream.next(),new Promise((_,bad)=>{timer=setTimeout(()=>bad(new Error('RPC timeout '+method)),21000);})]);
      }finally{clearTimeout(timer);}
      assert(!next.done,'private test server disconnected');
      const message=JSON.parse(next.value);
      const bytes=Buffer.byteLength(msg)+Buffer.byteLength(next.value)+1;
      wire+=bytes;
      audit.push({id,round,method:params.name||method,phase,ms:+(performance.now()-start).toFixed(2),bytes,
        result:message.error?'protocol-error':message.result?.isError?'error':'ok'});
      assert.equal(message.id,id,'unexpected server request');
      assert(!message.error);
      return message.result;
    }
    async function call(name,params={},uncertain=false,phase){
      const res=await rpc('tools/call',{name,arguments:params},phase);
      const part=res.content[0];
      if(res.isError){
        audit.at(-1).result=uncertain?'expected-error':'error';
        if(uncertain) return {uncertain:true,error:part.text};
        throw new Error(name+' failed: '+part.text.slice(0,350));
      }
      if(part.type==='image'){
        assert.equal(part.mimeType,'image/png');
        audit.at(-1).result='image';
        return Buffer.from(part.data,'base64');
      }
      const value=JSON.parse(part.text);
      if(value?.imageAvailable===false)audit.at(-1).result='controls-fallback';
      if(value?.scope==='known')audit.at(-1).result='known';
      if(value?.page && (value.page.items || value.page.rows))
        audit.at(-1).result=value.page.scope==='known'?'readback-known':
          value.page.partial?'readback-partial':'readback-full';
      return value;
    }
    const state=()=>call('desktop_status');
    async function idle(){
      const s=await state();
      assert(s.mode==='idle' && !s.ready && !s.isolated && !s.paused && s.pid===0);
      if(viewer)assert.equal(s.viewer.windows,0);
      if(viewer==='--watch-test')assert(s.viewer.open);
      return s;
    }
    async function checked(file){
      const s=await state();
      assert(s.mode==='app' && s.pid===task && s.path===file && s.ready && s.isolated && !s.paused,JSON.stringify(s));
      return s;
    }
    let observer,primary,companion;
    const auditProcess=()=>observer??=createProjectAudit(run,server.pid,args,!viewer);
    const idleResources=()=>{
      assert(!task&&!worker);
      return auditProcess().idle();
    };
    const activeResources=()=>{
      assert(task===primary.pid && worker===primary.identity.owner);
      return auditProcess().active(task,primary.file,primary.identity);
    };
    async function verifyStart(file,pid,hash){
      assert(file.startsWith(approved+'\\') && realpathSync(file)===file && Number.isInteger(pid) && pid>0);
      verify([pid],{distinctStarts:true});
      const identity=await auditProcess().check(pid,file,worker);
      if(pid===task)primary={pid,file,identity};
      else companion={pid,file,identity};
      const parent=identity.owner;
      assert(Number.isInteger(parent)&&parent>0);
      if(viewer)assert.equal(parent,server.pid);
      else if(worker)assert.equal(parent,worker);
      else {worker=parent;verify([worker],{distinctStarts:true});}
      await status();
      assert.equal(digest(file),hash);
      return parent;
    }
    async function verifyAutomation(file,pid,{fail=false,expected=0,nested=false}={}){
      assert(Boolean(worker||viewer) && file.startsWith(approved+'\\') && realpathSync(file)===file);
      assert(Number.isInteger(pid)&&pid>0 && pid!==task);
      assert(!fail||Number.isSafeInteger(expected)&&expected>0);
      assert(!nested||(viewer&&!fail&&primary?.pid===task));
      if(!nested){
        assert(companion?.pid===pid&&companion.file===file&&companion.identity.owner===(worker||server.pid));
        if(!fail){
          // The existing, read-only sampler already knows the exact service,
          // app, and parent lifetimes. Reuse it for ordinary helper checks.
          const info=await auditProcess().automation(pid,file,companion.identity);
          verify([info.pid],{distinctStarts:true});
          await status();
          return info;
        }
      }
      // Hold the exact process across the optional fault and never act on
      // a PID that was not independently traced to this runner and app.
      const script=verifyOwner+
        "$ErrorActionPreference='Stop';$s=[int]$env:SERVER;$p=[int]$env:APP;"+
        '$rows=Get-CimInstance Win32_Process -Filter ("ProcessId=$s OR ProcessId=$p");'+
        '$svc=$rows|Where-Object ProcessId -eq $s;$app=$rows|Where-Object ProcessId -eq $p;'+
          (nested?'$main=Get-CimInstance Win32_Process -Filter ("ProcessId="+[int]$env:MAIN);'+
            '$owner=Get-VerifiedOwner $svc $main $false;'+
            'if($main.ExecutablePath -ne $env:PRIMARY -or $main.CreationDate.ToUniversalTime().ToString("o") -cne $env:STARTED){throw "unexpected primary"};'+
            '$null=Get-VerifiedOwner $main $app $false;':
            '$owner=Get-VerifiedOwner $svc $app ($env:REMOTE -eq "yes");')+
        'if($svc.ParentProcessId -ne [int]$env:RUNNER -or $svc.ExecutablePath -ne $env:EXE -or '+
        '$app.ExecutablePath -ne $env:TARGET -or $owner.ProcessId -ne [int]$env:OWNER){throw "unexpected owner"};'+
        '$proc=Get-VerifiedControlWorker $owner $app $env:EXE;'+
        '$data=Read-ControlWorker $proc;'+
        'if($env:FAULT -eq "yes"){if($proc.Id -ne [int]$env:EXPECTED){throw "unverified helper"};'+
        '$proc.Kill();if(!$proc.WaitForExit(4000)){throw "helper did not exit"}};'+
        '$data|ConvertTo-Json -Compress';
      const info=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
        {timeout:12000,windowsHide:true,encoding:'utf8',env:{...process.env,SERVER:String(server.pid),APP:String(pid),
          RUNNER:String(process.pid),EXE:run,TARGET:file,OWNER:String(worker||server.pid),REMOTE:viewer?'no':'yes',
          MAIN:String(task),PRIMARY:primary.file,STARTED:primary.identity.appStart,
          EXPECTED:String(expected),FAULT:fail?'yes':'no'}}));
      if(!fail){
        verify([info.pid],{distinctStarts:true});
        await status(); // discover the active helper even on a very short task
      }
      return info;
    }
    async function launch(file){
      assert(file.startsWith(approved+'\\') && realpathSync(file)===file);
      const hash=digest(file);
      await idle();
      const s=await call('desktop_start',{mode:'app',path:file});
      task=s.pid;
      assert(s.mode==='app' && s.pid>0 && s.path===file && s.ready && s.isolated && !s.paused,JSON.stringify(s));
      try{await verifyStart(file,task,hash);}
      catch(error){
        const after=await state().catch(()=>null);
        if(after?.pid===task && after.paused && Number.isSafeInteger(after.exitCode))
          throw new Error('Private app exited before verification: 0x'+after.exitCode.toString(16),{cause:error});
        throw error;
      }
      return checked(file);
    }
    async function stop(){
      assert((await call('desktop_stop')).stopped);
      await idle();
      if(task)await released(task);
      if(worker)await released(worker);
      worker=0;
      task=0;
      primary=companion=undefined;
    }
    // Test only. Wait for an independent commit receipt before closing both
    // pipes. Do not read, infer or replay the outstanding input.
    async function disconnectAfterClick(params,receipt){
      assert(!primaryClient&&task&&worker&&!disconnect);
      const start=performance.now();
      const msg=JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',
        params:{name:'desktop_click',arguments:params}})+'\n';
      server.stdin.write(msg);
      await until(receipt,1200);
      audit.push({id,round,method:'desktop_click',ms:+(performance.now()-start).toFixed(2),
        bytes:Buffer.byteLength(msg),result:'disconnected-after-commit'});
      disconnect=lostReply=true;
      server.stderr.on('data',buf=>{brokenPipe=(brokenPipe+buf).slice(-256);});
      server.stdout.destroy();
      server.stdin.end();
    }
    try{
      await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'local-project-test',version:'1'}});
      server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      const tools=(await rpc('tools/list',{})).tools;
      const scroll=tools.some(t=>t.name==='desktop_scroll');
      assert.equal(tools.length,scroll?11:10);
      if(name==='visual')assert(scroll,'requires desktop_scroll');
      await idle();
      const secondClient=callback=>{
        assert(primaryClient&&!otherOpened&&!viewer&&task&&worker,'one independent client per project fixture');
        otherOpened=true;
        return runClient(callback,false);
      };
      await body({call,launch,checked,verify,verifyStart,verifyAutomation,secondClient,idleResources,activeResources,stop,state,status,metrics,recentTimings,checkpoint,cycle,server:server.pid,settings,
        worker:()=>worker,disconnectAfterClick,disconnectOnReturn:()=>{disconnect=true;}});
    }finally{
      if(task && !disconnect && !server.stdin.destroyed) {
        try{await state();await stop();}catch(e){console.error('stopping private server after inspection',e.message);}
      }
      if(!server.stdin.writableEnded)server.stdin.end();
      const watchdog=setTimeout(()=>{if(server.exitCode===null)server.kill();},8000);
      try{
        const [code]=await done;
        if(task)await released(task);
        if(worker)await released(worker);
        if(lostReply){
          assert.equal(code,2);
          assert.match(brokenPipe,/QuietControl local pilot: (response|write)\s*$/);
        }else assert.equal(code,0);
      }finally{
        clearTimeout(watchdog);
        await observer?.close();
        writeFileSync(join(dir,primaryClient?'timings.json':'second-client.json'),JSON.stringify(audit,null,2)+'\n');
        assert.equal(readFileSync(settings,'utf8'),grant);
      }
    }
    }
    await runClient(body,true);
  },probeOptions);
}
return {dir,profile,approved,probe,compile,exercise,here,digest,run};
}
export async function until(check,ms=8000){
  const start=performance.now();
  while(performance.now()-start<ms){
    const s=await check();
    if(s)return s;
    await wait(85);
  }
  throw Error('read-only verification timed out');
}
export async function released(pid){
  await until(()=>{
    try {process.kill(pid,0);return false;}
    catch(e){if(e.code==='ESRCH')return true;throw e;}
  });
}
