// No station argument means protocol checks only. Never request UAC here.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {mkdirSync,realpathSync,readdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {observe} from '../../tests/observe.mjs';
import {pixels} from './png-row.mjs';

const [folder,id]=process.argv.slice(2);
if(id!==undefined)assert.match(id,/^[0-9a-f]{32}$/);
const root=realpathSync(folder);
const cwd=mkdtempSync(join(root,'临时账户-'));
const env={};
for(const k of ['SystemRoot','SystemDrive','WINDIR','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','OS','COMSPEC','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'])if(process.env[k])env[k]=process.env[k];
env.PATH=join(env.SystemRoot,'System32');
env.USERPROFILE=cwd;
env.LOCALAPPDATA=join(cwd,'AppData','Local');
env.APPDATA=join(cwd,'AppData','Roaming');
env.TMP=env.TEMP=join(cwd,'TEMP');
for(const k of ['LOCALAPPDATA','APPDATA','TEMP'])mkdirSync(env[k],{recursive:true});

function frame(png){
  const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
  assert(w>=320&&h>=200&&w*h<16777216);
  const pixel=pixels(png,w,h);
  const colors=new Set();
  for(let x=0;x<w;x+=6)for(let y=0;y<h;y+=6)colors.add(pixel(x,y).join());
  assert(colors.size>12,'blank screenshot');
  return [w,h,colors.size];
}

async function run(verify){
  const p=spawn(join(root,'quiet-web.exe'),['--mcp-editor',...(id?[id]:[])],{cwd,env,windowsHide:true});
  const done=once(p,'close');
  verify([p.pid],{distinctStarts:true});
  p.stderr.pipe(process.stderr);
  p.stdin.on('error',()=>{});
  const stream=createInterface({input:p.stdout})[Symbol.asyncIterator]();
  let seq=0;
  async function rpc(method,params){
    p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');
    const item=await stream.next();
    assert(!item.done,'early disconnect '+method);
    const msg=JSON.parse(item.value);
    assert.equal(msg.id,seq);
    assert(!msg.error);
    return msg.result;
  }
  async function call(name,args={},deny=false){
    const res=await rpc('tools/call',{name,arguments:args});
    const part=res.content[0];
    assert.equal(!!res.isError,deny,name+' '+(part.text||'').slice(0,270));
    if(!deny)return part.type==='image'?Buffer.from(part.data,'base64'):JSON.parse(part.text);
  }
  const watchdog=setTimeout(()=>p.kill(),90000);
  try{
    assert.equal((await rpc('initialize',{})).serverInfo.name,'quiet-editor');
    const list=(await rpc('tools/list',{})).tools;
    assert(list.length===8&&list.every(t=>t.name.startsWith('editor_')));
    await call('web_start',{url:'demo'},true);
    await call('editor_start',{path:'forbidden.txt'},true);
    const s=await call('editor_status');
    assert(s.copyPresent&&!s.active&&!s.privateStation);
    if(!id){console.log('protocol OK, no application started');return;}
    const first=await call('editor_start');
    verify([first.pid],{distinctStarts:true});
    assert.match(first.file,/^QC-[a-f0-9]{32}\.txt$/);
    const file=join(env.TEMP,first.file);
    const active=await call('editor_status');
    assert(active.active&&active.privateStation&&!active.paused&&active.pid===first.pid);
    const blank=await call('editor_inspect');
    assert(blank.file===first.file&&blank.text===''&&readFileSync(file).length===0);
    console.log('blank',first.pid,frame(await call('editor_screenshot')));
    const text='QuietControl-中文-'+first.file.slice(3,9);
    await call('editor_type',{view:blank.view,text:'bad\nline'},true);
    assert((await call('editor_type',{view:blank.view,text})).verified);
    await call('editor_save',{view:blank.view},true);
    const edited=await call('editor_inspect');
    assert(edited.text===text&&edited.focused&&!edited.diskMatches&&readFileSync(file).length===0);
    console.log('typed',frame(await call('editor_screenshot')));
    const saved=await call('editor_save',{view:edited.view});
    assert(saved.saved&&saved.bytes===Buffer.byteLength(text));
    assert.equal(readFileSync(file,'utf8'),text);
    console.log('disk',saved.bytes);
    const before=await call('editor_inspect');
    assert(before.saved&&before.diskMatches);
    const next=await call('editor_reopen',{view:before.view});
    verify([next.pid],{distinctStarts:true});
    assert(next.file===first.file&&next.pid!==first.pid);
    assert.throws(()=>process.kill(first.pid,0),{code:'ESRCH'});
    const after=await call('editor_inspect');
    assert(after.file===first.file&&after.saved&&after.diskMatches&&after.text===text);
    console.log('reopened',next.pid,frame(await call('editor_screenshot')));
    assert((await call('editor_stop')).stopped);
    assert(!(await call('editor_status')).active);
    assert.throws(()=>process.kill(next.pid,0),{code:'ESRCH'});
  }finally{
    p.stdin.end();
    const [rc]=await done;
    clearTimeout(watchdog);
    assert.equal(rc,0);
    assert.deepEqual(readdirSync(env.TEMP).filter(n=>/^QuietWeb-|^QC-/.test(n)),[]);
  }
}
if(id)await observe(join(root,'FocusProbe.exe'),(_,verify)=>run(verify));
else await run(()=>{});
