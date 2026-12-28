import {observe} from '../../../tests/observe.mjs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';

const [exe,id,probe]=process.argv.slice(2);
const base=realpathSync(fileURLToPath(new URL('../../../bin/rust-lab/',import.meta.url)))+'\\';
for(const path of [exe,probe])assert(realpathSync(path).startsWith(base));
assert.match(id,/^(desktop|[0-9a-f]{32})$/);
const privateStation=id!=='desktop';
const desktops=new Set();
await observe(probe,async(_,verify)=>{
  async function run(commands,reason,wait=0){
    const p=spawn(exe,['--session',id],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    const done=once(p,'close');
    let out='',err='';
    p.stdout.on('data',b=>{out+=b;process.stdout.write(b);});
    p.stderr.on('data',b=>{err+=b;process.stderr.write(b);});
    p.stdin.on('error',()=>{});
    if(wait)await sleep(wait);
    if(commands!==null)p.stdin.end(commands);
    const [code]=await done;
    const pids=[p.pid,...Array.from((out+'\n'+err).matchAll(/(?:worker=|host=|chrome=|browser PID )(\d+)/g),m=>Number(m[1]))];
    verify(pids,{distinctStarts:true});
    assert.equal(code,reason==='invalid'?3:0);
    assert(out.startsWith('ready private='+privateStation));
    assert(out.includes('released reason='+reason+' tasks='));
    for(const [,key] of out.matchAll(/task-desktop=([a-f0-9]{32})/g)){
      assert(!desktops.has(key),'desktop reused');
      desktops.add(key);
    }
    return out;
  }
  if(privateStation){
    // The one-time creator holds the station for only 15s. The parent
    // must pass an already created station and verify the creator's exit.
    const out=await run('web\nnative\nweb\nchrome\nchrome\nstop\n','stop',16000);
    assert.equal(out.match(/^complete \d+$/gm)?.length,5);
    assert.equal(out.match(/^route=/gm)?.length,1);
    assert.equal(out.match(/^result=verified$/gm)?.length,2);
    assert.equal(out.match(/^result=chrome-verified$/gm)?.length,2);
    assert(out.includes('chrome verified reversed=false')&&out.includes('chrome verified reversed=true'));
    assert.equal(out.match(/^job empty$/gm)?.length,desktops.size);
    assert.equal(out.match(/^profile removed$/gm)?.length,desktops.size-1);
    assert(desktops.size===5||desktops.size===6);
  }else{
    const out=await run('native\nweb\nnative\nstop\n','stop');
    assert(out.includes('complete 1')&&out.includes('complete 3'));
    assert(out.includes('blocked 2')||out.includes('complete 2'));
    assert.equal(out.match(/^job empty$/gm)?.length,3);
    assert.equal(desktops.size,3);
    // Let the observer register short-lived idle owners before disconnect.
    await run('','eof',650);
    await run('chrome --other\n','invalid',650);
    await run(null,'idle');
  }
});
console.log('PASS independent task desktops:',desktops.size);
