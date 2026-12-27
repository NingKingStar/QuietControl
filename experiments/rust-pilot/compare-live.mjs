// One viewer build, two sources, never the user's viewer. Each run owns its
// task namespace. The PNGs are only the isolated viewer's verification frames.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync,realpathSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import assert from 'node:assert/strict';

const here=dirname(fileURLToPath(import.meta.url));
const stage=realpathSync(process.argv[2]);
assert.equal(dirname(stage),realpathSync(resolve(here,'../../bin/rust-lab')));
assert.match(basename(stage),/^run-[0-9a-f]{32}$/);
const soak=process.argv[3]==='--soak';
assert.equal(process.argv.length,soak?4:3);
for(const flags of [['--cs'],[]]){
  const r=spawnSync(process.execPath,[join(here,'live.mjs'),stage,...flags,...(soak?['--soak']:[])],
    {windowsHide:true,stdio:'inherit',timeout:soak?160000:40000});
  if(r.error) throw r.error;
  assert.equal(r.status,0);
  const prefix=flags.length?'focus-cs-':'focus-';
  const trace=JSON.parse(readFileSync(join(stage,prefix+(soak?'soak.json':'live.json')),'utf8'));
  assert.equal(trace.taskIdsTracked,2);
  assert.equal(trace.missedChildren+trace.unavailable,0);
}
for(const name of ['empty','idle','open','clicked','closed']){
  const frame=readFileSync(join(stage,name+'.png'));
  assert(frame.equals(readFileSync(join(stage,'cs-'+name+'.png'))),'Different rendered pixels or PNG encoding for '+name);
  console.log('Matched',name);
}
