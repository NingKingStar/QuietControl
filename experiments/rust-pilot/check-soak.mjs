// Repeated private launches under one Rust service. Uses only fixture PIDs.
import assert from 'node:assert/strict';
import {join,basename} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {laboratory,until} from './private-run.mjs';
import {probeBudget} from '../../tests/observe.mjs';
import {roundText,verifyProjectImage} from './form-image.mjs';
const cycles=Number(process.argv[3]||12);
assert(Number.isInteger(cycles)&&cycles>=4&&cycles<=1000);
const variant=process.argv[4]||'workflow';
const idleSeconds=Number(process.argv[5]||0);
assert(['workflow','launch','inspect','capture'].includes(variant));
assert(Number.isInteger(idleSeconds)&&idleSeconds>=0&&idleSeconds<=130);
const {dir,approved,compile,exercise,here,run,digest}=laboratory('soak');
const exe=join(approved,'QC-'+basename(dir)+'.exe');
compile(exe,'winexe',['/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'],join(here,'ProjectForm.cs'));
const samples=[],pages=[];
const engine=digest(run);
const fixture=join(here,'ProjectForm.cs');
await exercise('',async({call,launch,checked,stop,idleResources,metrics,checkpoint,cycle})=>{
    async function sample(round,idleMs=0){
        const data=await idleResources();
        const privateBytes=Math.round(data.commitMiB*1024*1024);
        assert(Number.isSafeInteger(privateBytes)&&privateBytes>0);
        samples.push({round,idleMs,...data,privateBytes});
    }
    let previous=null;
    for(let round=1;round<=cycles;round++){
        await checkpoint();
        cycle(round);
        const s=await launch(exe);
        const window=await until(async()=>{
            const list=await call('list_windows');
            return list.length===1 && list[0].enabled && list[0].pid===s.pid &&
                list[0].title==='ProjectForm '+s.pid && list[0].window;
        });
        if(previous){
            assert.notEqual(previous,window);
            const stale=await call('inspect_window',{window:previous},true,'stale');
            assert(stale.uncertain && stale.error.includes('失效'));
        }
        let clientSize;
        const inspect=async(phase='initial')=>{
            await checked(exe);
            const page=await call('inspect_window',{window,refreshKnown:false},false,phase);
            assert(page.items.some(i=>i.id==='image'&&i.name===exe));
            assert(!page.partial && !page.nextOffset && !page.scope);
            if(phase==='initial')clientSize=page.clientSize;
            else assert.deepEqual(page.clientSize,clientSize,'client changed during input');
            assert.equal(page.items.filter(i=>i.id==='toggle'&&i.name==='Review'&&i.xy).length,1);
            assert.equal(page.items.filter(i=>i.id==='status'&&i.name==='Draft').length,1);
            // Compare the complete ordered output between builds. Normalize
            // only values that identify this generated application instance.
            const rows=page.items.map(i=>({...i,name:i.name===exe?'[app]':
                i.name==='ProjectForm '+s.pid?'[title]':i.name}));
            const hash=createHash('sha256').update(JSON.stringify([page.interaction,rows])).digest('hex');
            pages.push({round,phase,count:rows.length,hash});
            const items=page.items.filter(i=>i.id==='entry'&&i.xy);
            assert.equal(items.length,1);
            return items[0];
        };
        if(variant==='inspect'||variant==='workflow'){
            const field=await inspect();
            assert(!field.state,'state carried across sessions');
            if(variant==='workflow'){
                const [x,y]=field.xy;
                const text=roundText(round);
                assert((await call('desktop_type',{window,x,y,text})).dispatched);
                assert.equal((await inspect('readback')).state,text);
            }
        }
        if(variant==='capture'||variant==='workflow'){
            await checked(exe);
            const png=await call('desktop_screenshot',{window});
            verifyProjectImage(png,variant==='capture'?null:round,clientSize);
        }
        await stop();
        previous=window;
        if(round<=2||round%4===0||round===cycles)await sample(round);
    }
    const start=performance.now();
    for(let i=0;i<idleSeconds;i+=10){
        await checkpoint();
        await wait(Math.min(10,idleSeconds-i)*1000);
        await sample(cycles,Math.round(performance.now()-start));
    }
    // Allow lazy initialization during the first four cycles. Check the
    // high-water mark too, so a dip on the last sample cannot mask a leak.
    const steady=samples.filter(r=>r.round>=4);
    const growth=k=>Math.max(...steady.map(r=>r[k]))-steady[0][k];
    const summary={cycles,handleGrowth:growth('handles'),privateGrowth:growth('privateBytes'),
        threadGrowth:growth('threads'),first:samples[0].handles,last:samples.at(-1).handles};
    assert.equal(digest(run),engine);
    writeFileSync(join(dir,'page-checks.json'),JSON.stringify({engine,form:digest(fixture),
        marker:digest(join(here,'form-image.mjs')),pages},null,2));
    writeFileSync(join(dir,'idle-resources.json'),JSON.stringify({variant,summary,samples,...metrics()},null,2));
    console.log('Idle resource measurements',JSON.stringify(summary));
    assert(summary.handleGrowth<=4,'outstanding handles after task shutdown');
    assert(summary.threadGrowth<=4,'outstanding threads after task shutdown');
    assert(summary.privateGrowth<=4*1024*1024,'idle private bytes grew by over 4 MiB');
},probeBudget(cycles,idleSeconds));
const focus=JSON.parse(readFileSync(join(dir,'focus.json'),'utf8'));
assert.equal(focus.taskStartsTracked,cycles*2+1);
assert.equal(focus.missedChildren+focus.unavailable,0,'FOCUS_INCOMPLETE: missing samples or processes');
for(const key of ['fgSamples','focusSamples','fgEvents','focusEvents'])assert.equal(focus[key].unknown,0,'FOCUS_INCOMPLETE: '+key);
console.log('PASS',variant,'restarts, stale IDs and release',JSON.stringify(samples));
