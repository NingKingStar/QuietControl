// Run alongside ordinary user activity. Unlike verify-desktop.ps1, changes
// belonging to other processes are reported separately, not counted as ours.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {observe} from './tests/observe.mjs';

const root=fileURLToPath(new URL('.',import.meta.url));
const extended=process.argv.includes('--extended');
const twins=process.argv.includes('--twins-only');
assert(!(extended && twins),'choose --extended or --twins-only');
const rounds=Number(process.argv.slice(2).find(arg=>!['--strict','--extended','--twins-only'].includes(arg))??3);
assert(Number.isInteger(rounds) && rounds>=1 && rounds<=10);
const bin=join(root,'bin');
mkdirSync(bin,{recursive:true});
const dir=mkdtempSync(join(bin,'focus-'));
const out=join(dir,'app');
const probe=join(dir,'FocusProbe.exe');
console.log('Test output',dir);
const run=(exe,args,cwd=root)=>execFileSync(exe,args,{
  cwd,windowsHide:true,stdio:['ignore','pipe','inherit'],encoding:'utf8',timeout:120000
});
const ps=(file,...args)=>run('powershell.exe',['-NoProfile','-NonInteractive','-File',file,...args]);
// Bootstrap only the observer outside the measurement interval.
const csc=join(process.env.windir,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
run(csc,['/nologo','/target:exe','/platform:x64','/optimize+','/reference:System.Web.Extensions.dll',
  '/utf8output','/out:'+probe,join(root,'tests','FocusProbe.cs')]);
await observe(probe,async (status,verifyTasks)=>{
  ps('build.ps1','-OutputDirectory',out);
  ps('tests/build-host.ps1','-Main','WorkflowHost','-Directory',out);
  const build=await status('build');
  for(const test of ['test-desktop-discovery.mjs','test-desktop.mjs','test-desktop-plan.mjs','test-interactive.mjs']) {
    copyFileSync(join(root,test),join(out,test));
    console.log(run(process.execPath,[test],out).trim());
  }
  console.log(ps('test-desktop-guards.ps1').trim());
  const regression=await status('regression');
  // Preserve the cumulative preflight counts even when a later workflow
  // fails. The final focus.json continues to cover the entire process tree.
  writeFileSync(join(dir,'preflight-focus.json'),JSON.stringify({build,regression},null,2)+'\n',{flag:'wx'});
  for(const name of ['workflows.mjs','grid.mjs','wpf.mjs'])
    copyFileSync(join(root,'tests',name),join(out,name));
  const args=['workflows.mjs',String(rounds),...(twins?['--twins-only']:['--guards','--charmap'])];
  if(extended) args.push('--extended');
  const batch=spawnSync(process.execPath,args,{
    cwd:out,windowsHide:true,stdio:['ignore','pipe','inherit'],encoding:'utf8',timeout:extended?245000:120000
  });
  const rows=(batch.stdout??'').trim();
  writeFileSync(join(dir,'tasks.jsonl'),rows+'\n');
  console.log(rows);
  if(batch.error) throw batch.error;
  const results=rows.split(/\r?\n/).map(row=>JSON.parse(row));
  // Each row launches a fresh host and target, including when a PID is reused.
  verifyTasks(results.flatMap(r=>r.pids),{distinctStarts:true});
  assert(results.every(r=>r.pids.length===2),'missing host or application PID');
  const exact=results.filter(r=>r.exact && !r.error).length;
  // Only dialog() may report the verified whole-pixel conversion. Retain
  // the original request and the actual OS result, even in focus-only runs.
  const rounded=results.filter(r=>r.kind==='font' && r.exact===false && !r.error &&
    r.result?.exact===false && Number.isInteger(r.result.pixels) && r.result.dpi>0).length;
  console.log('Tasks',JSON.stringify({exact,rounded,failed:results.length-exact-rounded}));
  assert.equal(batch.status,0,'workflow error, see tasks.jsonl');
  assert.equal(results.length,rounds*(twins?1:extended?11:5));
  assert.equal(exact+rounded,results.length);
  if(process.argv.includes('--strict')) assert.equal(exact,results.length,'exact results required');
});
