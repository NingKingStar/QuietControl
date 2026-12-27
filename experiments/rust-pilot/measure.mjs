// Run from a dedicated Node process so only the test tree is monitored.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,resolve,join,basename} from 'node:path';
import {copyFileSync,realpathSync,writeFileSync} from 'node:fs';
import {observe} from '../../tests/observe.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const stage=realpathSync(process.argv[2]);
assert.equal(dirname(stage),realpathSync(resolve(here,'../../bin/rust-lab')));
assert.match(basename(stage),/^run-[a-f0-9]{32}$/);
const modes=process.argv.slice(3);
const speed=modes[0]==='--throughput';
if(speed) {
  assert.equal(modes.length,1);
  modes.splice(0,1,'ps','rust','direct','rust','direct','ps','direct','ps','rust');
}
if(!modes.length) modes.push('desktop','rust','direct','ps','ps','direct','rust','desktop');
assert((speed||modes.length<=8) && modes.every(mode=>['desktop','rust','direct','ps'].includes(mode)));
const results=[];
await observe(join(stage,'FocusProbe.exe'),async(status,verifyTasks)=>{
  for(const [index,mode] of modes.entries()){
    const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-File',
      join(here,'Measure.ps1'),'-Mode',mode,'-Stage',stage,...(speed?['-Throughput']:[])],
      {windowsHide:true,timeout:50000,encoding:'utf8'});
    if(r.error) throw r.error;
    if(r.stderr) process.stderr.write(r.stderr);
    const lines=r.stdout.trim().split(/\r?\n/);
    const rows=lines.filter(s=>s.startsWith('{')).map(s=>JSON.parse(s));
    if(rows.length) verifyTasks([...new Set(rows.map(x=>x.id))]);
    assert.equal(r.status,0,r.stdout);
    assert.match(lines.at(-1),/^PASS/);
    assert.equal(rows.length,speed?(mode==='direct'?2:3):mode==='desktop'?3:mode==='direct'?9:14);
    for(const row of rows) results.push({index,...row});
    console.log(index,mode,lines.at(-1),rows[0].startupMs+'ms');
    await status('probe');
  }
});
const key=speed?'throughput':modes.length===1?modes[0]:'samples';
copyFileSync(join(stage,'focus.json'),join(stage,'focus-'+key+'.json'));
writeFileSync(join(stage,key+'.json'),JSON.stringify(results,null,2)+'\n');
