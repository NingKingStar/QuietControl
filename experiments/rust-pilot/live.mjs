import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve,basename,join} from 'node:path';
import {observe} from '../../tests/observe.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const stage=realpathSync(process.argv[2]);
assert.equal(dirname(stage),realpathSync(resolve(here,'../../bin/rust-lab')));
assert.match(basename(stage),/^run-[a-f0-9]{32}$/);
const flags=new Set(process.argv.slice(3));
for(const flag of flags) assert(['--soak','--cs'].includes(flag));
const soak=flags.has('--soak');
const cs=flags.has('--cs');
await observe(join(stage,'FocusProbe.exe'),async (status,verifyTasks)=>{
  const r=spawnSync(join(stage,'PilotViewer.exe'),[],{
    cwd:stage,windowsHide:true,timeout:soak?154000:34000,encoding:'utf8',
    env:{...process.env,QC_PILOT_SOAK:soak?'1':'0',QC_PILOT_HOST:cs?'cs':'rust'}
  });
  if(r.error) throw r.error;
  if(r.stderr) process.stderr.write(r.stderr);
  console.log(r.stdout);
  const ids=r.stdout.match(/^Tasks (\d+) (\d+)/);
  if(ids) verifyTasks([Number(ids[1]),Number(ids[2])]);
  assert(ids);
  assert.equal(r.status,0);
  assert.match(r.stdout,/PASS real viewer/);
});
const prefix=cs?'focus-cs-':'focus-';
copyFileSync(join(stage,'focus.json'),join(stage,prefix+(soak?'soak.json':'live.json')));
