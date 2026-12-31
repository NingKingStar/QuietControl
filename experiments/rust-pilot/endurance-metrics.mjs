import assert from 'node:assert/strict';

export function percentile(values,p){
    assert(values.length && values.every(Number.isFinite) && p>0 && p<=1);
    return [...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1];
}
export function windowSummary(rows){
    assert(rows.length);
    const summary={first:rows[0].round,last:rows.at(-1).round,points:rows.length};
    for(const k of ['handles','threads','privateMiB','commitMiB','cpuDeltaMs']){
        const values=rows.map(row=>row[k]);
        summary[k]={median:percentile(values,0.5),max:Math.max(...values)};
    }
    return summary;
}

// Verify the per-process readings against the same sample that produced the
// combined counters. LogonUI is a diagnostic observation, never a substitute
// for the focus probe and never a reason to waive a resource limit.
export function processSummary(rows,scenario){
    assert(rows.length>0&&['workspace','restart'].includes(scenario));
    const keys=['handles','threads','privateMiB','commitMiB','cpuMs'];
    const changes=[];
    let seen=0;
    const apps=new Set(),workers=new Set();
    let last;
    for(const row of rows){
        const a=row.active;
        assert.equal(typeof a.logonUiPresent,'boolean');
        if(a.logonUiPresent)seen++;
        if(last&&last.logonUiPresent!==a.logonUiPresent)changes.push(row.round);
        assert(Number.isFinite(Date.parse(a.workerStarted))&&Number.isFinite(Date.parse(a.appStarted)));
        assert(Date.parse(a.workerStarted)>=Date.parse(a.serviceStarted)&&Date.parse(a.appStarted)>=Date.parse(a.workerStarted));
        apps.add([row.pid,a.appStarted].join('/'));
        workers.add([row.session,a.workerStarted].join('/'));
        for(const key of keys){
            const x=a.controller[key],y=a.workspace[key];
            assert([x,y].every(n=>Number.isFinite(n)&&(key==='cpuMs'?n>=0:n>0)));
            if(key==='handles'||key==='threads')assert(Number.isSafeInteger(x)&&Number.isSafeInteger(y));
            assert(Math.abs(x+y-a[key])<1e-6,'inconsistent process total for '+key);
            if(scenario==='workspace')assert.equal(row[key],a[key]);
        }
        assert.equal(a.serviceCpuMs,a.controller.cpuMs);
        if(last){
            assert(a.controller.cpuMs>=last.controller.cpuMs);
            if(scenario==='workspace')assert(a.workspace.cpuMs>=last.workspace.cpuMs);
        }
        last=a;
    }
    assert.equal(workers.size,scenario==='workspace'?1:rows.length,'unexpected worker lifetimes');
    assert.equal(apps.size,workers.size,'unexpected app lifetimes');
    const out={readings:rows.length,lifetimes:workers.size,logonUiReadings:seen,logonUiChanges:changes};
    for(const role of ['controller','workspace']){
        out[role]={};
        for(const key of keys){
            const values=rows.map(r=>r.active[role][key]);
            out[role][key]={first:values[0],median:percentile(values,.5),max:Math.max(...values),last:values.at(-1)};
        }
    }
    return out;
}
export function assess(rows,{scenario,cycles,intervalMs,settled,elapsedMs,startsTracked,companions,helpers=0}){
    assert(['restart','workspace'].includes(scenario));
    assert(Number.isSafeInteger(cycles)&&cycles>=4&&Number.isSafeInteger(intervalMs)&&intervalMs>0);
    assert([helpers,companions].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=cycles));
    const expected=1+(scenario==='restart'?cycles*2:2+companions+helpers);
    const positiveId=n=>Number.isSafeInteger(n)&&n>0;
    const validResource=r=>r&&['handles','threads','privateMiB','commitMiB'].every(k=>Number.isFinite(r[k])&&r[k]>0)
        &&Number.isFinite(r.cpuMs)&&r.cpuMs>=0&&r.serviceStarted===rows[0]?.serviceStarted;
    const badCadence=rows.some((r,i)=>r.round!==i+1 || ![r.startedMs,r.finishedMs,r.clockSkewMs].every(Number.isFinite) ||
        r.startedMs<i*intervalMs-100 || r.finishedMs<=r.startedMs || r.finishedMs>=(i+1)*intervalMs ||
        Math.abs(r.clockSkewMs)>2000 || !Number.isFinite(Date.parse(r.serviceStarted)) ||
        !positiveId(r.pid)||!positiveId(r.session)||r.pid===r.session ||
        (scenario==='workspace'&&(r.pid!==rows[0].pid||r.session!==rows[0].session)) ||
        !!r.peer!==(companions>0 && r.round%(cycles/companions)===0) ||
        (r.peer&&(!positiveId(r.peer.pid)||(helpers>0&&!positiveId(r.peer.automation?.pid)))));
    const idleStep=intervalMs===60000?10000:1000;
    const badIdle=settled.some((r,i)=>r.idle!==i+1||!Number.isFinite(r.elapsedMs)||
        r.elapsedMs<cycles*intervalMs+(i+1)*idleStep-100||r.elapsedMs>=cycles*intervalMs+(i+2)*idleStep||
        r.elapsedMs>elapsedMs);
    const wrongCount=rows.length!==cycles || startsTracked!==expected ||
        rows.filter(r=>r.peer).length!==companions || rows.filter(r=>r.peer?.automation).length!==helpers ||
        (scenario==='restart'?(settled.length!==13||companions!==0):settled.length!==0);
    const problems=[];
    if(badCadence||badIdle||wrongCount||!Number.isFinite(elapsedMs)||elapsedMs<cycles*intervalMs-100)
        problems.push('coverage');
    const timeline=rows.concat(settled);
    if(timeline.some((r,i)=>!validResource(r)||!Number.isFinite(r.cpuDeltaMs)||r.cpuDeltaMs<0||
        Math.abs(r.cpuMs-(timeline[i-1]?.cpuMs??0)-r.cpuDeltaMs)>0.001)||
        rows.some(r=>!validResource(r.active))){
        problems.push('resources');
        return {hours:[],growth:{},problems,review:[],expectedStarts:expected,observedStarts:startsTracked};
    }
    const hours=[];
    for(let i=0;i<rows.length;i+=60)hours.push(windowSummary(rows.slice(i,i+60)));
    const steady=[...rows.slice(3),...settled];
    const growth={};
    for(const [k,cap] of Object.entries({handles:4,threads:4,commitMiB:4})){
        const changes=steady.map(r=>r[k]-steady[0][k]);
        growth[k]=Math.max(...changes);
        if(!Number.isFinite(growth[k])||growth[k]>cap)problems.push('peak-'+k);
    }
    const review=[];
    for(let i=2;i<hours.length;i++){
        for(const k of ['handles','threads','commitMiB','privateMiB'])for(const stat of ['median','max']){
            const [a,b,c]=hours.slice(i-2,i+1).map(h=>h[k][stat]);
            if(a<b&&b<c)review.push({endingHour:i+1,key:k,stat,values:[a,b,c]});
        }
    }
    return {hours,growth,problems,review,expectedStarts:expected,observedStarts:startsTracked};
}
