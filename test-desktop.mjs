// Tests only the bundled demo started by --mcp-desktop. No live application arguments.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const exe=fileURLToPath(new URL('./QuietControl.exe',import.meta.url));
const bench=process.argv.includes('--bench');
const readback=process.argv.includes('--readback');
const started=performance.now();
const server=spawn(exe,['--mcp-desktop'],{windowsHide:true});
const exited=once(server,'exit');
server.stderr.pipe(process.stderr);
const lines=createInterface({input:server.stdout})[Symbol.asyncIterator]();
const timeout=setTimeout(()=>{server.kill(); throw Error('desktop test timeout');},bench?90000:30000);
let seq=0, recording=false;
const traffic={calls:0,resultTextBytes:0,requestArgsBytes:0};
function send(message) {
  server.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
}
async function rpc(method,params={}) {
  send({id:++seq,method,params});
  const line=await lines.next();
  assert(!line.done,'desktop server exited');
  const reply=JSON.parse(line.value);
  assert.equal(reply.id,seq);
  assert(!reply.error,JSON.stringify(reply.error));
  return reply.result;
}
async function call(name,args={},reject=false) {
  const r=await rpc('tools/call',{name,arguments:args});
  const part=r.content[0];
  assert.equal(r.isError,reject,name+': '+(part.text||part.type));
  if(reject) { assert.equal(part.type,'text'); return; }
  if(name==='desktop_screenshot') {
    assert.equal(part.type,'image');
    assert.equal(part.mimeType,'image/png');
    const png=Buffer.from(part.data,'base64');
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16),640);
    assert.equal(png.readUInt32BE(20),400);
    return png;
  }
  if(recording) {
    traffic.calls++;
    traffic.resultTextBytes+=Buffer.byteLength(part.text);
    traffic.requestArgsBytes+=Buffer.byteLength(JSON.stringify(args));
  }
  return JSON.parse(part.text);
}
async function until(read,accept,reason) {
  const end=performance.now()+5000;
  do {
    const result=await read();
    if(accept(result)) return result;
    await delay(40);
  } while(performance.now()<end);
  throw Error(reason);
}
function alive(pid) {
  try { process.kill(pid,0); return true; } // Signal zero checks existence only.
  catch(e) { if(e.code==='ESRCH') return false; throw e; }
}

// PowerShell runs outside the timed actions and samples only our two processes.
function sample(pid) {
  assert(Number.isSafeInteger(pid) && pid>0 && pid!==server.pid);
  const ps=`
    $ErrorActionPreference='Stop'
    $data=@{}
    foreach ($entry in @{service=${server.pid};fixture=${pid}}.GetEnumerator()) {
      $p=Get-Process -Id $entry.Value
      $data[$entry.Key]=@($p.TotalProcessorTime.TotalMilliseconds,$p.WorkingSet64,$p.PeakWorkingSet64)
    }
    ConvertTo-Json -Compress -InputObject $data`;
  return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],
    {windowsHide:true,encoding:'utf8',timeout:8000}));
}
const round=n=>Number(n.toFixed(2));
function usage(before,after,count) {
  return Object.fromEntries(Object.keys(after).map(key=>[key,{
    cpuMs:round((after[key][0]-before[key][0])/count),
    workingMiB:round(after[key][1]/1048576),
    lifetimePeakMiB:round(after[key][2]/1048576)
  }]));
}
function point(items,id) {
  const xy=items.find(item=>item.id===id)?.xy;
  assert(Array.isArray(xy) && xy.length===2 && xy.every(Number.isInteger),id+' coordinates missing');
  const [x,y]=xy;
  assert(x>=0 && x<640 && y>=0 && y<400,id+' coordinates out of bounds');
  return {x,y};
}
async function writeAndCount(window,input,counter,text,count) {
  await call('desktop_type',{window,...input,text});
  const args={window,...counter};
  if(readback) args.readback=true;
  const click=await call('desktop_click',args);
  let items;
  if(readback) {
    assert(click.page,click.readbackError||'missing click readback');
    const {columns,rows}=click.page;
    assert.deepEqual(columns,['name','kind','state','id','xy']);
    items=rows.map(row=>Object.fromEntries(columns.map((key,i)=>[key,row[i]])));
  } else items=(await call('inspect_window',{window})).items;
  assert.equal(items.find(row=>row.id==='input')?.state,text,'text mismatch at count '+count);
  assert(items.some(row=>row.name==='已点击 '+count+' 次'),'counter mismatch at count '+count);
}
async function benchmark(pid,window,input,counter,startupToFirstRead,pngBytes) {
  const warmups=3, rounds=30, times=[];
  const baseline=sample(pid);
  await delay(5000);
  const idle=usage(baseline,sample(pid),1);
  let before;
  for(let i=1;i<=warmups+rounds;i++) {
    if(i===warmups+1) { before=sample(pid); recording=true; }
    const text='测'+i;
    const start=performance.now();
    await writeAndCount(window,input,counter,text,i+1);
    if(recording) times.push(performance.now()-start);
  }
  recording=false;
  assert.equal(traffic.calls,rounds*(readback?2:3));
  const perTask=usage(before,sample(pid),rounds);
  times.sort((a,b)=>a-b);
  const task={count:rounds,median:round((times[rounds/2-1]+times[rounds/2])/2),
    p95:round(times[Math.ceil(rounds*.95)-1]),max:round(times.at(-1))};
  console.log(JSON.stringify({unit:'ms',startupToFirstRead,pngBytes,warmups,rounds,readback,idle,perTask,traffic,task}));
}

try {
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'desktop-test',version:'1'}});
  assert.equal(init.serverInfo.name,'quiet-desktop');
  assert.match(init.instructions,/desktop_status/);
  assert(!/desktop_start|desktop_stop|pick/.test(init.instructions),
    'fixed-mode guidance should not offer unavailable tools');
  send({method:'notifications/initialized'});
  const tools=(await rpc('tools/list')).tools.map(t=>t.name).sort();
  assert.deepEqual(tools,['desktop_click','desktop_drag','desktop_plan','desktop_screenshot','desktop_status','desktop_type','inspect_window','list_windows']);
  const status=await until(()=>call('desktop_status'),s=>s.ready===true,'desktop never ready');
  assert.equal(status.isolated,true);
  assert.equal(status.mode,'demo');
  assert(Number.isSafeInteger(status.pid) && status.pid>0 && status.pid!==server.pid);
  const list=async()=>{
    const windows=await until(()=>call('list_windows'),rows=>rows.length>0,'missing demo');
    assert.equal(windows.length,1);
    assert.equal(windows[0].pid,status.pid);
    assert(windows[0].window);
    return windows[0].window;
  };
  const previous=await list();
  const initial=await call('inspect_window',{window:previous});
  assert(initial.items.some(row=>row.name?.includes('已点击 0 次')));
  const input=point(initial.items,'input');
  const counter=point(initial.items,'counter');
  const startupToFirstRead=round(performance.now()-started);
  const window=await list();
  assert.notEqual(window,previous);
  for(const ids of [null,'input',[],[''],['input','input'],[4],['x'.repeat(257)],Array(17).fill('x')])
    await call('inspect_window',{window,ids},true);
  const subset=await call('inspect_window',{window,ids:['input','counter']});
  assert.deepEqual(subset.items.map(i=>i.id).sort(),['counter','input']);
  assert.deepEqual(point(subset.items,'input'),input);
  assert.deepEqual((await call('inspect_window',{window,ids:['no-match']})).items,[]);
  console.log('PASS targeted reads, invalid filters and missing identifiers');
  await call('desktop_click',{window:previous,x:150,y:155},true);
  await call('desktop_screenshot',{window:previous},true);
  await call('desktop_click',{window,x:640,y:155},true);
  await call('desktop_click',{window,...counter,readback:'true'},true);
  await call('desktop_type',{window,x:-1,y:80,text:'bad'},true);
  await call('desktop_drag',{window,x:120,y:285,endX:475,endY:400},true);
  for(const name of ['child_click','child_screenshot','act','execute_plan'])
    await call(name,{window,x:150,y:155},true);
  console.log('PASS isolated demo, stale IDs, invalid coordinates and foreign tools rejected');

  const before=await call('desktop_screenshot',{window});
  await call('desktop_click',{window,...input});
  await writeAndCount(window,input,counter,'QuietControl 42',1);
  await call('desktop_drag',{window,x:120,y:285,endX:475,endY:285});
  await until(()=>call('inspect_window',{window}),
    page=>page.items.some(row=>row.name==='PASS'),'text, click or drag not confirmed');
  const after=await call('desktop_screenshot',{window});
  assert(!before.equals(after),'screenshot did not change');
  console.log('PASS desktop captures, text, click and custom-drawn slider');
  if(bench) await benchmark(status.pid,window,input,counter,startupToFirstRead,before.length);
  server.stdin.end();
  const [code]=await exited;
  assert.equal(code,0);
  await until(()=>alive(status.pid),running=>!running,'demo remained after disconnect');
  console.log('PASS disconnect closed the service and its demo');
} finally {
  clearTimeout(timeout);
  if(server.exitCode===null && !server.killed) {
    server.stdin.end();
    const force=setTimeout(()=>server.kill(),4000);
    try { await exited; } finally { clearTimeout(force); }
  }
}
