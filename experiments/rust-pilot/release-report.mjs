// Durable local acceptance report. A truncated run must not be read as a pass.
import assert from 'node:assert/strict';
import {closeSync,fsyncSync,openSync,renameSync,writeFileSync} from 'node:fs';

export function persist(file,record){
    const tmp=file+'.writing';
    const fd=openSync(tmp,'w');
    try{
        writeFileSync(fd,JSON.stringify(record,null,2)+'\n');
        fsyncSync(fd);
    }finally{closeSync(fd);}
    renameSync(tmp,file);
}

export function verdict(r,expected){
    if(!r||!Array.isArray(r.results)||!Array.isArray(expected)||!expected.length)return 'INCOMPLETE';
    if(r.state==='ABORTED'||r.results.some(row=>row?.state==='FAIL'))return 'FAIL';
    if(r.state!=='FINISHED'||!r.finishedAt||!r.startedAt||!/^[A-F0-9]{64}$/.test(r.sha256)||
        r.archiveSha256!==r.sha256||new Set(expected).size!==expected.length||
        !Array.isArray(r.expected)||r.expected.length!==expected.length||
        r.results.length!==expected.length)return 'INCOMPLETE';
    return expected.every((name,i)=>r.expected[i]===name && r.results[i]?.name===name &&
        r.results[i].state==='PASS')?'PASS':'INCOMPLETE';
}

export function journal(file,meta,expected){
    assert(expected.length>0&&new Set(expected).size===expected.length);
    const report={...meta,expected:[...expected],startedAt:new Date().toISOString(),
        state:'RUNNING',results:expected.map(name=>({name,state:'PENDING'}))};
    const save=()=>persist(file,report);
    save();
    const record=(name,state,detail={})=>{
        assert.equal(report.state,'RUNNING');
        const row=report.results.find(r=>r.name===name);
        assert(row?.state==='PENDING','unknown or duplicate test '+name);
        assert(['FAIL','INCOMPLETE','PASS'].includes(state));
        Object.assign(row,detail,{name,state,endedAt:new Date().toISOString()});
        save();
    };
    const finish=(err)=>{
        assert.equal(report.state,'RUNNING');
        report.finishedAt=new Date().toISOString();
        report.state=err?'ABORTED':'FINISHED';
        if(err)report.reason=String(err.code||err.message||err).slice(0,600);
        report.verdict=verdict(report,expected);
        save();
        return {PASS:0,FAIL:1,INCOMPLETE:2}[report.verdict];
    };
    return {report,save,record,finish};
}

const sources=['fgEvents','focusEvents','fgSamples','focusSamples'];
const count=n=>Number.isSafeInteger(n)&&n>=0;
export function coverage(f){
    if(sources.some(k=>f?.[k]?.owned>0||f?.[k]?.taskMatches>0))return 'task affected the foreground';
    if(!f||f.fgHook!==true||f.focusHook!==true||f.phase!=='stopped'||sources.some(k=>!f[k]))
        return 'missing observer report';
    // Missing pairs of fields must not compare equal. A report also needs a
    // real observation in each channel for every claimed desktop sample.
    if(!['tracked','taskIds','taskStarts','samples'].every(k=>count(f[k])&&f[k]>0)||
        f.tracked<=1||f.taskIds>f.taskStarts||f.taskStarts>f.tracked||
        f.unavailable!==0||f.treeErrors!==0||f.uncertainTaskIds!==0||
        f.missedChildren!==0||f.taskIdsTracked!==f.taskIds||f.taskStartsTracked!==f.taskStarts||
        sources.some(k=>f[k].unknown!==0||f[k].owned!==0||f[k].taskMatches!==0||f[k].noWindow!==0||
            !count(f[k].total)||f[k].other!==f[k].total)||
        f.fgSamples.total!==f.samples||f.focusSamples.total!==f.samples)
        return 'incomplete process or focus coverage';
    if(['pointerChanges','clipboardChanges','foregroundChanges','focusChanges'].some(k=>f[k]!==0))
        return 'desktop changes require attribution';
    return '';
}
export function classify(r,f,needsFocus=true){
    const reason=needsFocus?coverage(f):'';
    if(r.error||r.signal||r.status===null)
        return ['FAIL',String(r.error?.code||r.signal||'command interrupted')];
    if(reason==='task affected the foreground')return ['FAIL',reason];
    if(r.status!==0){
        if(needsFocus&&r.status===1&&reason&&f&&/^AssertionError \[ERR_ASSERTION\]: FOCUS_(UNAVAILABLE|INCOMPLETE):/m.test(r.stderr))
            return ['INCOMPLETE',reason];
        return ['FAIL','test failed, see log'];
    }
    if(/^SKIP /m.test(r.stdout+'\n'+r.stderr))return ['INCOMPLETE','test skipped, see log'];
    return reason?['INCOMPLETE',reason]:['PASS',''];
}
