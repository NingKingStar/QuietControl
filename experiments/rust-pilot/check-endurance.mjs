// One service, one fully accounted timeline. A smoke test is never an 8h pass.
import assert from 'node:assert/strict';
import {basename,join} from 'node:path';
import {appendFileSync,copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {laboratory,released,until} from './private-run.mjs';
import {roundText,verifyProjectImage,verifyFormSize} from './form-image.mjs';
import {persist,coverage} from './release-report.mjs';
import {assess,windowSummary,processSummary} from './endurance-metrics.mjs';

const [scenario,mode]=process.argv.slice(3);
assert(['restart','workspace'].includes(scenario)&&['--smoke','--smoke-no-peer-read','--eight-hours'].includes(mode)
    &&process.argv.length===5,'check-endurance.mjs <quiet-rust.exe> restart|workspace --smoke|--smoke-no-peer-read|--eight-hours');
const full=mode==='--eight-hours';
assert(mode!=='--smoke-no-peer-read'||scenario==='workspace');
const intervalMs=full?60000:6500,cycles=full?480:10,frequency=full?15:1;
const {dir,approved,compile,exercise,here,digest,run}=laboratory('endurance');
const summary=join(dir,'endurance.json'),stream=join(dir,'minutes.jsonl');
const record={scenario,mode,intervalMs,cycles,sha256:digest(run),state:'RUNNING',progress:0,evidenceVersion:3,
    createdAt:new Date().toISOString(),hours:[],companionStarts:0};
const flush=()=>persist(summary,record);
flush();
const main=join(approved,'Board-'+basename(dir)+'.exe'),partner=join(dir,'Peer.exe');
const refs=['/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'];
const form=join(here,'ProjectForm.cs');
const rows=[],settled=[];
let elapsedMs,baseline,priorCpu=0;
function checkService(s){
    assert(s.serviceStarted && s.threads>0 && s.handles>0 && s.privateMiB>0 && s.commitMiB>0);
    baseline??=s.serviceStarted;
    assert.equal(s.serviceStarted,baseline,'service changed');
}
function cpu(s){
    checkService(s);
    assert(s.cpuMs>=priorCpu,'CPU counter reset');
    s.cpuDeltaMs=s.cpuMs-priorCpu;
    priorCpu=s.cpuMs;
    return s;
}
function saveRow(row){
    appendFileSync(stream,JSON.stringify(row)+'\n',{flush:true});
    rows.push(row);
    record.progress=row.round;
    if(row.round%60===0)record.hours.push(windowSummary(rows.slice(-60)));
    flush();
    if(!full||row.round%60===0||row.round===1)
        console.log('minute',row.round,'handles',row.handles,'threads',row.threads,'commitMiB',row.commitMiB);
}

async function scenarioRun({call,launch,checked,stop,verifyStart,verifyAutomation,idleResources,activeResources,server,worker,cycle,checkpoint,metrics,recentTimings}){
    record.pid=server;
    record.startedAt=new Date().toISOString();
    flush();
    const begin=performance.now(),wall=Date.now();
    let written=0;
    function persistRequests(){
        const extra=recentTimings(written);
        if(extra.length){
            assert.equal(extra[0].id,written+1);
            appendFileSync(join(dir,'requests.jsonl'),extra.map(r=>JSON.stringify(r)+'\n').join(''),{flush:true});
            written+=extra.length;
        }
        assert.equal(written,metrics().calls);
    }
    const elapsed=()=>Math.round(performance.now()-begin);
    const untilTime=async due=>{
        while(elapsed()<due)await wait(Math.max(1,due-elapsed()));
        assert(elapsed()-due<intervalMs && Math.abs(Date.now()-wall-elapsed())<=2000,'lost sampling interval');
    };
    let mainTask,lastWindow;
    async function windowFor(pid,count){
        return until(async()=>{
            const list=await call('list_windows');
            const match=list.filter(w=>w.pid===pid && w.title==='ProjectForm '+pid && w.enabled);
            if(count===1&&list.length===1&&match.length===1)return match[0].window;
            if(count===2){
                assert(list.every(w=>w.pid===pid||w.pid===mainTask.pid));
                const utility=list.filter(w=>w.pid===pid&&!w.enabled&&w.title==='QC Utility '+pid);
                const other=list.filter(w=>w.pid===mainTask.pid&&w.enabled&&w.title==='ProjectForm '+w.pid);
                if(list.length===3&&utility.length===1&&other.length===1&&match.length===1)return match[0].window;
            }
        });
    }
    async function inspect(window,exe,phase){
        await checked(main);
        const p=await call('inspect_window',{window,refreshKnown:false},false,phase);
        assert(p.items.some(i=>i.id==='image'&&i.name===exe));
        const fields=p.items.filter(i=>i.id==='entry'&&i.xy);
        assert.equal(fields.length,1);
        verifyFormSize(p.clientSize);
        return {...fields[0],clientSize:p.clientSize};
    }
    async function addPartner(round,mark){
        const sub=join(approved,'pair-'+round);
        mkdirSync(sub);
        const file=join(sub,'Partner-'+basename(dir)+'.exe');
        copyFileSync(partner,file);
        const added=await call('desktop_start',{mode:'app',path:file,workspace:mainTask.workspace});
        assert(added.ready && added.isolated && !added.paused && added.pid===mainTask.pid);
        mark('peerStart');
        const pid=added.startedPid;
        assert.equal(await verifyStart(file,pid,digest(partner)),worker());
        mark('peerVerify');
        assert.deepEqual(added.companions,[{pid,path:file}]);
        const window=await windowFor(pid,2);
        mark('peerWindows');
        let automation;
        if(mode!=='--smoke-no-peer-read'){
            assert(!(await inspect(window,file,'peer')).state);
            mark('peerRead');
            automation=await verifyAutomation(file,pid);
            mark('verifyControlWorker');
        }
        writeFileSync(join(sub,'close-'+pid+'.signal'),'',{flag:'wx'});
        await released(pid);
        if(automation)await released(automation.pid);
        await until(async()=>{
            const s=await checked(main);
            assert.equal(s.workspace,mainTask.workspace);
            if(s.companions===undefined)return true;
            assert.deepEqual(s.companions,[{pid,path:file}]);
            return false;
        });
        record.companionStarts++;
        mark('peerRelease');
        return {pid,automation};
    }
    for(let round=1;round<=cycles;round++){
        await untilTime(intervalMs*(round-1));
        const startedMs=elapsed(),phases={};
        let prior=startedMs;
        const mark=name=>{
            const now=elapsed();
            phases[name]=now-prior;
            prior=now;
        };
        await checkpoint();
        mark('probe');
        cycle(round);
        if(!mainTask){
            mainTask=await launch(main);
            mark('launchAndVerify');
        }
        const pid=mainTask.pid,session=worker();
        const peer=scenario==='workspace' && round%frequency===0 ? await addPartner(round,mark):0;
        const window=await windowFor(pid,1);
        if(scenario==='restart'&&lastWindow)assert.notEqual(window,lastWindow);
        const field=await inspect(window,main,'initial');
        if(round===1||scenario==='restart')assert(!field.state);
        else assert.equal(field.state,roundText(round-1));
        const [x,y]=field.xy,text=roundText(round);
        assert((await call('desktop_type',{window,x,y,text})).dispatched);
        const after=await inspect(window,main,'readback');
        assert.equal(after.state,text);
        assert.deepEqual(after.clientSize,field.clientSize,'client changed during input');
        await checked(main);
        const png=await call('desktop_screenshot',{window});
        verifyProjectImage(png,round,after.clientSize);
        const geometry={before:field.clientSize,after:after.clientSize,png:[png.readUInt32BE(16),png.readUInt32BE(20)]};
        mark('mainWorkflow');
        const active=await activeResources();
        mark('activeSample');
        checkService(active);
        lastWindow=window;
        if(scenario==='restart'){
            await stop();mainTask=null;
            mark('stop');
        }
        const sample=cpu(scenario==='restart'?await idleResources():{...active});
        mark('finalSample');
        const finishedMs=elapsed();
        persistRequests();
        saveRow({round,pid,session,peer,geometry,startedMs,finishedMs,phases,clockSkewMs:Date.now()-wall-finishedMs,
            at:new Date().toISOString(),...sample,active,...metrics()});
        assert(finishedMs<round*intervalMs,'workload exceeded its interval');
    }
    await untilTime(intervalMs*cycles);
    if(scenario==='workspace'){
        const finalWindow=await windowFor(mainTask.pid,1);
        assert.equal((await inspect(finalWindow,main,'final')).state,roundText(cycles));
        await stop();
    }else{
        const step=full?10000:1000;
        for(let i=1;i<=13;i++){
            await checkpoint();
            await untilTime(intervalMs*cycles+i*step);
            const row={idle:i,elapsedMs:elapsed(),...cpu(await idleResources())};
            settled.push(row);
            appendFileSync(stream,JSON.stringify(row)+'\n',{flush:true});
        }
    }
    elapsedMs=elapsed();
    persistRequests();
    record.elapsedMs=elapsedMs;
    record.serviceStarted=baseline;
    record.metrics=metrics();
    flush();
}

try{
    compile(main,'winexe',refs,form);
    if(scenario==='workspace')compile(partner,'winexe',['/define:COMPANION',...refs],form);
    try{
        await exercise('',scenarioRun,full?{timeoutSeconds:3600,rotateSeconds:2700}:{timeoutSeconds:120,rotateSeconds:21});
    }catch(e){
        if(!e.message.startsWith('FOCUS_UNAVAILABLE:'))throw e;
    }
    const focus=JSON.parse(readFileSync(join(dir,'focus.json'),'utf8'));
    record.focus=focus;
    record.coverage=coverage(focus);
    const timings=JSON.parse(readFileSync(join(dir,'timings.json'),'utf8'));
    const saved=readFileSync(join(dir,'requests.jsonl'),'utf8').trimEnd().split(/\r?\n/).map(s=>JSON.parse(s));
    assert.deepEqual(saved,timings,'request journal and final record differ');
    record.processMetrics=processSummary(rows,scenario);
    record.resources=assess(rows,{scenario,cycles,intervalMs,settled,elapsedMs,
        startsTracked:focus.taskStartsTracked,helpers:rows.filter(r=>r.peer?.automation).length,companions:scenario==='restart'?0:cycles/frequency});
    if(scenario==='workspace'&&mode!=='--smoke-no-peer-read')assert(rows.filter(r=>r.peer?.automation).length===cycles/frequency);
    assert.equal(digest(run),record.sha256,'changed binary');
    const {problems,review}=record.resources;
    record.result=problems.length?'FAIL':record.coverage||review.length?'INCOMPLETE':full?'PASS':'SMOKE';
    record.state='FINISHED';
    process.exitCode=record.result==='FAIL'?1:record.result==='INCOMPLETE'?2:0;
    console.log('Resource measurements',JSON.stringify(record.resources));
    console.log(record.result,mode,scenario,record.coverage);
}catch(e){
    record.state='ABORTED';
    record.result='FAIL';
    record.reason=e.message.slice(0,350);
    throw e;
}finally{
    record.finishedAt=new Date().toISOString();
    flush();
}
