// This test never opens the app picker. --charmap uses only the Windows
// Character Map's text field. Verify that Select is rejected.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
const exe=fileURLToPath(new URL('./QuietDesktop.exe',import.meta.url));
const child=spawn(exe,['--mcp-desktop','--interactive'],{windowsHide:true});
const done=once(child,'exit');
const watch=setTimeout(()=>{child.kill();throw Error('interactive timeout');},30000);
child.stderr.pipe(process.stderr);
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
let id=0;
async function rpc(method,params={}) {
  child.stdin.write(JSON.stringify({id:++id,jsonrpc:'2.0',method,params})+'\n');
  const response=JSON.parse((await lines.next()).value);
  assert.equal(response.id,id);
  assert(!response.error);
  return response.result;
}
async function call(name,args={},error=false) {
  const r=await rpc('tools/call',{name,arguments:args});
  assert.equal(r.isError,error,r.content[0].text);
  if(!error) return JSON.parse(r.content[0].text);
}
async function start(mode) {
  const s=await call('desktop_start',{mode});
  assert(s.ready && s.isolated && s.pid>0,s.status);
  assert.equal(s.mode,mode);
  for(let i=0;i<50;i++) {
    await delay(100);
    const found=(await call('list_windows')).find(w=>w.pid===s.pid && w.enabled);
    if(found) return found;
  }
  throw Error('No test window');
}
// On a missing or stopped instance every desktop input and screenshot must
// fail without starting a replacement instance or producing a desktop image.
async function checkIdle(window) {
  const pt={window,x:10,y:10};
  assert.deepEqual(await call('list_windows'),[]);
  const attempts={
    inspect_window:{window},desktop_screenshot:{window},
    desktop_click:pt,desktop_drag:{...pt,endX:25,endY:25},
    desktop_type:{...pt,text:'unused'},desktop_plan:{window,view:'expired',steps:[{action:'click',x:10,y:10,expectName:'unused'}]}
  };
  for(const [name,args] of Object.entries(attempts)) {
    const r=await rpc('tools/call',{name,arguments:args});
    assert.equal(r.isError,true,name);
    assert.equal(r.content.length,1);
    assert.equal(r.content[0].type,'text');
    assert.match(r.content[0].text,/desktop_start/);
  }
  const state=await call('desktop_status');
  assert.equal(state.mode,'idle');
  assert(!state.ready && !state.isolated && state.pid===0);
}
async function checkGone(pid) {
  for(let i=0;i<25;i++) {
    try { process.kill(pid,0); } catch(e) {if(e.code==='ESRCH') return; throw e;}
    await delay(50);
  }
  throw Error('temporary app remained after stop');
}
function at(items,id) {
  const row=items.find(r=>r.id===id);
  assert(row?.xy,'missing coordinates for '+id);
  return {x:row.xy[0],y:row.xy[1]};
}
function unpack(result) {
  const {columns,rows}=result.page;
  return rows.map(row=>Object.fromEntries(columns.map((key,i)=>[key,row[i]])));
}
try {
  const info=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'interactive-test',version:'1'}});
  assert.equal(info.serverInfo.name,'quiet-desktop');
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  const tools=(await rpc('tools/list')).tools;
  assert.equal(tools.length,10);
  assert.equal((await call('desktop_status')).pid,0);
  await checkIdle('no-instance');
  await call('desktop_start',{mode:'demo',path:'forbidden.exe'},true);
  await call('desktop_start',{mode:'unsupported'},true);
  const demo=await start('demo');
  const w=demo.window;
  await call('desktop_start',{mode:'demo'},true);
  const {items,view}=await call('inspect_window',{window:w});
  const plan=await call('desktop_plan',{window:w,view,steps:[
    {action:'type',...at(items,'input'),text:'QuietControl 42'},
    {action:'click',...at(items,'counter'),expectName:'已点击 1 次'},
    {action:'drag',x:120,y:285,endX:475,endY:285,expectName:'PASS'}
  ],readback:true,resultsOnly:true});
  assert(plan.ok && plan.completed===3 && plan.attempted===3 && plan.page.partial,JSON.stringify(plan));
  const pass=unpack(plan);
  assert(pass.some(row=>row.name==='PASS'));
  assert(pass.some(row=>row.name==='已点击 1 次'));
  assert(pass.some(row=>row.state==='QuietControl 42'));
  await call('desktop_stop');
  await checkGone(demo.pid);
  assert.equal((await call('desktop_status')).ready,false);
  await checkIdle(w);
  console.log('PASS no screenshot or input without an active isolated instance');
  console.log('PASS idle, isolation, interactive drag and stop');
  const live=process.argv.includes('--charmap');
  const next=await start(live?'charmap':'demo');
  await call('inspect_window',{window:w},true);
  const window=next.window;
  if(live) {
    // A newly visible Character Map can still be creating its controls.
    await delay(120);
    const {items,view}=await call('inspect_window',{window});
    const edit=at(items,'104'), select=at(items,'103');
    const value=rows=>rows.find(r=>r.id==='104').state.replace(/\r$/,'');
    assert.equal(value(items),'');
    await call('desktop_plan',{window,view,steps:[
      {action:'type',...edit,text:'should not be written'},
      {action:'click',...select,expectName:'no action'}
    ]},true);
    await call('desktop_click',{window,...select,readback:true},true);
    await call('desktop_type',{window,...edit,text:'line 1\nline 2'},true);
    await call('desktop_type',{window,...edit,text:'x'.repeat(2049)},true);
    const checked=await call('inspect_window',{window});
    assert.equal(value(checked.items),'');
    const typed=unpack(await call('desktop_plan',{window,view:checked.view,steps:[
      {action:'type',...edit,text:'QuietControl 42'}],readback:true,resultsOnly:true}));
    assert.equal(value(typed),'QuietControl 42');
    assert.equal(value((await call('inspect_window',{window})).items),'QuietControl 42');
    console.log('PASS Character Map: replace and read text, Select/multiline/oversized input blocked, zero screenshots');
  }
  child.stdin.end();
  assert.equal((await done)[0],0);
  await checkGone(next.pid);
  console.log('PASS stale session rejected, EOF released the second process');
} finally {
  clearTimeout(watch);
  if(child.exitCode===null && !child.killed) child.kill();
}
