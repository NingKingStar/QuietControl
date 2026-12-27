// Run the unpacked skill outside the checkout, without a client or an MCP registration.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {appendFileSync,copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {observe} from './tests/observe.mjs';

assert([3,4].includes(process.argv.length),'usage: node test-desktop-skill.mjs <package folder> [FocusProbe.exe]');
const root=fileURLToPath(new URL('.',import.meta.url));
const version=JSON.parse(readFileSync(join(root,'packaging','plugin.json'),'utf8')).version;
const output=realpathSync(process.argv[2]);
const zip=join(output,'QuietControl-Skill-'+version+'-win-x64.zip');
const parent=realpathSync(tmpdir());
const temp=mkdtempSync(join(parent,'skill 用户 [A&B] '));
const skill=join(temp,'quiet-desktop');
const script=join(skill,'scripts','QuietDesktop.ps1');
const original=join(temp,'Original');
const project=join(temp,'我的项目');
const fixture=join(project,'bin','Debug','AutoSurface-'+randomUUID().slice(0,8)+'.exe');
const both={enabled:true,scope:'folder',folder:original,projects:[original,project]};
const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const flags=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass'];
const options={cwd:temp,windowsHide:true,env:{
  QUIETCONTROL_WATCH_TEST:randomUUID().replaceAll('-',''),
  SystemRoot:process.env.SystemRoot,WINDIR:process.env.SystemRoot,PATH:join(process.env.SystemRoot,'System32'),
  HOME:temp,USERPROFILE:temp,APPDATA:temp,LOCALAPPDATA:temp,TEMP:temp,TMP:temp
}};

function run(args,extraEnv={},fail=false) {
  const r=spawnSync(ps,[...flags,...args],{...options,env:{...options.env,...extraEnv},encoding:'utf8',timeout:20000});
  if(r.error) throw r.error;
  assert(Number.isInteger(r.status) && (r.status!==0)===fail,r.stdout+'\n'+r.stderr);
  return r.stdout;
}

function unpack() {
  const files=['SKILL.md','references/usage.md','scripts/QuietDesktop.exe','scripts/QuietDesktop.ps1','Viewer.cmd'];
  // Extract only the expected files, then compare all bytes before executing anything.
  run(['-Command',`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=[IO.Compression.ZipFile]::OpenRead($env:QC_ZIP)
    try {
      $files=$env:QC_FILES -split ';'
      if($archive.Entries.Count -ne $files.Count) {throw 'unexpected archive items'}
      foreach ($file in $files) {
        $items=@($archive.Entries | Where-Object {$_.FullName -ceq "quiet-desktop/$file"})
        if ($items.Count -ne 1 -or $items[0].Length -gt 4MB) {throw "invalid entry $file"}
        $dest=Join-Path $env:QC_TARGET $file
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
        [IO.Compression.ZipFileExtensions]::ExtractToFile($items[0],$dest)
      }
    } finally {$archive.Dispose()}`],{QC_ZIP:zip,QC_TARGET:skill,QC_FILES:files.join(';')});
  for(const file of files)
    assert(readFileSync(join(skill,file)).equals(readFileSync(join(root,'skills','quiet-desktop',file))),file);
  const hello=JSON.parse(run(['-File',script,'-Check']));
  assert.equal(hello.server.version,version);
  assert.equal(hello.server.name,'quiet-desktop');
  assert.equal(hello.tools.length,10);
  idle(hello.state);
  assert.deepEqual(hello.state.autoLaunch,{enabled:false,scope:'none',folder:null});
  assert.deepEqual(hello.state.existingProjects,[]);
  assert.equal(hello.state.consent,'chat');
  // Check the local permission gate in isolation, without a desktop server
  // or any way for a regression to show the actual picker.
  run(['-Command',`
    $ErrorActionPreference='Stop'
    $ast=[Management.Automation.Language.Parser]::ParseFile($env:QC_ENTRY,[ref]$null,[ref]$null)
    $gate=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-QuietTool'},$true)
    $toolNames=@('desktop_start')
    $Tool='desktop_start'
    $Arguments=@{mode='pick'}
    function Send-QuietRpc { throw 'Unexpected dispatch' }
    try {
      & $gate.Body.GetScriptBlock()
      throw 'Missing permission guard'
    } catch {
      if ($_.Exception.Message -notlike '*-AllowPickerAndClose*') { throw }
    }
    exit 0`],{QC_ENTRY:script});
  console.log('PASS standalone archive, clean profile and self-check');
}

async function checkGone(pid) {
  for(let i=0;i<40;i++) {
    try {process.kill(pid,0)} catch(e) {if(e.code==='ESRCH') return; throw e}
    await delay(50);
  }
  assert.fail('task process remained after cleanup');
}

function idle(s) {
  assert(s.mode==='idle' && s.pid===0 && s.ready===false && s.isolated===false);
}

async function session(mode,verifyTasks) {
  const child=spawn(ps,[...flags,'-File',script,'-Session'],options);
  const closed=once(child,'close');
  const timeout=setTimeout(()=>child.kill(),40000);
  child.stderr.pipe(process.stderr);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function read() {
    const line=await lines.next();
    assert(!line.done,'skill session disconnected');
    return JSON.parse(line.value);
  }
  async function call(tool,args={},extra={},fail=false) {
    child.stdin.write(JSON.stringify({tool,args,...extra})+'\n');
    const r=await read();
    assert.equal(r.ok,!fail,tool+' '+r.error);
    if(fail) assert(r.error);
    return r.result;
  }
  try {
    const hello=await read();
    assert.equal(hello.ok,true);
    idle(hello.state);
    assert.deepEqual(hello.tools.sort(),['desktop_click','desktop_drag','desktop_plan','desktop_screenshot',
      'desktop_start','desktop_status','desktop_stop','desktop_type','inspect_window','list_windows']);
    const demo=mode==='demo';
    if(demo) await call('desktop_start',{mode,path:'forbidden.exe'},{},true);
    idle(await call('desktop_status'));
    if(mode==='app') {
      assert.deepEqual(hello.state.autoLaunch,both);
      assert.deepEqual(hello.state.existingProjects,[project]);
      assert.equal(hello.state.consent,'granted');
      assert.equal(hello.state.projectConsent,'chat');
      await call('desktop_start',{mode,path:fixture,args:['bad']},{},true);
      await call('desktop_start',{mode,path:fixture+' --bad'},{},true);
      idle(await call('desktop_status'));
    }
    const {pid}=await call('desktop_start',mode==='app'?{mode,path:fixture}:{mode});
    const state=await call('desktop_status');
    assert(state.mode===mode && pid>0 && state.pid===pid && state.ready===true &&
      state.isolated===true && state.paused===false,JSON.stringify(state));
    verifyTasks([pid]);
    let target;
    for(let i=0;i<50 && !target;i++) {
      await delay(100);
      target=(await call('list_windows')).find(w=>w.pid===pid && w.enabled);
    }
    assert(target?.window,'no enabled window for '+mode);
    const window=target.window;
    if(mode==='app') {
      assert.equal(state.path,fixture);
      assert.equal(target.title,'AutoSurface '+pid);
      const controls=async ()=>(await call('inspect_window',{window})).items;
      const items=await controls();
      assert.equal(items.find(i=>i.id==='image')?.name,fixture);
      assert.equal(items.find(i=>i.id==='result')?.name,'0');
      const [x,y]=items.find(i=>i.id==='counter').xy;
      assert((await call('desktop_click',{window,x,y})).dispatched);
      assert.equal((await controls()).find(i=>i.id==='result')?.name,'1');
      await call('desktop_stop');
      idle(await call('desktop_status'));
      child.stdin.end();
      assert.equal((await closed)[0],0);
      await checkGone(pid);
      console.log('PASS app',pid,'trusted folder, no picker flag, exact executable, click and cleanup');
      return;
    }
    const id=demo?'input':'104';
    async function inspect() {
      const {items}=await call('inspect_window',{window});
      const editors=items.filter(item=>item.id===id);
      assert.equal(editors.length,1);
      return editors[0];
    }
    await delay(150);
    assert.equal((await inspect()).state.trim(),'');
    if(demo) {
      const png=join(temp,'客户区 1.png');
      const shot=await call('desktop_screenshot',{window},{png});
      assert.equal(shot.imageAvailable,true);
      const bytes=readFileSync(png);
      assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      assert.equal(bytes.readUInt32BE(16),640);
      assert.equal(bytes.readUInt32BE(20),400);
      await call('desktop_screenshot',{window},{png},true);
      assert(bytes.equals(readFileSync(png)));
    }
    const {xy:[x,y]}=await inspect();
    const text=demo?'独立技能 42':'QuietControl 42';
    const typed=await call('desktop_type',{window,x,y,text});
    assert.equal(typed.dispatched,true);
    assert.equal((await inspect()).state.replace(/\r$/,''),text);
    if(!demo) {
      await call('desktop_stop');
      idle(await call('desktop_status'));
      await checkGone(pid);
    }
    child.stdin.end();
    assert.equal((await closed)[0],0);
    await checkGone(pid);
    console.log('PASS',mode,pid,demo?'PNG, no overwrite, Unicode input, EOF cleanup':'text readback, stop, idle');
  } finally {
    clearTimeout(timeout);
    if(child.exitCode===null && !child.killed) {
      child.stdin.end();
      const force=setTimeout(()=>child.kill(),5000);
      try {await closed} finally {clearTimeout(force)}
    }
  }
}

async function exercise(_status,verifyTasks=()=>{}) {
  await session('app',verifyTasks);
  await session('demo',verifyTasks);
  await session('charmap',verifyTasks);
  const completed=JSON.parse(run(['-File',script,'-Demo']));
  assert.equal(completed.demo.readback,'PASS');
  assert.equal(completed.demo.completed,3);
  assert.equal(completed.demo.isolated,true);
  verifyTasks([completed.demo.pid]);
  idle(completed.state);
  await checkGone(completed.demo.pid);
  // Run the documented one-command recipe, including the final readback.
  const recipe=readFileSync(join(skill,'references','usage.md'),'utf8')
    .match(/^& \$entry -Run \{[\s\S]*?^\}/m)?.[0];
  assert(recipe?.includes('Start-QuietTask demo'));
  const actual=JSON.parse(run(['-Command',"$ErrorActionPreference='Stop'\n$entry=$env:QC_ENTRY\n"+
    recipe.replace('$read.items[0] | ConvertTo-Json','@{pid=$task.state.pid; text=$read.items[0].state} | ConvertTo-Json')],
    {QC_ENTRY:script}));
  assert.equal(actual.text,'Example 63');
  verifyTasks([actual.pid]);
  await checkGone(actual.pid);
  console.log('PASS built-in plan, one-command recipe, readback and cleanup');
}

try {
  unpack();
  // All persistent settings live under the disposable LOCALAPPDATA above.
  mkdirSync(original);
  mkdirSync(dirname(fixture),{recursive:true});
  const csc=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const build=spawnSync(csc,['/nologo','/platform:x64','/codepage:65001','/utf8output','/target:winexe',
    '/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/out:'+fixture,
    join(root,'tests','AutoSurface.cs')],{...options,timeout:30000,encoding:'utf8'});
  assert.equal(build.status,0,build.stdout+build.stderr);
  const configure=(...args)=>JSON.parse(run(['-File',script,...args]));
  assert.deepEqual(configure('-TrustFolder',original),{enabled:true,scope:'folder',folder:original});
  run(['-File',script,'-TrustFolder',temp+'\\..'],{},true);
  assert.deepEqual(configure('-AllowProject',project),both);
  assert.deepEqual(configure('-AllowProject',project),both);
  run(['-File',script,'-AllowProject',temp],{},true);
  assert.deepEqual(configure('-Check').state.autoLaunch,both);
  if(process.argv[3]) {
    const dir=mkdtempSync(join(output,'skill-focus-'));
    const probe=join(dir,'FocusProbe.exe');
    copyFileSync(process.argv[3],probe);
    console.log('Focus report',join(dir,'focus.json'));
    await observe(probe,exercise);
  } else await exercise();
  const disabled={enabled:false,scope:'none',folder:null};
  assert.deepEqual(configure('-RevokeTrust'),disabled);
  assert.deepEqual(configure('-Check').state.autoLaunch,disabled);
  assert.deepEqual(configure('-Check').state.existingProjects,[]);
  console.log('PASS persisted scope revoked in isolated profile');
  appendFileSync(join(skill,'scripts','QuietDesktop.exe'),'changed');
  run(['-File',script,'-Check'],{},true);
  console.log('PASS changed runtime rejected');
} finally {
  assert.equal(realpathSync(temp),temp);
  assert.equal(dirname(temp),parent);
  rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
