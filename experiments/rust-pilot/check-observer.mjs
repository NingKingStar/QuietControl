// The real probe must cover a live server across two handoffs. No UI launched.
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {laboratory} from './private-run.mjs';
import {observe} from '../../tests/observe.mjs';

const {dir,exercise,probe}=laboratory('overlap');
const expire=join(dir,'expiry','FocusProbe.exe');
mkdirSync(join(dir,'expiry'));
copyFileSync(probe,expire);
await assert.rejects(observe(expire,async()=>{await wait(1400);},{timeoutSeconds:1}),/unexpected observer phase/);
await assert.rejects(observe(join(dir,'missing.exe'),async()=>{}),/disconnected|ENOENT/);
await assert.rejects(observe(expire,async()=>{
    await wait(1400);
    throw new Error('fixture startup failed');
},{timeoutSeconds:1}),err=>err instanceof AggregateError && err.errors.length===2 &&
    err.errors[0].message==='fixture startup failed'&&/unexpected observer phase/.test(err.errors[1].message));
console.log('PASS missing and expired probes stop the audit without hiding the original error');
let deferred;
try{
    await exercise('',async({checkpoint,state})=>{
        for(let i=0;i<2;i++){
            await wait(700);
            assert(await checkpoint());
            assert.equal((await state()).mode,'idle');
        }
        await wait(700);
    },{timeoutSeconds:20,rotateSeconds:0.4});
}catch(e){
    if(!e.message.startsWith('FOCUS_UNAVAILABLE:'))throw e;
    deferred=e;
}
const read=name=>JSON.parse(readFileSync(join(dir,name),'utf8'));
const combined=read('focus.json');
assert.equal(combined.segments,3);
assert.equal(combined.taskStartsTracked,1);
assert.equal(combined.taskStarts,1);
assert.equal(combined.taskIds,1);
for(const name of ['focus-001.json','focus-002.json','focus-003.json']){
    const segment=read(name);
    assert(segment.fgHook&&segment.focusHook);
    assert.equal(segment.taskStartsTracked,1);
}
console.log('PASS live server verified separately in three overlapping segments, counted once');
if(deferred)throw deferred;
