// The service starts only the bundled demo. --bench uses a fresh service after acceptance.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const exe=fileURLToPath(new URL('./QuietDesktop.exe',import.meta.url));
const resultsOnly=process.argv.includes('--results-only');
const countLabel=n=>'已点击 '+n+' 次';
function point(items,id) {
  const xy=items.find(item=>item.id===id)?.xy;
  assert(Array.isArray(xy) && xy.length===2 && xy.every(Number.isInteger),'missing coordinates for '+id);
  return {x:xy[0],y:xy[1]};
}
function unpack(result) {
  assert(result.page,result.readbackError||'missing readback');
  const {view,columns,rows}=result.page;
  assert(typeof view==='string' && view.length>0,'missing view in readback');
  return {view,items:rows.map(row=>Object.fromEntries(columns.map((key,i)=>[key,row[i]])))};
}
function verify(page,text,n) {
  assert.equal(page.items.find(i=>i.id==='input')?.state,text);
  assert(page.items.some(i=>i.name===countLabel(n)),'counter mismatch at '+n);
}
function outcome(result,ok,completed,attempted) {
  assert.deepEqual([result.ok,result.completed,result.attempted],[ok,completed,attempted],JSON.stringify(result));
}
async function until(read,accept) {
  const deadline=performance.now()+5000;
  do {
    const result=await read();
    if(accept(result)) return result;
    await delay(40);
  } while(performance.now()<deadline);
  throw Error('isolated demo did not become ready');
}

async function run(test) {
  const server=spawn(exe,['--mcp-desktop'],{windowsHide:true});
  const exited=once(server,'exit');
  const lines=createInterface({input:server.stdout})[Symbol.asyncIterator]();
  server.stderr.pipe(process.stderr);
  const watchdog=setTimeout(()=>{server.kill(); throw Error('desktop plan test timeout');},90000);
  let seq=0;
  function send(message) {
    server.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  }
  async function rpc(method,params={}) {
    send({id:++seq,method,params});
    const line=await lines.next();
    assert(!line.done,'service disconnected');
    const reply=JSON.parse(line.value);
    assert.equal(reply.id,seq);
    assert(!reply.error,JSON.stringify(reply.error));
    return reply.result;
  }
  async function call(name,args={},reject=false,traffic) {
    const result=await rpc('tools/call',{name,arguments:args});
    const part=result.content[0];
    assert.equal(part.type,'text');
    assert.equal(result.isError,reject,name+' '+part.text);
    if(reject) return;
    if(traffic) {
      traffic.calls++;
      traffic.requestArgsBytes+=Buffer.byteLength(JSON.stringify(args));
      traffic.resultTextBytes+=Buffer.byteLength(part.text);
    }
    return JSON.parse(part.text);
  }
  try {
    const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'desktop-plan-test',version:'1'}});
    assert.equal(init.serverInfo.name,'quiet-desktop');
    send({method:'notifications/initialized'});
    assert((await rpc('tools/list')).tools.some(t=>t.name==='desktop_plan'));
    const status=await until(()=>call('desktop_status'),s=>s.ready===true);
    assert.equal(status.isolated,true);
    const windows=await until(()=>call('list_windows'),rows=>rows.length>0);
    assert.equal(windows.length,1);
    assert.equal(windows[0].pid,status.pid);
    const {window}=windows[0];
    const inspect=async()=>{
      const page=await call('inspect_window',{window});
      assert(typeof page.view==='string' && page.view.length>0,'missing inspect view');
      return page;
    };
    const initial=await inspect();
    const input=point(initial.items,'input'),counter=point(initial.items,'counter');
    const type=text=>({action:'type',...input,text});
    const click=n=>({action:'click',...counter,expectName:countLabel(n)});
    await test({window,call,inspect,initial,input,counter,type,click,service:server.pid,fixture:status.pid});
    server.stdin.end();
    assert.equal((await exited)[0],0);
  } finally {
    clearTimeout(watchdog);
    if(server.exitCode===null && !server.killed) {
      server.stdin.end();
      const force=setTimeout(()=>server.kill(),4000);
      try { await exited; } finally { clearTimeout(force); }
    }
  }
}

async function acceptance({window,call,inspect,initial,counter,type,click}) {
  const plan=(view,steps,reject=false)=>call('desktop_plan',{window,view,steps,readback:true},reject);
  const edit=type('预检不得写入');
  const drag={action:'drag',x:120,y:285,endX:475,endY:285,expectName:'PASS'};
  const invalid=[[], 'invalid', [edit,{action:'click',...counter}], [edit,{...click(1),x:640}],
    [edit,{...drag,endY:400}], [edit,type(42)], [edit,...Array.from({length:8},(_,i)=>click(i+1))]];
  let page=await inspect();
  assert.notEqual(page.view,initial.view);
  await plan(initial.view,[edit,click(1)],true);
  page=await inspect();
  assert.deepEqual(page.items,initial.items);
  for(const steps of invalid) {
    await plan(page.view,steps,true);
    page=await inspect();
    assert.deepEqual(page.items,initial.items,'failed preflight changed the demo');
  }
  console.log('PASS stale view, schema, eight-step limit, coordinates and preflight before writes');

  const text='QuietControl 42';
  const success=await plan(page.view,[type(text),click(1)]);
  outcome(success,true,2,2);
  const fresh=unpack(success);
  verify(fresh,text,1);
  assert.notEqual(fresh.view,page.view);
  await plan(page.view,[edit,click(2)],true);
  page=await inspect();
  verify(page,text,1);
  await plan(page.view,[edit,click(1)],true);
  page=await inspect();
  verify(page,text,1);
  const moved=await plan(page.view,[drag]);
  outcome(moved,true,1,1);
  page=await inspect();
  assert(page.items.some(i=>i.name==='PASS'),'custom slider was not confirmed');
  console.log('PASS two verified steps, consumed view, already satisfied target and drag');

  const changed='只执行到首次不匹配';
  const partial=await plan(page.view,[type(changed),click(999),type('不应继续')]);
  outcome(partial,false,1,2);
  verify(await inspect(),changed,2);
  console.log('PASS mismatch stops without replay or continuation, independently inspected');
  const latest=await inspect();
  await call('desktop_plan',{window,view:latest.view,steps:[type('invalid')],resultsOnly:true},true);
  let {view}=await inspect();
  for(const n of [3,4]) {
    const text='部分回读 '+n;
    const reply=await call('desktop_plan',{window,view,steps:[type(text),click(n)],readback:true,resultsOnly:true});
    outcome(reply,true,2,2);
    assert(reply.page.partial && reply.page.rows.length===2);
    const page=unpack(reply);
    verify(page,text,n);
    assert.notEqual(view,page.view);
    view=page.view;
  }
  verify(await inspect(),'部分回读 4',4);
  console.log('PASS targeted readback, fresh views and independent confirmation');
}

function stats(values) {
  const sorted=[...values].sort((a,b)=>a-b),n=sorted.length;
  const ms=value=>Number(value.toFixed(2));
  return {count:n,median:ms((sorted[(n-1)>>1]+sorted[n>>1])/2),p95:ms(sorted[Math.ceil(.95*n)-1])};
}
async function benchmark({window,call,initial,input,counter,type,click,inspect}) {
  const warmups=3,rounds=30;
  const totals=()=>({calls:0,requestArgsBytes:0,resultTextBytes:0});
  const traffic={readback:totals(),plan:totals()};
  const samples={readback:[],plan:[]};
  let view=initial.view,n=0;
  // Reverse each pair's order to balance drift and exercise both readback-to-plan paths.
  for(let pair=0;pair<warmups+rounds;pair++) {
    const measure=pair>=warmups;
    for(const mode of (pair%2?['plan','readback']:['readback','plan'])) {
      const bytes=measure?traffic[mode]:undefined;
      const text='测'+String(++n).padStart(2,'0');
      const start=performance.now();
      let result;
      if(mode==='plan') {
        result=await call('desktop_plan',{window,view,steps:[type(text),click(n)],readback:true,...(resultsOnly?{resultsOnly}: {})},false,bytes);
        outcome(result,true,2,2);
      } else {
        await call('desktop_type',{window,...input,text},false,bytes);
        result=await call('desktop_click',{window,...counter,readback:true},false,bytes);
      }
      const page=unpack(result);
      verify(page,text,n);
      assert.notEqual(page.view,view);
      view=page.view;
      if(measure) samples[mode].push(performance.now()-start);
    }
  }
  assert.equal(traffic.readback.calls,2*rounds);
  assert.equal(traffic.plan.calls,rounds);
  verify(await inspect(),'测'+String(n).padStart(2,'0'),n);
  console.log(JSON.stringify({unit:'ms',warmups,rounds,resultsOnly,readback:stats(samples.readback),plan:stats(samples.plan),traffic}));
}

// Exercise a long chain of targeted results without interleaved full scans.
async function soak({window,call,inspect,initial,type,click,service,fixture}) {
  assert(Number.isSafeInteger(service) && Number.isSafeInteger(fixture));
  function sample() {
    const ps=`$ErrorActionPreference='Stop'
      $res=@{}
      foreach ($entry in @{service=${service};fixture=${fixture}}.GetEnumerator()) {
        $p=Get-Process -Id $entry.Value
        $res[$entry.Key]=@($p.TotalProcessorTime.TotalMilliseconds, $p.WorkingSet64, $p.HandleCount)
      }
      ConvertTo-Json -InputObject $res -Compress`;
    return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],
      {windowsHide:true,encoding:'utf8',timeout:8000}));
  }
  const times=[],warmups=10,rounds=200;
  let view=initial.view,before;
  for(let i=1;i<=warmups+rounds;i++) {
    if(i===warmups+1) before=sample();
    const start=performance.now();
    const plan=await call('desktop_plan',{window,view,steps:[type('测'+i),click(i)],readback:true,resultsOnly:true});
    outcome(plan,true,2,2);
    const page=unpack(plan);
    verify(page,'测'+i,i);
    assert.notEqual(page.view,view);
    view=page.view;
    if(i>warmups) times.push(performance.now()-start);
  }
  const after=sample();
  verify(await inspect(),'测'+(warmups+rounds),warmups+rounds);
  const usage=Object.fromEntries(['service','fixture'].map(k=>[k,{
    cpuMsPerRound:(after[k][0]-before[k][0])/rounds,
    workingMiB:[before[k][1]/1048576,after[k][1]/1048576],
    handles:[before[k][2],after[k][2]]
  }]));
  console.log(JSON.stringify({unit:'ms',warmups,task:stats(times),usage}));
}

await run(acceptance);
if(process.argv.includes('--bench')) await run(benchmark);
if(process.argv.includes('--soak')) await run(soak);
