// Paired private fixture comparison. Report focus coverage separately from
// performance; functional or output mismatches invalidate the comparison.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {persist,classify} from './release-report.mjs';
import {percentile} from './endurance-metrics.mjs';

const here=dirname(fileURLToPath(import.meta.url)),lab=realpathSync(resolve(here,'../../bin/rust-lab'));
const modes=['baseline','candidate'];
const paths=process.argv.slice(2).map(f=>realpathSync(f));
assert(paths.length===2 && paths.every(f=>f.startsWith(lab+'\\')&&basename(f)==='quiet-rust.exe'));
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex').toUpperCase();
const hashes=paths.map(sha);
assert.notEqual(hashes[0],hashes[1],'identical desktop binaries');
const dir=mkdtempSync(join(lab,'paired-')),file=join(dir,'paired.json'),rounds=80;
console.log('Comparison',dir);
const report={state:'RUNNING',rounds,hashes,expected:6,runs:[],startedAt:new Date().toISOString()};
const save=()=>persist(file,report);
const read=(d,f)=>JSON.parse(readFileSync(join(d,f+'.json'),'utf8'));
const operations={
    desktop_start:'ok',initial:'ok',desktop_type:'ok',readback:'ok',
    desktop_screenshot:'image',desktop_stop:'ok',stale:'expected-error'
};
function summarize(timings){
    const out={};
    for(const [phase,result] of Object.entries(operations)){
        const selected=timings.filter(t=>(t.phase||t.method)===phase);
        const start=phase==='stale'?2:1;
        assert.equal(selected.length,rounds-start+1,phase+' count');
        assert(selected.every((t,i)=>t.result===result&&t.round===i+start&&t.ms>=0),phase+' outcome');
        const ms=selected.map(t=>t.ms);
        out[phase]={n:ms.length,p50:percentile(ms,0.50),p95:percentile(ms,0.95),result};
    }
    return out;
}
save();
try{
    let reference;
    for(let index=0;index<report.expected;index++){
        const variant=index%2,mode=modes[variant],exe=paths[variant];
        const r=spawnSync(process.execPath,[join(here,'check-soak.mjs'),exe,String(rounds),'workflow'],
            {cwd:here,windowsHide:true,encoding:'utf8',timeout:60000+rounds*10000});
        writeFileSync(join(dir,(index+1)+'-'+mode+'.log'),(r.stdout||'')+'\n'+(r.stderr||''));
        const path=r.stdout?.match(/^Private test (.+)$/m)?.[1].trim();
        assert(path&&dirname(path)===lab&&realpathSync(path)===path,'no audited folder');
        const focus=read(path,'focus');
        const [state,reason]=classify(r,focus);
        assert.notEqual(state,'FAIL','invalid run '+path);
        assert.equal(focus.taskStartsTracked,2*rounds+1);
        const {engine,...spec}=read(path,'page-checks');
        assert.equal(engine,hashes[variant]);
        assert.equal(engine,sha(exe));
        assert.equal(spec.pages.length,2*rounds);
        reference??=spec;
        assert.deepEqual(spec,reference,'ordered control output or fixture changed');
        const operations=summarize(read(path,'timings'));
        const resources=read(path,'idle-resources').summary;
        assert.equal(resources.cycles,rounds);
        report.runs.push({mode,folder:basename(path),state,reason,operations,resources,
            samples:focus.samples,missed:focus.missedChildren,unavailable:focus.unavailable});
        save();
        console.log(index+1,mode,'P95',operations.initial.p95,operations.readback.p95,state);
    }
    report.matches=reference.pages.length*report.expected;
    report.identicalOutput=true;
    report.comparison={};
    for(const phase of Object.keys(operations)){
        const [before,after]=modes.map(mode=>percentile(report.runs.filter(r=>r.mode===mode)
            .map(r=>r.operations[phase].p95),0.5));
        const cap=phase==='initial'?175:phase==='readback'?129:null;
        const target=phase==='stale'?null:cap?after<=cap&&after<=before*.85:after<=before*1.1;
        report.comparison[phase]={before,after,changePct:+(100*(after/before-1)).toFixed(2),target};
    }
    report.focusComplete=report.runs.every(r=>r.state==='PASS');
    report.targetsMet=Object.values(report.comparison).every(o=>o.target!==false);
    report.state='FINISHED';
    console.log(JSON.stringify(report.comparison));
    process.exitCode=report.focusComplete&&report.targetsMet?0:2;
}catch(e){
    report.state='ABORTED';
    report.error=e.message.slice(0,250);
    throw e;
}finally{report.finishedAt=new Date().toISOString();save();}
