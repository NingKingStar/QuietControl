// Run from 64-bit Windows with the same private Cargo build as Run-Dual.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {observe} from '../../tests/observe.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const lab=realpathSync(join(here,'../../bin/rust-lab'));
const exe=realpathSync(process.argv[2]);
assert(exe.startsWith(lab+'\\') && /\\quiet_rust-[a-f0-9]+\.exe$/i.test(exe));
const dir=mkdtempSync(join(lab,'borrow-'));
const profile=join(dir,'profile'),app=join(dir,'QC-'+basename(dir)+'.exe'),probe=join(dir,'FocusProbe.exe');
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
compile(app,'winexe',['/define:DELAY_POPUP','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'],join(here,'ProjectForm.cs'));
writeFileSync(join(internal,'auto-launch.txt'),'v3:projects\nP:'+dir,{flag:'wx'});
console.log('Private fixture',dir);
await observe(probe,async(_,verify)=>{
  const child=spawn(run,['--ignored','--exact','protocol::borrow_tests::borrowed_controls','--nocapture'],
    {cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:40000,env:{
      SystemRoot:process.env.SystemRoot,PATH:join(process.env.SystemRoot,'System32'),WINDIR:process.env.SystemRoot,
      TEMP:dir,TMP:dir,LOCALAPPDATA:profile,APPDATA:profile,USERPROFILE:profile,QC_REVIEW_HASH:digest(app)}});
  const done=once(child,'close');
  let data='',errors='';
  child.stdout.on('data',s=>{data+=s;});
  child.stderr.on('data',s=>{errors+=s;});
  const [code]=await done;
  const audit=data.match(/AUDIT (\d+) (\d+)/);
  if(audit)verify([Number(audit[1]),Number(audit[2])],{distinctStarts:true});
  console.log(data,errors);
  assert.equal(code,0);
  assert(audit && Number(audit[1])===child.pid);
  assert.match(data,/1 passed/);
  assert.equal(readFileSync(join(dir,'confirmed-'+audit[2]+'.txt'),'utf8'),'后台窗口核验');
  assert.throws(()=>process.kill(Number(audit[2]),0),{code:'ESRCH'});
});
const focus=JSON.parse(readFileSync(join(dir,'focus.json'),'utf8'));
assert.equal(focus.missedChildren+focus.unavailable,0);
for(const key of ['fgSamples','focusSamples','fgEvents','focusEvents']) assert.equal(focus[key].unknown,0);
console.log('PASS private desktop, simulated foreground signal, real UIA write, two clicks, disk proof, detach, delayed popup, stale input refusal and release');
