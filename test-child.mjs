// Offline rejection path. Never press Connect or establish a new session here.
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const exe=fileURLToPath(new URL('./QuietControl.exe',import.meta.url));
function run(args) {
  const r=spawnSync(exe,args,{encoding:'utf8',windowsHide:true,timeout:15000});
  if(r.error) throw r.error;
  return r;
}
const probe=run(['--child-probe']);
assert.equal(probe.status,0,probe.stderr);
assert.match(probe.stdout,/Connected=0/);
assert.equal(run(['--mcp-child']).status,2);
assert.equal(run(['--mcp-child','--app','*']).status,2);
assert.equal(run(['--child-worker','0']).status,3);
console.log('PASS local-only RDP settings probe, no connection and no wildcard');
const host=spawn(exe,['--mcp-child','--app','QuietControl'],{windowsHide:true});
const done=once(host,'exit');
host.stderr.pipe(process.stderr);
const lines=createInterface({input:host.stdout})[Symbol.asyncIterator]();
const watchdog=setTimeout(()=>{host.kill();throw Error('child server timeout');},15000);
let seq=0;
async function rpc(method,params={}) {
  host.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');
  const line=await lines.next();
  assert(!line.done,'server closed');
  const reply=JSON.parse(line.value);
  assert.equal(reply.id,seq);
  assert(!reply.error);
  return reply.result;
}
try {
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'offline',version:'1'}});
  assert.equal(init.serverInfo.name,'quiet-child');
  host.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  const names=(await rpc('tools/list')).tools.map(t=>t.name).sort();
  assert.deepEqual(names,['child_click','child_drag','child_screenshot','child_status','child_type','inspect_window','list_windows']);
  const call=name=>rpc('tools/call',{name,arguments:name==='child_status'?{}:{window:'invalid'}});
  const status=JSON.parse((await call('child_status')).content[0].text);
  assert.equal(status.ready,false);
  assert.equal(status.app,'QuietControl');
  for(const name of [...names,'act','execute_plan']) {
    if(name==='child_status') continue;
    const result=await call(name);
    assert.equal(result.isError,true,name);
    assert.equal(result.content[0].type,'text');
    assert.match(result.content[0].text,/尚未就绪/);
  }
  console.log('PASS separate tool list and disconnected gate; no parent fallback');
  host.stdin.end();
  const [code]=await done;
  assert.equal(code,0);
} finally {
  clearTimeout(watchdog);
  if(host.exitCode===null) host.kill();
}
