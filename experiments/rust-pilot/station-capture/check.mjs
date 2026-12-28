import {observe} from '../../../tests/observe.mjs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const [exe,id,probe,option]=process.argv.slice(2);
assert(option===undefined||option==='--preview-only');
let direct=0;
const base=realpathSync(fileURLToPath(new URL('../../../bin/rust-lab/',import.meta.url)))+'\\';
for(const path of [exe,probe])assert(realpathSync(path).startsWith(base));
assert.match(id,/^[0-9a-f]{32}$/);
await observe(probe,async(status,verify)=>{
  for(let round=1;round<=3;round++)for(const mode of ['--native','--web']){
    const child=spawn(exe,[mode,id],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    const done=once(child,'close');
    const pids=[child.pid];
    const lines=[];
    async function consume(pipe){
      for await(const line of createInterface({input:pipe})){
        lines.push(line);
        console.log(round,mode,line);
        const m=line.match(/(?:host=|browser PID )(\d+)/);
        if(m)pids.push(Number(m[1]));
      }
    }
    await Promise.all([consume(child.stdout),consume(child.stderr)]);
    assert.equal((await done)[0],0);
    assert.equal(new Set(pids).size,mode==='--web'?3:2);
    verify(pids,{distinctStarts:true});
    assert(lines.includes('job empty'));
    assert(lines.some(l=>l.startsWith('station=true ')));
    if(mode==='--web'){
      assert(lines.includes('profile removed'));
      assert(lines.includes('browser verified inside job'));
      for(const i of [0,1,2])assert(lines.some(l=>l.startsWith('browser frame '+i+':')&&l.includes('six CSS samples verified')));
      assert(lines.some(l=>l.startsWith('PASS cooperative browser preview')));
    }else assert(lines.some(l=>l.startsWith('PASS native cross-process preview')));
    if(lines.some(l=>l.endsWith('generic_capture=true')))direct++;
  }
});
console.log('Cross-process previews verified 6/6. Direct capture verified '+direct+'/6.');
if(option!=='--preview-only')assert.equal(direct,6,'direct capture incomplete');
