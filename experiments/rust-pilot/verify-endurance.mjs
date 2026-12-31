// Re-read both completed runs without starting a desktop task or writing files.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assess,processSummary} from './endurance-metrics.mjs';
import {coverage} from './release-report.mjs';
import {verifyFormSize} from './form-image.mjs';

const hash=file=>createHash('sha256').update(readFileSync(file)).digest('hex').toUpperCase();
const positive=n=>Number.isSafeInteger(n)&&n>0;
const count=n=>Number.isSafeInteger(n)&&n>=0;
const stages=['desktop_status','list_windows'];
const modes=['--smoke','--eight-hours'];

function verifyCalls(log,rows,workspace,metrics){
    assert(Array.isArray(log)&&log.length===metrics.calls);
    let at=0,bytes=0;
    for(let round=0;round<=rows.length;round++){
        const row=rows[round-1],last=workspace&&round===rows.length;
        const expected=[];
        if(!round)expected.push('initialize','tools/list');
        else{
            if(!workspace||round===1)expected.push('desktop_start');
            if(row.peer)expected.push('desktop_start','peer');
            expected.push('initial','desktop_type','readback','desktop_screenshot');
            if(last)expected.push('final');
            if(last||!workspace)expected.push('desktop_stop');
        }
        const got=[];
        while(at<log.length&&log[at].round===round){
            const call=log[at++];
            assert.equal(call.id,at,'missing or duplicated request');
            assert(Number.isFinite(call.ms)&&call.ms>=0&&positive(call.bytes));
            bytes+=call.bytes;
            assert.equal(call.result,call.method==='desktop_screenshot'?'image':'ok');
            if(call.method==='inspect_window'){
                assert(['initial','readback','peer','final'].includes(call.phase));
                got.push(call.phase);
            }else if(!stages.includes(call.method))got.push(call.method);
            if(round&&call.id===row.calls){
                assert.equal(bytes,row.bytes,'minute byte count');
                assert.equal(call.method,workspace?'desktop_screenshot':'desktop_status');
            }
        }
        assert.deepEqual(got,expected,'unexpected operations at round '+round);
        if(round){
            assert.equal(log[row.calls-1]?.round,round,'missing minute boundary');
            if(!last)assert.equal(at,row.calls);
            assert.equal(log[at-1].method,last||!workspace?'desktop_status':'desktop_screenshot');
        }
    }
    assert.equal(at,log.length);
    assert.equal(bytes,metrics.bytes);
}

function verifyProbes(focus,parts,workspace,ids,duration){
    assert(focus.overlappingSamples&&focus.segments===parts.length&&parts.length>=3);
    assert.equal(focus.taskIds,ids.size);
    assert.equal(focus.taskIdsTracked,ids.size);
    assert(positive(focus.elapsedMs)&&focus.elapsedMs>=duration);
    const clean=coverage(focus)==='';
    for(const p of parts){
        assert(p.phase==='stopped'&&p.fgHook===true&&p.focusHook===true&&positive(p.elapsedMs));
        assert(p.taskStartsTracked===p.taskStarts&&p.taskIds===p.taskIdsTracked);
        if(clean)assert.equal(coverage(p),'','incomplete segment in clean summary');
    }
    // Overlap counts the service again, plus the live app and worker if present.
    const continued=(parts.length-1)*(workspace?3:1);
    for(const key of ['taskStarts','taskStartsTracked','tracked','samples','unavailable','missedChildren',
        'treeErrors','uncertainTaskIds','foregroundChanges','focusChanges','pointerChanges','clipboardChanges']){
        assert(parts.every(p=>count(p[key])));
        const total=parts.reduce((n,p)=>n+p[key],0);
        assert.equal(focus[key],total-(key.startsWith('taskStarts')?continued:0),key);
    }
    for(const k of ['fgSamples','focusSamples','fgEvents','focusEvents']){
        for(const key of ['total','owned','taskMatches','other','unknown','noWindow']){
            assert(parts.every(p=>count(p[k][key])));
            assert.equal(focus[k][key],parts.reduce((n,p)=>n+p[k][key],0),k+'.'+key);
        }
    }
}

export function verifyTimeline(data,scenario,mode,sha256){
    const {report:r,focus,parts,minutes,calls}=data;
    const workspace=scenario==='workspace',full=mode==='--eight-hours';
    assert(['workspace','restart'].includes(scenario)&&modes.includes(mode));
    assert.equal(r.state,'FINISHED','run was not completed');
    assert.equal(r.scenario,scenario);
    assert.equal(r.mode,mode);
    assert(/^[A-F0-9]{64}$/.test(sha256)&&r.sha256===sha256,'binary digest mismatch');
    const cycles=full?480:10,intervalMs=full?60000:6500,companions=workspace?(full?32:10):0;
    assert(r.cycles===cycles&&r.progress===cycles&&r.intervalMs===intervalMs&&r.companionStarts===companions);
    assert.equal(minutes.length,cycles+(workspace?0:13),'incomplete minute or idle log');
    const rows=minutes.slice(0,cycles),settled=minutes.slice(cycles);
    const created=Date.parse(r.createdAt),service=Date.parse(r.serviceStarted);
    const started=Date.parse(r.startedAt),finished=Date.parse(r.finishedAt);
    assert(created<=service&&service<=started&&finished-started>=r.elapsedMs-2000,'inconsistent service lifetime');
    assert(positive(r.pid));
    const ids=new Set([r.pid]);
    for(const row of rows){
        assert.equal(row.serviceStarted,r.serviceStarted);
        assert(Math.abs(Date.parse(row.at)-started-row.finishedMs)<=2000,'inconsistent minute timestamp');
        const active=[row.session,row.pid];
        if(row.peer)active.push(row.peer.pid,row.peer.automation.pid);
        assert(active.every(positive)&&new Set([r.pid,...active]).size===active.length+1,'invalid process set');
        for(const pid of active)ids.add(pid);
    }
    verifyCalls(calls,rows,workspace,r.metrics);
    if(r.evidenceVersion!==undefined||r.processMetrics||data.journal||rows.some(row=>row.active?.controller)){
        assert([2,3].includes(r.evidenceVersion),'invalid evidence version');
        if(r.evidenceVersion===3||rows.some(row=>Object.hasOwn(row,'geometry'))){
            assert.equal(r.evidenceVersion,3,'missing geometry version');
            for(const {geometry:g} of rows){
                verifyFormSize(g?.before);
                assert.deepEqual(g.after,g.before,'client changed during input');
                assert.deepEqual(g.png,g.after,'PNG size differs from client');
            }
        }
        assert.deepEqual(data.journal,calls,'request journal and final record differ');
        assert.deepEqual(processSummary(rows,scenario),r.processMetrics,'per-process totals do not match');
    }
    assert.deepEqual(focus,r.focus);
    verifyProbes(focus,parts,workspace,ids,r.elapsedMs);
    const resources=assess(rows,{scenario,cycles,intervalMs,settled,elapsedMs:r.elapsedMs,
        startsTracked:focus.taskStartsTracked,companions,helpers:companions});
    assert.deepEqual(resources,r.resources,'resource summary differs from minute records');
    assert.deepEqual(r.hours,full?resources.hours:[]);
    const reason=coverage(focus);
    assert.equal(r.coverage,reason);
    const verdict=resources.problems.length||reason==='task affected the foreground'?'FAIL':
        reason||resources.review.length?'INCOMPLETE':full?'PASS':'SMOKE';
    assert.equal(r.result,verdict,'reported result disagrees with evidence');
    return {scenario,verdict,cycles,segments:parts.length,taskStarts:focus.taskStartsTracked,
        samples:focus.samples,unavailable:focus.unavailable,coverage:reason,peaks:resources.growth,
        problems:resources.problems,review:resources.review};
}

export function readTimeline(dir,sha256){
    assert.equal(hash(join(dir,'audit.exe')),sha256,'test executable differs from candidate');
    const read=name=>readFileSync(join(dir,name),'utf8');
    const json=name=>JSON.parse(read(name));
    const files=readdirSync(dir).filter(f=>/^focus-.*\.json$/i.test(f)).sort();
    const parts=files.map((f,i)=>{
        assert.equal(f,'focus-'+String(i+1).padStart(3,'0')+'.json','missing segment');
        return json(f);
    });
    const journal=readdirSync(dir).includes('requests.jsonl')?
        read('requests.jsonl').trimEnd().split(/\r?\n/).map(s=>JSON.parse(s)):undefined;
    return {report:json('endurance.json'),focus:json('focus.json'),calls:json('timings.json'),parts,journal,
        minutes:read('minutes.jsonl').trimEnd().split(/\r?\n/).map(s=>JSON.parse(s))};
}

export function verifyPair(mode,exe,first,second){
    assert(modes.includes(mode)&&basename(exe).toLowerCase()==='quiet-rust.exe');
    const sha256=hash(exe);
    const a=readTimeline(first,sha256),b=readTimeline(second,sha256);
    assert(Date.parse(a.report.finishedAt)<=Date.parse(b.report.createdAt),'overlapping or reversed runs');
    return [verifyTimeline(a,'workspace',mode,sha256),verifyTimeline(b,'restart',mode,sha256)];
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
    try{
        assert.equal(process.argv.length,6,'verify-endurance.mjs --smoke|--eight-hours <quiet-rust.exe> <workspace-dir> <restart-dir>');
        const pair=verifyPair(...process.argv.slice(2));
        console.log(JSON.stringify(pair,null,2));
        process.exitCode=pair.some(r=>r.verdict==='FAIL')?1:pair.some(r=>r.verdict==='INCOMPLETE')?2:0;
    }catch(error){
        console.error('Evidence rejected',error.message.slice(0,300));
        process.exitCode=1;
    }
}
