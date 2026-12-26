import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const exe = fileURLToPath(new URL('./QuietControl.exe',import.meta.url));
const fixture=spawn(exe,['--fixture'],{windowsHide:true});
let planFixture;
const server=spawn(exe,['--mcp','--app','QuietControl'],{windowsHide:true});
server.stderr.pipe(process.stderr);
const lines=createInterface({input:server.stdout})[Symbol.asyncIterator]();
const timeout=setTimeout(()=>{fixture.kill(); planFixture?.kill(); server.kill(); throw Error('timeout')},30000);
let seq=0;
function send(data) {server.stdin.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n')}
async function rpc(method,params={}) {
  send({id:++seq,method,params});
  const line=await lines.next();
  assert(!line.done,'server exited');
  const response=JSON.parse(line.value);
  assert.equal(response.id,seq);
  assert(!response.error,JSON.stringify(response.error));
  return response.result;
}
async function call(name,args={},error=false) {
  const r=await rpc('tools/call',{name,arguments:args});
  assert.equal(r.isError,error,r.content[0].text);
  if(!error) return JSON.parse(r.content[0].text);
}
try {
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'tester',version:'1'}});
  assert.equal(init.protocolVersion,'2025-06-18');
  send({method:'notifications/initialized'});
  await rpc('ping');
  assert.deepEqual((await rpc('tools/list')).tools.map(t=>t.name).sort(),['act','execute_plan','inspect_window','list_windows']);
  for(const name of ['child_click','child_type','child_drag','child_screenshot']) {
    await call(name,{window:'invalid'},true);
  }
  console.log('PASS main server rejects child-only commands');
  let target;
  for(let i=0;i<30 && !target;i++) {
    await delay(100);
    target=(await call('list_windows')).find(w=>w.pid===fixture.pid);
  }
  assert(target);
  const inspect=async()=> (await call('inspect_window',{window:target.window})).items;
  let items=await inspect();
  assert(!JSON.stringify(items).includes('PrivateInput'));
  assert.equal(items.filter(i=>i.action==='写入').length,1);
  for(const [name,action,state] of [['计数加一','点击'],['练习文本','写入','后台中文 🐾'],['启用练习选项','切换','ToggleState_On'],['练习列表项','选中','selected']]) {
    const find=i=>i.name===name && i.action===action;
    const {token}=items.find(find);
    const args={token,action};
    if(action==='写入') args.text=state;
    await call('act',{token,action:'无效'},true);
    const result=await call('act',args);
    assert(result.dispatched && !result.conflict);
    await call('act',args,true);
    items=await inspect();
    if(state) assert.equal(items.find(find).state,state);
    else assert(items.some(i=>i.name==='已点击 1 次'));
    console.log('PASS',action);
  }
  // Every view must expose the same state. Tokens are single-use in both modes.
  const decode=page=>page.rows.map(row=>Object.fromEntries(page.columns.map((k,i)=>[k,row[i]])));
  const withoutTokens=page=>page.map(({token,...item})=>({...item,actionable:!!token}));
  const first=items.find(i=>i.action==='写入');
  const write={action:first.action,token:first.token,text:'第二次写入 🐾'};
  await call('act',{...write,readback:'true'},true);
  const updated=await call('act',{...write,readback:true});
  assert(updated.dispatched && !updated.conflict);
  const rows=decode(updated.page);
  assert.equal(rows.find(i=>i.action==='写入').state,write.text);
  assert(!JSON.stringify(rows).includes('PrivateInput'));
  await call('act',write,true);
  const click=rows.find(i=>i.name==='计数加一' && i.action==='点击');
  const clicked=await call('act',{action:click.action,token:click.token,readback:true});
  assert(clicked.dispatched && !clicked.conflict);
  const snapshot=decode(clicked.page);
  assert(snapshot.some(i=>i.name==='已点击 2 次'));
  assert.equal(clicked.page.nextOffset,null);
  assert.deepEqual(withoutTokens(snapshot),withoutTokens(await inspect()));
  await call('act',{token:snapshot.find(i=>i.action==='切换').token,action:'切换'},true);
  console.log('PASS readback: full state, fresh tokens, validation');
  await call('list_windows');
  await call('inspect_window',{window:target.window},true);
  console.log('PASS MCP stdio, stale tokens and window refresh');

  // Two identical windows, both owned by this test. An identifier alone must
  // never allow a control from one window to be used against the other.
  planFixture=spawn(exe,['--fixture'],{windowsHide:true});
  let windows, planTarget;
  for(let i=0;i<30 && !planTarget;i++) {
    await delay(100);
    windows=await call('list_windows');
    planTarget=windows.find(w=>w.pid===planFixture.pid);
  }
  assert(planTarget);
  const other=windows.find(w=>w.pid===fixture.pid);
  assert(other);
  const window=planTarget.window;
  const view=async()=> (await call('inspect_window',{window})).items;
  const plan=(steps,error=false)=>call('execute_plan',{window,steps},error);
  const step=(page,action,fields={})=>{
    const control=page.find(i=>i.action===action && (action!=='点击' || i.name==='计数加一'));
    assert(control?.token,action);
    return {token:control.token,action,...fields};
  };
  const edit=page=>step(page,'写入',{text:'批量验收 🐾'});
  const increment=(page,n)=>step(page,'点击',{expectName:'已点击 '+n+' 次'});
  const pristine=await view();
  assert(pristine.some(i=>i.name==='已点击 0 次'));
  await call('execute_plan',{window:other.window,steps:[edit(pristine)]},true);
  assert.deepEqual(withoutTokens(await view()),withoutTokens(pristine));
  const otherPage=(await call('inspect_window',{window:other.window})).items;
  assert.equal(otherPage.find(i=>i.action==='写入').state,write.text);
  await view();
  await plan([],true);
  await view();
  await plan('invalid',true);
  for(const invalid of [
    page=>[edit(page),step(page,'点击')],                 // missing postcondition
    page=>[edit(page),step(page,'写入',{text:42})],       // wrong field type
    page=>[edit(page),increment(pristine,1)],            // stale second token
    page=>[edit(page),{...step(page,'选中'),action:'写入',text:'wrong action'}],
    page=>Array.from({length:17},()=>edit(page))
  ]) {
    await plan(invalid(await view()),true);
    assert.deepEqual(withoutTokens(await view()),withoutTokens(pristine));
  }
  console.log('PASS plan: window binding, schema, preflight, 16-step limit');

  const page=await view();
  const steps=[edit(page),step(page,'切换',{expectState:'ToggleState_On'}),step(page,'选中'),
    increment(page,1),increment(page,2)];
  const success=await plan(steps);
  assert.equal(success.ok,true,JSON.stringify(success));
  assert.equal(success.completed,5);
  assert.equal(success.steps.length,5);
  await plan([steps[0]],true);
  const after=await view();
  assert.equal(after.find(i=>i.action==='写入').state,steps[0].text);
  assert.equal(after.find(i=>i.action==='切换').state,'ToggleState_On');
  assert.equal(after.find(i=>i.action==='选中').state,'selected');
  assert(after.some(i=>i.name==='已点击 2 次'));
  console.log('PASS plan: five verified steps, repeated click token, single-use page');

  const unchanged=await plan([edit(after),step(after,'切换',{expectState:'ToggleState_On'}),step(after,'选中')]);
  assert(unchanged.ok && unchanged.completed===3 && unchanged.attempted===0);
  assert(unchanged.steps.every(s=>s.verified && s.skipped));
  const same=await view();
  assert.deepEqual(withoutTokens(same),withoutTokens(after));
  console.log('PASS plan: already satisfied states are not dispatched');

  // An existing label cannot prove that a new click succeeded.
  const preexisting=await plan([increment(same,2)]);
  assert(!preexisting.ok && preexisting.attempted===0 && preexisting.reason==='expectation_already_present');
  const beforeFailure=await view();
  assert.deepEqual(withoutTokens(beforeFailure),withoutTokens(after));
  const off=step(beforeFailure,'切换',{expectState:'ToggleState_Off'});
  const skipped=step(beforeFailure,'写入',{text:'不应执行'});
  const failure=await plan([off,increment(beforeFailure,99),skipped]);
  assert.equal(failure.ok,false);
  assert.equal(failure.completed,1);
  await call('act',skipped,true);
  const final=await view();
  assert.equal(final.find(i=>i.action==='切换').state,'ToggleState_Off');
  assert.equal(final.find(i=>i.action==='写入').state,steps[0].text);
  assert(final.some(i=>i.name==='已点击 3 次'));
  console.log('PASS plan: reject stale evidence, stop on mismatch, no retry or continuation');

  // The fixture opens a real, non-activating, owned window on the first click.
  // The second click must never be dispatched, even though the counter updated.
  planFixture.kill();
  planFixture=spawn(exe,['--fixture-popup'],{windowsHide:true});
  let popup;
  for(let i=0;i<30 && !popup;i++) {
    await delay(100);
    popup=(await call('list_windows')).find(w=>w.pid===planFixture.pid && w.title==='QuietControl · 练习窗口');
  }
  assert(popup);
  const popupView=async()=> (await call('inspect_window',{window:popup.window})).items;
  const old=await popupView();
  const paused=await call('execute_plan',{window:popup.window,steps:[increment(old,1),increment(old,2)]});
  assert(!paused.ok && paused.conflict && paused.reason==='popup', JSON.stringify(paused));
  assert.equal(paused.attempted,1);
  const once=await popupView();
  assert(once.some(i=>i.name==='已点击 1 次'));
  const blocked=await call('act',step(once,'点击'));
  assert(blocked.conflict && !blocked.dispatched && blocked.reason==='popup');
  assert((await popupView()).some(i=>i.name==='已点击 1 次'));
  console.log('PASS conflict: unexpected popup stops plan and blocks act');
} finally {
  clearTimeout(timeout);
  server.stdin.end();
  fixture.kill();
  planFixture?.kill();
  server.kill();
}
