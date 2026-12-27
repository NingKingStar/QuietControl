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
const here=dirname(fileURLToPath(import.meta.url));
const lab=realpathSync(join(here,'../../bin/rust-lab'));
export function laboratory(name){
const exe=realpathSync(process.argv[2]);
assert(exe.startsWith(lab+'\\') && /\\quiet-rust\.exe$/i.test(exe));
assert(/^[a-z]+$/.test(name));
const dir=mkdtempSync(join(lab,name+'-'));
const profile=join(dir,'profile'),approved=join(dir,'project'),probe=join(dir,'FocusProbe.exe');
mkdirSync(approved);
const internal=join(profile,'QuietControl');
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

async function exercise(viewer,body){
  assert(['--watch','--watch-test','--watch-bench',''].includes(viewer));
  await observe(probe,async(status,verify)=>{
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
    const args=['--mcp-desktop','--interactive','--project',...(viewer?[viewer]:[])];
    const server=spawn(run,args,{cwd:dir,windowsHide:true,env});
    verify([server.pid],{distinctStarts:true});
    server.stderr.pipe(process.stderr);
    server.stdin.on('error',()=>{});
    const done=once(server,'close');
    const stream=createInterface({input:server.stdout})[Symbol.asyncIterator]();
    let id=0,wire=0,task=0;
    const audit=[];
    const metrics=()=>({calls:id,bytes:wire});
    async function rpc(method,params){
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
      audit.push({id,method:params.name||method,ms:+(performance.now()-start).toFixed(2),bytes});
      assert.equal(message.id,id,'unexpected server request');
      assert(!message.error);
      return message.result;
    }
    async function call(name,params={},uncertain=false){
      const res=await rpc('tools/call',{name,arguments:params});
      const part=res.content[0];
      if(res.isError){
        if(uncertain) return {uncertain:true,error:part.text};
        throw new Error(name+' failed: '+part.text.slice(0,350));
      }
      if(part.type==='image'){
        assert.equal(part.mimeType,'image/png');
        return Buffer.from(part.data,'base64');
      }
      return JSON.parse(part.text);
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
    function verifyStart(file,pid,hash){
      assert(file.startsWith(approved+'\\') && realpathSync(file)===file && Number.isInteger(pid) && pid>0);
      verify([pid],{distinctStarts:true});
      execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
        "$ErrorActionPreference='Stop';$s=[int]$env:SERVER;$p=[int]$env:CHILD;"+
        '$rows=Get-CimInstance Win32_Process -Filter ("ProcessId=$s OR ProcessId=$p");'+
        '$server=$rows|Where-Object ProcessId -eq $s;$app=$rows|Where-Object ProcessId -eq $p;'+
        'if($server.ParentProcessId -ne [int]$env:PARENT -or $server.ExecutablePath -ne $env:EXE -or '+
        '!$server.CommandLine.EndsWith($env:ARGS) -or $app.ParentProcessId -ne $s -or '+
        '$app.CreationDate -lt $server.CreationDate -or $app.ExecutablePath -ne $env:TARGET -or '+
        '$app.CommandLine.Trim() -cne (\'"\'+$env:TARGET+\'"\')){throw "unexpected test process"}'],
        {timeout:12000,windowsHide:true,env:{...process.env,SERVER:String(server.pid),CHILD:String(pid),
          PARENT:String(process.pid),EXE:run,ARGS:args.join(' '),TARGET:file}});
      assert.equal(digest(file),hash);
    }
    async function launch(file){
      assert(file.startsWith(approved+'\\') && realpathSync(file)===file);
      const hash=digest(file);
      await idle();
      const s=await call('desktop_start',{mode:'app',path:file});
      task=s.pid;
      assert(s.mode==='app' && s.pid>0 && s.path===file && s.ready && s.isolated && !s.paused,JSON.stringify(s));
      verifyStart(file,task,hash);
      return checked(file);
    }
    async function stop(){
      assert((await call('desktop_stop')).stopped);
      await idle();
      if(task)await released(task);
      task=0;
    }
    try{
      await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'local-project-test',version:'1'}});
      server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      assert.equal((await rpc('tools/list',{})).tools.length,10);
      await idle();
      await body({call,launch,checked,verify,verifyStart,stop,state,status,metrics,server:server.pid,settings});
    }finally{
      if(task && !server.stdin.destroyed) {
        try{await state();await stop();}catch(e){console.error('stopping private server after inspection',e.message);}
      }
      server.stdin.end();
      const watchdog=setTimeout(()=>{if(server.exitCode===null)server.kill();},8000);
      try{
        const [code]=await done;
        if(task)await released(task);
        assert.equal(code,0);
      }finally{
        clearTimeout(watchdog);
        writeFileSync(join(dir,'timings.json'),JSON.stringify(audit,null,2)+'\n');
        assert.equal(readFileSync(settings,'utf8'),grant);
      }
    }
  });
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
