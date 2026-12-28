// Exercise an extracted package using blank profiles and system-only PATH.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {join,dirname} from 'node:path';
import {mkdirSync,realpathSync,existsSync,readdirSync,mkdtempSync} from 'node:fs';
import {observe} from '../../tests/observe.mjs';
import {pngRow} from './png-row.mjs';
const [folder,probe,id]=process.argv.slice(2);
const root=realpathSync(folder);
const production=id==='--production-approval';
if(id!==undefined&&!production)assert.match(id,/^[0-9a-f]{32}$/);
const dir=mkdtempSync(join(dirname(probe),'新用户 空目录-'));
const env={};
for(const k of ['SystemRoot','SystemDrive','WINDIR','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','OS','COMSPEC','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'])if(process.env[k])env[k]=process.env[k];
env.PATH=join(env.SystemRoot,'System32');
env.USERPROFILE=dir;
for(const k of ['LOCALAPPDATA','APPDATA','TEMP'])mkdirSync(env[k]=join(dir,k));
env.TMP=env.TEMP;
const run=async(verify,web)=>{
 const exe=join(root,web?'quiet-web.exe':'quiet-rust.exe');
 const p=spawn(exe,web?['--mcp-web',...(id&&!production?[id]:[])]:['--mcp-desktop','--interactive','--project'],{env,cwd:dir,windowsHide:true});
 const done=once(p,'close');
 verify([p.pid],{distinctStarts:true});
 p.stderr.pipe(process.stderr);
 p.stdin.on('error',()=>{});
 const stream=createInterface({input:p.stdout})[Symbol.asyncIterator]();
 let seq=0;
 async function rpc(method,params){
   const req={jsonrpc:'2.0',id:++seq,method,params};
   p.stdin.write(JSON.stringify(req)+'\n');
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
   assert.equal(!!res.isError,deny,name+' '+(part.text||'').slice(0,220));
   if(deny)return;
   return part.type==='image'?Buffer.from(part.data,'base64'):JSON.parse(part.text);
 }
 const watchdog=setTimeout(()=>p.kill(),production?160000:85000);
 try{
   await new Promise(resolve=>setTimeout(resolve,500));
   const init=await rpc('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'clean-test',version:'1'},capabilities:{}});
   assert.equal(init.serverInfo.name,web?'quiet-web':'quiet-desktop');
   p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
   const tools=(await rpc('tools/list',{})).tools;
   assert.equal(tools.length,web?7:10);
   if(!web){
     const s=await call('desktop_status');
     assert.equal(s.mode,'idle');assert.equal(s.autoLaunch.enabled,false);
     assert.deepEqual(s.existingProjects,[]);
     assert.deepEqual(await call('list_windows'),[]);
     await call('desktop_start',{mode:'app',path:'bad.exe'},true);
     assert(!existsSync(join(env.LOCALAPPDATA,'QuietControl')));
     console.log('PASS desktop: blank profile, no grants and no inherited windows');
     return;
   }
   const status=await call('web_status');
   assert(!status.active&&!status.privateStation);
   await call('web_start',{url:'file:///C:/private'},true);
   await call('web_start',{url:'https://host@elsewhere'},true);
   await call('web_start',{url:'demo',args:['test']},true);
   await call('web_type',{text:'hello',index:0,view:'old'},true);
   console.log('PASS browser: idle, invalid inputs rejected, detected',status.engine);
   if(!id)return;
   for(let n=1;n<=2;n++){
     const s=await call('web_start',{url:'demo'});
     assert(s.ready&&s.isolated&&!s.paused&&s.pid>0);
     verify([s.pid],{distinctStarts:true});
     assert.equal((await call('web_status')).pid,s.pid);
     const page=await call('web_inspect');
     assert.equal(page.title,'QuietControl');
     assert.equal(page.items.length,2);
     const input=page.items.find(i=>i.name==='备注');
     assert(input);
     const text='中文交互 '+n;
     const a={view:page.view,index:input.index,text};
     assert((await call('web_type',a)).valueVerified);
     await call('web_type',a,true);
     const next=await call('web_inspect');
     const btn=next.items.find(i=>i.name==='确认');
     const click={view:next.view,index:btn.index};
     assert((await call('web_click',click)).dispatched);
     await call('web_click',click,true);
     const read=await call('web_inspect');
     assert(read.text.includes('已确认 1 次 '+text),read.text);
     const png=await call('web_screenshot');
     const near=pngRow(png,1024,768,165);
     assert(near(20,[237,243,250])&&near(100,[255,255,255]));
     if(n===1)assert((await call('web_stop')).stopped);
     console.log('PASS isolated browser task',n,'DOM, stale view, PNG',png.length);
   }
 }catch(error){console.error(error);throw error;}finally{
   p.stdin.end();
   const [rc]=await done;
   clearTimeout(watchdog);
   assert.equal(rc,0);
   assert(!readdirSync(env.TEMP).some(n=>n.startsWith('QuietWeb-')),'browser profile left behind');
 }
};
await observe(probe,async(_,verify)=>{await run(verify,false);await run(verify,true);});
