// Uses an already completed pair of smoke logs. Only the in-memory copies are changed.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readTimeline,verifyTimeline,verifyPair} from './verify-endurance.mjs';
const args=process.argv.slice(2);
const review=args.at(-1)==='--audit-incomplete';
if(review)args.pop();
const [exe,a,b,locked]=args;
assert(exe&&a&&b&&args.length<=(review?3:4),'check-endurance-logs.mjs <exe> <workspace-smoke> <restart-smoke> [incomplete-restart | --audit-incomplete]');
const original=verifyPair('--smoke',exe,a,b);
if(review){
  // A diagnosis must never upgrade the input verdict or return a passing exit code.
  assert(original.some(r=>r.verdict==='INCOMPLETE'));
  assert(original.every(r=>['SMOKE','INCOMPLETE'].includes(r.verdict)));
  process.exitCode=2;
}
const sha=createHash('sha256').update(readFileSync(exe)).digest('hex').toUpperCase();
let result={};
let count=0;
for(const [scenario,dir] of [['workspace',a],['restart',b]]){
  const raw=readTimeline(dir,sha);
  const verify=d=>verifyTimeline(d,scenario,'--smoke',sha);
  result[scenario]=verify(raw);
  if(!review)assert.equal(result[scenario].verdict,'SMOKE');
  const faults={
    'interrupted':d=>d.report.state='RUNNING',
    'wrong binary':d=>d.report.sha256='0'.repeat(64),
    'short as full':d=>d.report.result='PASS',
    'missing row':d=>d.minutes.splice(4,1),
    'lost segment':d=>d.parts.shift(),
    'wrong totals':d=>d.parts[1].samples++,
    'foreground':d=>d.parts[0].fgEvents.owned++,
    'observed coverage':d=>d.report.focus.unavailable++,
    'wrong service':d=>d.minutes[3].serviceStarted='different',
    'different workers':d=>d.minutes[2].session=d.report.pid,
    'wrong round':d=>d.minutes[4].round++,
    'corrupt sample':d=>d.minutes[4].commitMiB=0,
    'bad bytes':d=>d.minutes[4].bytes++,
    'wrong call':d=>d.calls.find(c=>c.method==='desktop_type').method='desktop_click',
    'wrong result':d=>d.calls.find(c=>c.method==='desktop_screenshot').result='ok',
    'lost readback':d=>d.calls.find(c=>c.phase==='readback').phase='initial',
    'counter mismatch':d=>d.report.metrics.calls++,
    'peak mismatch':d=>d.report.resources.growth.threads++,
    'wrong time':d=>d.report.finishedAt=d.report.startedAt,
    'truncated tail':d=>d.minutes.pop()
  };
  if(raw.report.evidenceVersion>=2)Object.assign(faults,{
    'replaced request journal':d=>d.journal[3].ms++,
    'incomplete request journal':d=>d.journal.pop(),
    'missing schema':d=>delete d.report.evidenceVersion,
    'controller count':d=>d.minutes[1].active.controller.handles++,
    'worker count':d=>d.minutes[1].active.workspace.threads++,
    'unknown session state':d=>delete d.minutes[1].active.logonUiPresent,
    'inconsistent role summary':d=>d.report.processMetrics.workspace.commitMiB.max++
  });
  if(raw.report.evidenceVersion===3)Object.assign(faults,{
    'missing size':d=>delete d.minutes[1].geometry,
    'client changed':d=>d.minutes[1].geometry.after[0]++,
    'PNG width':d=>d.minutes[1].geometry.png[0]++,
    'geometry downgrade':d=>d.report.evidenceVersion=2
  });
  for(const [kind,mutate] of Object.entries(faults)){
    const copy=structuredClone(raw);
    mutate(copy);
    assert.throws(()=>verify(copy),null,kind);
    count++;
  }
  result.mutations=Object.keys(faults);
}
assert.throws(()=>verifyPair('--eight-hours',exe,a,b));
assert.throws(()=>verifyPair('--smoke',exe,b,a));
assert.throws(()=>verifyPair('--smoke',exe,b,b));
result.rejected=count+3;
if(review)result.status='INCOMPLETE';
if(locked){
  const partial=verifyPair('--smoke',exe,a,locked);
  assert.equal(partial[1].verdict,'INCOMPLETE');
  result.partial=partial[1];
}
console.log(JSON.stringify(result));
