// Run with node benchmark.mjs next to QuietControl.exe. No AI or user app required.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const exe = fileURLToPath(new URL('./QuietControl.exe', import.meta.url));
const start = () => performance.now();
const launch = (...args) => spawn(exe, args, { windowsHide: true });
const rounds = 30, warmups = 3;
const resources = process.argv.includes('--resources');
const compare = process.argv.includes('--compare');
let readback = process.argv.includes('--readback');
assert(!(compare && (readback || resources)), '--compare runs both modes in one process. Run --resources separately.');
const traffic = { calls: 0, resultTextBytes: 0, requestArgsBytes: 0 };
let recording = false;
const samples = { task: [], actRpc: [], verifyAfterRpc: [], step: [] };
const paired = { separate: [], readback: [] };
const millis = n => Number(n.toFixed(2));
function stats(values) {
  const sorted = [...values].sort((a,b) => a-b);
  const at = p => sorted[Math.ceil(p*sorted.length)-1];
  return { count: values.length, median: millis((at(.5)+sorted[Math.floor(sorted.length/2)])/2),
           p95: millis(at(.95)), max: millis(at(1)) };
}

const t0 = start();
const fixture = launch('--fixture');
const server = launch('--mcp', '--app', 'QuietControl');
// Sample only this benchmark's processes. PowerShell runs outside timed tasks.
function sample() {
  const script = `
    $ErrorActionPreference='Stop'
    $data = @{}
    foreach ($entry in @{service=${server.pid};fixture=${fixture.pid}}.GetEnumerator()) {
      $p = Get-Process -Id $entry.Value
      $data[$entry.Key] = @($p.TotalProcessorTime.TotalMilliseconds,$p.WorkingSet64,$p.PeakWorkingSet64)
    }
    ConvertTo-Json -Compress -InputObject $data`;
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true, encoding:'utf8'}));
}
function usage(before, after, count) {
  return Object.fromEntries(Object.keys(after).map(key => [key, {
    cpuMs: millis((after[key][0]-before[key][0])/count),
    workingMiB: millis(after[key][1]/1048576),
    lifetimePeakMiB: millis(after[key][2]/1048576)
  }]));
}
server.stderr.pipe(process.stderr);
const replies = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
const stop = () => { server.kill(); fixture.kill(); };
const timer = setTimeout(() => { stop(); throw Error('Timeout'); }, 90000);
process.on('exit', stop);
let id = 0;
function send(message) {
  server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}
async function rpc(method, params) {
  send({ id: ++id, method, params });
  const reply = await replies.next();
  assert(!reply.done, 'server exited');
  const result = JSON.parse(reply.value);
  assert.equal(result.id, id);
  assert(!result.error, JSON.stringify(result.error));
  return result.result;
}
async function tool(name, args = {}) {
  const res = await rpc('tools/call', { name, arguments: args });
  assert(!res.isError, res.content[0].text);
  if (recording) {
    traffic.calls++;
    traffic.resultTextBytes += Buffer.byteLength(res.content[0].text);
    traffic.requestArgsBytes += Buffer.byteLength(JSON.stringify(args));
  }
  return JSON.parse(res.content[0].text);
}
try {
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {},
                            clientInfo: { name: 'local-benchmark', version: '1' } });
  send({ method: 'notifications/initialized' });
  await rpc('tools/list', {});
  let target;
  for (let i=0; i<100 && !target; i++) {
    target = (await tool('list_windows')).find(w => w.pid === fixture.pid);
    if (!target) await delay(20);
  }
  assert(target, 'test window not found');
  const inspect = async () => (await tool('inspect_window', { window: target.window })).items;
  let items = await inspect();
  const ready = millis(start() - t0);
  let idle, before;
  if (resources) {
    const initial = sample();
    await delay(5000);
    idle = usage(initial, sample(), 1);
  }
  let foregroundChanges = 0, retries = 0;
  const total = compare ? 2*rounds : rounds;
  for (let round=1; round<=warmups+total; round++) {
    const measure = round > warmups;
    // ABBA alternation keeps the two modes close in time on the same machine.
    if (compare) readback = [1,2].includes((round-warmups-1+4)%4);
    if (measure && !recording) {
      if (resources) before = sample();
      recording = true;
    }
    const text = '后台测试 ' + round;
    const taskStart = start();
    for (const [name,action,expected] of [
      ['练习文本','写入',text],
      ['启用练习选项','切换',round%2 ? 'ToggleState_On' : 'ToggleState_Off'],
      ['计数加一','点击','已点击 ' + round + ' 次']
    ]) {
      const find = item => item.name===name && item.action===action;
      const matches = items.filter(find);
      assert.equal(matches.length, 1, name);
      const args = { token: matches[0].token, action };
      if (action==='写入') args.text = text;
      if (readback) args.readback = true;
      const begin = start();
      const result = await tool('act', args);
      const dispatched = start();
      assert(result.dispatched);
      // A foreground change invalidates the returned page. Only this isolated
      // fixture test can resume by inspecting its own PID without human review.
      if (readback && !result.foregroundChanged) assert(result.page, result.readbackError || 'missing readback');
      if (result.foregroundChanged && measure) foregroundChanges++;
      // Re-read on delayed UI updates. Never retry the action itself.
      for (let attempt=0;;attempt++) {
        if (readback && result.page && !attempt) {
          const {columns, rows} = result.page;
          items = rows.map(row => Object.fromEntries(row.map((v,i)=>[columns[i],v])));
        } else items = await inspect();
        if (action==='点击' ? items.some(i=>i.name===expected) : items.find(find)?.state===expected) break;
        assert(start()-dispatched < 2000, 'state not confirmed: '+action);
        if (measure) retries++;
        await delay(10);
      }
      if (measure) {
        const done = start();
        samples.actRpc.push(dispatched-begin);
        samples.verifyAfterRpc.push(done-dispatched);
        samples.step.push(done-begin);
      }
    }
    if (measure) {
      const ms = start()-taskStart;
      samples.task.push(ms);
      if (compare) paired[readback ? 'readback' : 'separate'].push(ms);
    }
  }
  const perTask = resources ? usage(before, sample(), rounds) : undefined;
  if (compare) console.log(JSON.stringify({unit:'ms',separate:stats(paired.separate),
    readback:stats(paired.readback),foregroundChanges,retries}));
  else console.log(JSON.stringify({ unit:'ms', startupToFirstRead:ready, items:items.length, warmups, rounds,
    readback, idle, perTask, traffic,
    foregroundChanges, retries, ...Object.fromEntries(Object.entries(samples).map(([key,v])=>[key,stats(v)])) }));
} finally {
  clearTimeout(timer);
  stop();
  process.off('exit', stop);
}
