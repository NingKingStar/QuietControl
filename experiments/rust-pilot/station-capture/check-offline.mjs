import {observe} from '../../../tests/observe.mjs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {realpathSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const [station,key,mode]=process.argv.slice(2);
assert(['electron','both'].includes(mode));
const engines=mode==='electron'?['electron']:['electron','chrome'];
for(const id of [station,key])assert.match(id,/^[0-9a-f]{32}$/);
const lab=realpathSync(fileURLToPath(new URL('../../../bin/rust-lab/',import.meta.url)));
const exe=join(lab,'capture-target','debug','station-capture.exe');
const probe=join(lab,'form-'+key,'FocusProbe.exe');
for(const p of [probe,exe])assert.equal(realpathSync(p),p);
await observe(probe,async(_,verify)=>{
  // Both children bind while the creator still holds its 15-second lease.
  const trials=await Promise.allSettled(engines.map(async engine=>{
    const p=spawn(exe,['--offline-form',station,engine,key],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    const done=once(p,'close');
    let out='',err='';
    p.stdout.on('data',b=>out+=b);
    p.stderr.on('data',b=>err+=b);
    const [code]=await done;
    writeFileSync(join(dirname(probe),engine+'.log'),out+err,{flag:'wx'});
    console.log(engine,code,out.trim(),err.slice(0,500));
    const match=out.match(/^browser=(\d+) assigned/m);
    verify(match?[p.pid,Number(match[1])]:[p.pid],{distinctStarts:true});
    assert.equal(code,0,engine);
    assert(match);
    assert.equal(out.match(/six CSS samples verified/g)?.length,2);
    assert(out.includes('unicode readback verified'));
    assert(out.includes('one trusted click receipt verified'));
    assert(out.includes('job empty') && out.includes('profile removed'));
    assert(out.includes('verified='+engine));
    return out.match(/task-desktop=([0-9a-f]{32})/)[1];
  }));
  const failures=trials.filter(t=>t.status==='rejected');
  if(failures.length)throw new AggregateError(failures.map(f=>f.reason),'offline interaction failed');
  assert.equal(new Set(trials.map(t=>t.value)).size,engines.length);
});
