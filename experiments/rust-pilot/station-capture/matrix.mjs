import {observe} from '../../../tests/observe.mjs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {realpathSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const [exe,id,probe]=process.argv.slice(2);
const base=realpathSync(fileURLToPath(new URL('../../../bin/rust-lab/',import.meta.url)))+'\\';
for(const path of [exe,probe])assert(realpathSync(path).startsWith(base));
assert.match(id,/^(desktop|[0-9a-f]{32})$/);
const results=[];
await observe(probe,async(_,verify)=>{
  const masks=id==='desktop'?[223]:[223,0,6,217,1,222];
  for(let round=1;round<=3;round++)for(const mask of round===3?['auto']:round===1?masks:[...masks].reverse()){
    const args=mask==='auto'?['--auto-web',id]:['--probe-web',id,String(mask)];
    const child=spawn(exe,args,{windowsHide:true,stdio:['ignore','pipe','pipe']});
    const done=once(child,'close');
    let log='';
    for(const pipe of [child.stdout,child.stderr]){
      pipe.setEncoding('utf8');
      pipe.on('data',data=>{log+=data;process.stdout.write(data);});
    }
    const [code]=await done;
    const pids=[child.pid,...Array.from(log.matchAll(/(?:host=|browser PID )(\d+)/g),m=>Number(m[1]))];
    verify(pids,{distinctStarts:true});
    if(mask==='auto'){
      const route=log.match(/^route=(.+)$/m)?.[1];
      const ok=m=>results.filter(r=>r.mask===m).every(r=>r.status==='verified');
      const expected=ok(223)?'full-limits':id==='desktop'?'private-station-required':ok(0)?'private-station':'unavailable';
      assert.equal(route,expected);
      assert.equal(code,['private-station-required','unavailable'].includes(route)?2:0);
      const attempts=ok(223)||id==='desktop'?1:2;
      for(const marker of ['job empty','profile removed','host=']){
        assert.equal(log.split(marker).length-1,attempts);
      }
      results.push({round,mask,status:route});
      continue;
    }
    assert.equal(code,0);
    assert(log.includes('job empty') && log.includes('profile removed'));
    assert(log.includes('limits='+mask));
    const status=log.match(/^result=(.+)$/m)?.[1];
    if(status==='verified'){
      assert.equal(new Set(pids).size,3);
      assert(log.includes('browser verified inside job'));
      for(const i of [0,1,2]){
        assert(log.includes('DOM verified step='+i));
        assert(log.includes('browser frame '+i+':'));
      }
    }else{
      assert.equal(status,'renderer-launch-failed-18');
      assert(log.includes('code=18'));
    }
    results.push({round,mask,status});
  }
});
console.table(results);
writeFileSync(join(dirname(probe),'matrix.json'),JSON.stringify(results,null,2),{flag:'wx'});
