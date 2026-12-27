import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {createInterface} from 'node:readline';

// The probe watches this test runner's process tree. Start all children only
// after ready. No system-wide keyboard or mouse hooks are installed.
export async function observe(probe,task) {
  const child=spawn(probe,['300',String(process.pid)],{windowsHide:true});
  child.stderr.pipe(process.stderr);
  const done=once(child,'close');
  const input=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function read(phase) {
    const line=await input.next();
    assert(!line.done,'observer disconnected');
    const r=JSON.parse(line.value);
    assert.equal(r.phase,phase);
    return r;
  }
  async function status(label) {
    child.stdin.write('status\n');
    const snapshot=await read('running');
    console.log(label,JSON.stringify(snapshot));
    return snapshot;
  }
  const ids=new Set();
  const starts=[];
  let checkStarts=false;
  function verifyTasks(pids,{distinctStarts=false}={}) {
    assert(pids.length && pids.every(p=>Number.isSafeInteger(p) && p>0));
    if(distinctStarts) checkStarts=true;
    for(const pid of pids) {
      if(distinctStarts || !ids.has(pid)) starts.push(pid);
      ids.add(pid);
    }
  }
  try {
    await read('ready');
    await task(status,verifyTasks);
  } finally {
    if(ids.size) child.stdin.write('verify '+starts.join(' ')+'\n');
    child.stdin.end();
    const report=await read('stopped');
    writeFileSync(join(dirname(probe),'focus.json'),JSON.stringify(report,null,2)+'\n');
    console.log('focus',JSON.stringify(report));
    const unknownEvents=report.fgEvents.unknown+report.focusEvents.unknown;
    const unknownSamples=report.fgSamples.unknown+report.focusSamples.unknown;
    const untrackedTasks=ids.size-report.taskIdsTracked;
    if(report.missedChildren || report.unavailable || unknownEvents || unknownSamples || untrackedTasks)
      console.warn('Incomplete attribution',JSON.stringify({unknownEvents,unknownSamples,
        unavailable:report.unavailable,missedChildren:report.missedChildren,untrackedTasks}));
    assert.equal((await done)[0],0);
    assert(report.fgHook && report.focusHook && report.samples>0 && report.tracked>1);
    assert.equal(report.treeErrors,0,'process discovery unavailable');
    if(report.missedReasons) assert.equal(Object.values(report.missedReasons).reduce((a,b)=>a+b,0),
      report.missedChildren,'incomplete process discovery diagnostics');
    assert.equal(report.taskIds,ids.size,'task PID audit missing');
    if(checkStarts) {
      assert.equal(report.taskStarts,starts.length,'workflow launch audit missing');
      assert.equal(report.taskStartsTracked,starts.length,'not all workflow process lifetimes were observed');
    }
    for(const key of ['fgSamples','focusSamples','fgEvents','focusEvents']) {
      assert.equal(report[key].owned,0,'test process matched '+key);
      assert.equal(report[key].taskMatches,0,'workflow PID matched '+key);
    }
  }
}
