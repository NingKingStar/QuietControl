import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const exe = fileURLToPath(new URL('./QuietControl.exe',import.meta.url));
const fixture=spawn(exe,['--fixture'],{windowsHide:true});
const server=spawn(exe,['--mcp','--app','QuietControl'],{windowsHide:true});
server.stderr.pipe(process.stderr);
const lines=createInterface({input:server.stdout})[Symbol.asyncIterator]();
const timeout=setTimeout(()=>{fixture.kill(); server.kill(); throw Error('timeout')},20000);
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
  assert.deepEqual((await rpc('tools/list')).tools.map(t=>t.name),['list_windows','inspect_window','act']);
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
    assert(result.dispatched && !result.foregroundChanged);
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
  assert(updated.dispatched && !updated.foregroundChanged);
  const rows=decode(updated.page);
  assert.equal(rows.find(i=>i.action==='写入').state,write.text);
  assert(!JSON.stringify(rows).includes('PrivateInput'));
  await call('act',write,true);
  const click=rows.find(i=>i.name==='计数加一' && i.action==='点击');
  const clicked=await call('act',{action:click.action,token:click.token,readback:true});
  const snapshot=decode(clicked.page);
  assert(snapshot.some(i=>i.name==='已点击 2 次'));
  assert.equal(clicked.page.nextOffset,null);
  assert.deepEqual(withoutTokens(snapshot),withoutTokens(await inspect()));
  await call('act',{token:snapshot.find(i=>i.action==='切换').token,action:'切换'},true);
  console.log('PASS readback: full state, fresh tokens, validation');
  await call('list_windows');
  await call('inspect_window',{window:target.window},true);
  console.log('PASS MCP stdio, stale tokens and window refresh');
} finally {
  clearTimeout(timeout);
  server.stdin.end();
  fixture.kill();
  server.kill();
}
