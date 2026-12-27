// Simulate an MCP host that previously cached a smaller tools/list. No GUI
// or test desktop is created. Check both discovery orders over actual stdio.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

// A package check launches only the known binary/arguments and never follows
// an arbitrary program, directory or environment from a manifest.
const dir=process.argv[2]?resolve(process.argv[2]):fileURLToPath(new URL('.',import.meta.url));
const exe=join(dir,'QuietDesktop.exe');
const args=['--mcp-desktop','--interactive'];
let version;
if(process.argv[2]){
  const read=file=>readFileSync(join(dir,file),'utf8');
  const manifest=JSON.parse(read('plugin.json'));
  const config=JSON.parse(read('mcp.json'));
  assert.equal(manifest.name,'quiet-control');
  assert.match(manifest.version,/^\d+\.\d+\.\d+-preview$/);
  version=manifest.version;
  assert.equal(config.$schema,manifest.$schema.replace('plugin.schema','mcp.schema'));
  assert.deepEqual(config.mcpServers,{'quiet-desktop':{type:'stdio',command:'./QuietDesktop.exe',args}});
  const skill=read('skills/quiet-desktop/SKILL.md');
  assert.match(skill,/^---\r?\nname: quiet-desktop\r?\ndescription: .*Windows.*\r?\n---/);
  assert(!/allowed-tools:|permissionMode:|hooks:/.test(skill));
  for(const name of ['desktop_status','desktop_start','inspect_window','desktop_screenshot','desktop_stop'])
    assert(skill.includes(name),'missing skill guidance for '+name);
}

async function verify(lazy,launch=args) {
  const child=spawn(exe,launch,{windowsHide:true});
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
    assert.deepEqual(r.tools.map(t=>t.name).sort(),['desktop_click','desktop_drag','desktop_plan',
      'desktop_screenshot','desktop_start','desktop_status','desktop_stop','desktop_type','inspect_window','list_windows']);
    // Some clients select a tool using only its description.
    const entry=r.tools.find(t=>t.name==='desktop_status');
    assert.match(entry.description,/Windows.*截图.*后台/);
    assert.match(entry.description,/授权/);
    assert.deepEqual(entry.inputSchema.properties,{});
    const start=r.tools.find(t=>t.name==='desktop_start');
    assert(start.inputSchema.properties.mode.enum.includes('app'));
    assert(start.inputSchema.properties.mode.enum.includes('existing'));
    assert.equal(start.inputSchema.properties.pid.type,'integer');
    const step=r.tools.find(t=>t.name==='desktop_plan').inputSchema.properties.steps.items;
    assert.equal(step.properties.token.type,'string');
    for(const action of ['click','drag','type','点击','选中','切换','写入']) assert(step.properties.action.enum.includes(action));
    assert.equal(start.inputSchema.properties.path.type,'string');
    assert.deepEqual(start.inputSchema.required,['mode']);
  }
  async function status() {
    const r=await request('tools/call',{name:'desktop_status',arguments:{}});
    assert.equal(r.isError,false);
    const s=JSON.parse(r.content[0].text);
    assert.deepEqual([s.mode,s.pid,s.ready,s.isolated,s.paused],['idle',0,false,false,false]);
    assert(['none','folder','local'].includes(s.autoLaunch.scope));
    assert.equal(s.autoLaunch.enabled,s.autoLaunch.scope!=='none');
    assert(Array.isArray(s.existingProjects));
    assert.equal(s.consent,s.autoLaunch.enabled?'granted':'chat');
  }
  try {
    const init=await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'discovery-test',version:'1'}});
    assert.equal(init.capabilities.tools.listChanged,true);
    assert.equal(init.serverInfo.name,'quiet-desktop');
    if(version) assert.equal(init.serverInfo.version,version);
    assert.equal(typeof init.instructions,'string');
    for(const name of ['quiet-desktop','desktop_status','desktop_screenshot','desktop_stop','pick'])
      assert(init.instructions.includes(name),'missing desktop guidance for '+name);
    assert.match(init.instructions,/不自动改用主桌面/);
    assert.match(init.instructions,/纯代码任务无需调用/);
    assert.match(init.instructions,/用户亲自选择授权/);
    assert.match(init.instructions,/autoLaunch.*mode=app/);
    assert.match(init.instructions,/指定已有窗口.*existingProjects/);
    assert.match(init.instructions,/consent=form.*chat/);
    assert.match(init.instructions,/同意才.*--allow-project.*projectConsent/);
    assert(Buffer.byteLength(init.instructions)<=1024,'keep startup instructions small');
    send({method:'notifications/initialized'});
    if(!lazy) await discover();
    if(lazy==='windows') {
      // Simulate a client that has only list_windows from an older manifest.
      const reply=await request('tools/call',{name:'list_windows',arguments:{}});
      assert.equal(reply.isError,false);
      assert.deepEqual(JSON.parse(reply.content[0].text),[]);
    } else await status();
    if(lazy) assert.deepEqual(await receive(),{jsonrpc:'2.0',method:'notifications/tools/list_changed'});
    await status();
    await discover();
    await status();
    await request('ping');
    child.stdin.end();
    const [code]=await done;
    assert.equal(code,0);
    assert((await stream.next()).done);
    console.log('PASS',!launch.length?'no arguments, interactive server stays idle':
      lazy==='windows'?'idle list_windows restores cached discovery without desktop_status':
      lazy?'single refresh notification after a cached startup':'normal discovery without extra notifications');
    return init.serverInfo.version;
  } finally {
    clearTimeout(watchdog);
    if(child.exitCode===null) child.kill();
  }
}
const advertisedVersion=await verify(false);
await verify(true);
await verify('windows');
// Older binaries show the UIA demo on unknown commands. Do not probe those.
const [major,minor,patch]=advertisedVersion.split('-')[0].split('.').map(Number);
if (major>0 || (major===0 && (minor>6 || (minor===6 && patch>=4)))) await verify(false,[]);
