// Simulate an MCP host that previously cached a smaller tools/list. No GUI
// or test desktop is created. Check both discovery orders over actual stdio.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

async function verify(lazy) {
  const exe=fileURLToPath(new URL('./QuietDesktop.exe',import.meta.url));
  const child=spawn(exe,['--mcp-desktop','--interactive'],{windowsHide:true});
  const done=once(child,'exit');
  const watchdog=setTimeout(()=>child.kill(),12000);
  child.stderr.pipe(process.stderr);
  const stream=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=msg=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
  async function receive() {
    const line=await stream.next();
    assert(!line.done,'unexpected disconnect');
    return JSON.parse(line.value);
  }
  let n=0;
  async function request(method,params={}) {
    send({id:++n,method,params});
    const reply=await receive();
    assert.equal(reply.id,n,JSON.stringify(reply));
    assert(!reply.error);
    return reply.result;
  }
  async function discover() {
    const r=await request('tools/list');
    assert.equal(r.tools.length,10);
    assert(r.tools.some(t=>t.name==='desktop_plan'));
  }
  async function status() {
    const r=await request('tools/call',{name:'desktop_status',arguments:{}});
    assert.equal(JSON.parse(r.content[0].text).pid,0);
  }
  try {
    const init=await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'discovery-test',version:'1'}});
    assert.equal(init.capabilities.tools.listChanged,true);
    assert.equal(typeof init.instructions,'string');
    for(const name of ['quiet-desktop','desktop_status','desktop_screenshot','desktop_stop','pick'])
      assert(init.instructions.includes(name),'missing desktop guidance for '+name);
    assert.match(init.instructions,/不自动改用主桌面/);
    assert(Buffer.byteLength(init.instructions)<=1024,'keep startup instructions small');
    send({method:'notifications/initialized'});
    if(!lazy) await discover();
    await status();
    if(lazy) assert.deepEqual(await receive(),{jsonrpc:'2.0',method:'notifications/tools/list_changed'});
    await status();
    await discover();
    await status();
    await request('ping');
    child.stdin.end();
    const [code]=await done;
    assert.equal(code,0);
    assert((await stream.next()).done);
    console.log('PASS',lazy?'single refresh notification after a cached startup':'normal discovery without extra notifications');
  } finally {
    clearTimeout(watchdog);
    if(child.exitCode===null) child.kill();
  }
}
await verify(false);
await verify(true);
