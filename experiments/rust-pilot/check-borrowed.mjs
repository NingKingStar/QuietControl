// Run from 64-bit Windows with the same private Cargo build as Run-Dual.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {observe} from '../../tests/observe.mjs';
import {coverage,persist} from './release-report.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const lab=realpathSync(join(here,'../../bin/rust-lab'));
const exe=realpathSync(process.argv[2]);
const controlsOnly=process.argv[3]==='--controls-only';
const repeat=controlsOnly&&process.argv[4]==='--repeat';
assert.equal(process.argv.length,repeat?6:controlsOnly?4:3,
  'check-borrowed.mjs <isolated Rust test exe> [--controls-only [--repeat 12..480]]');
const rounds=repeat?Number(process.argv[5]):0;
if(repeat)assert(Number.isSafeInteger(rounds)&&rounds>=12&&rounds<=480);
const limitSeconds=repeat?Math.min(3500,60+rounds*7):40;
const test=controlsOnly?'borrowed_without_viewer':'borrowed_controls';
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
  const child=spawn(run,['--ignored','--exact','protocol::borrow_tests::'+test,'--nocapture'],
    {cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:limitSeconds*1000,env:{
      ...(repeat?{QC_REVIEW_CYCLES:String(rounds)}:{}),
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
  if(repeat){
    assert(data.includes('PASS '+rounds+' detach cycles'));
    const rows=readFileSync(join(dir,'detach.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(rows.length,rounds);
    for(const [i,r] of rows.entries()){
      assert(r.round===i+1 && r.pid===Number(audit[2]));
      assert(Number.isSafeInteger(r.handles)&&r.handles>0&&Number.isSafeInteger(r.commitBytes)&&r.commitBytes>0);
      assert(Number.isFinite(r.elapsedMs)&&r.elapsedMs>(rows[i-1]?.elapsedMs??0));
      assert.equal(r.staleRefusals,i?3:0);
    }
    const measured=rows.slice(3);
    const report={rounds,scope:'test process after detach',sha256:digest(run),
      staleRefusals:rows.reduce((sum,r)=>sum+r.staleRefusals,0),elapsedMs:rows.at(-1).elapsedMs};
    for(const k of ['handles','commitBytes']){
      const values=measured.map(r=>r[k]);
      report[k]={base:values[0],peak:Math.max(...values),last:values.at(-1),growth:Math.max(...values)-values[0]};
    }
    console.log('Detached resources',JSON.stringify(report));
    persist(join(dir,'resources.json'),report);
    assert(report.handles.growth<=4 && report.commitBytes.growth<=4*1024*1024,'detach resource growth');
  }
},{timeoutSeconds:Math.max(300,limitSeconds+60)});
const focus=JSON.parse(readFileSync(join(dir,'focus.json'),'utf8'));
const reason=coverage(focus);
assert(!reason,'FOCUS_INCOMPLETE: '+reason);
console.log('PASS private desktop, simulated foreground signal, real UIA write, two clicks, disk proof, detach, delayed popup, stale input refusal and release');
