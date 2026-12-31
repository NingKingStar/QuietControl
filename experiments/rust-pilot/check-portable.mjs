// Exercise an extracted package using blank profiles and system-only PATH.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {join,dirname} from 'node:path';
import {mkdirSync,realpathSync,existsSync,readdirSync,mkdtempSync} from 'node:fs';
import {observe} from '../../tests/observe.mjs';
import {demoFrame,verifyReceipt} from './web-frame.mjs';
const [folder,probe,id,count,selection]=process.argv.slice(2);
const engines=selection?.split(',');
if(engines)assert(count&&engines.length===Number(count)&&engines.every(e=>['webview2','edge','chrome'].includes(e)));
const runs=Number(count??2);
assert(Number.isInteger(runs)&&runs>=2&&runs<=20&&(!count||id));
const root=realpathSync(folder);
const denial=id==='--production-denial';
const production=id==='--production-approval'||denial;
assert(!denial||!count,'the manual denial check has only one request');
if(id!==undefined&&!production)assert.match(id,/^[0-9a-f]{32}$/);
const dir=mkdtempSync(join(dirname(probe),'新用户 空目录-'));
const env={};
for(const k of ['SystemRoot','SystemDrive','WINDIR','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','OS','COMSPEC','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'])if(process.env[k])env[k]=process.env[k];
env.PATH=join(env.SystemRoot,'System32');
env.USERPROFILE=dir;
// A blank Windows profile still needs its known folders. With literal
// USERPROFILE\LOCALAPPDATA, Chrome and Edge refused the private CDP pipe.
env.LOCALAPPDATA=join(dir,'AppData','Local');
env.APPDATA=join(dir,'AppData','Roaming');
env.TEMP=join(dir,'TEMP');
for(const k of ['LOCALAPPDATA','APPDATA','TEMP'])mkdirSync(env[k],{recursive:true});
env.TMP=env.TEMP;
const run=async(verify,web)=>{
 const exe=join(root,web?'quiet-web.exe':'quiet-rust.exe');
 const p=spawn(exe,web?['--mcp-web',...(id&&!production?[id]:[])]:['--mcp-desktop','--interactive','--project'],{env,cwd:dir,windowsHide:true});
 let lastBrowser;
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
 const watchdog=setTimeout(()=>p.kill(),(production?160000:85000)+5000*(runs-2));
 try{
   await new Promise(resolve=>setTimeout(resolve,500));
   const init=await rpc('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'clean-test',version:'1'},capabilities:{}});
   assert.equal(init.serverInfo.name,web?'quiet-web':'quiet-desktop');
   p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
   const tools=(await rpc('tools/list',{})).tools;
   assert.equal(tools.length,web?7:tools.some(t=>t.name==='desktop_scroll')?11:10);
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
   assert(!status.active&&!status.privateStation&&status.approvalFailed===false);
   if(engines){
     assert(engines.every(e=>status.availableEngines.includes(e)));
     assert.equal(status.activeEngine,null);
     await call('web_start',{url:'demo',engine:'existing'},true);
     await call('web_start',{url:'demo',engine:'chrome',profile:'user'},true);
     await call('web_start',{url:'demo',engine:null},true);
     assert.equal((await call('web_status')).approvalFailed,false);
   }
   await call('web_start',{url:'file:///C:/private'},true);
   await call('web_start',{url:'https://host@elsewhere'},true);
   await call('web_start',{url:'https://:1234'},true);
   await call('web_start',{url:'https://example.org:98765/'},true);
   await call('web_start',{url:'demo',args:['test']},true);
   await call('web_type',{text:'hello',index:0,view:'old'},true);
   console.log('PASS browser: idle, invalid inputs rejected, detected',status.engine);
   if(!id)return;
   if(denial){
     // Requires separate, explicit approval to display one prompt. Only the
     // operator may decline. No second start, even if the result is unexpected.
     await call('web_start',{url:'demo'},true);
     for(const phase of ['declined','stopped','settled']){
       if(phase==='stopped')assert((await call('web_stop')).stopped);
       if(phase==='settled')await new Promise(resolve=>setTimeout(resolve,1500));
       const after=await call('web_status');
       assert(after.approvalFailed===true&&!after.active&&!after.privateStation&&!after.paused&&after.pid===null);
       assert(!readdirSync(env.TEMP).some(k=>k.startsWith('QuietWeb-')));
     }
     console.log('PASS single manual refusal check, no active station or browser, failure retained after stop');
     return;
   }
   let previous;
   const seen=new Set();
   for(let n=1;n<=runs;n++){
     const engine=engines?.[n-1];
     console.log('Starting isolated task',n,engine??'webview2');
     const s=await call('web_start',{url:'demo',engine});
     assert(s.ready&&s.isolated&&!s.paused&&s.pid>0&&s.origin==='demo');
     lastBrowser=s.pid;
     verify([s.pid],{distinctStarts:true});
     const active=await call('web_status');
     assert.equal(active.pid,s.pid);
     if(engine){
       assert.equal(s.engine,engine);
       assert.equal(active.activeEngine,engine);
       assert(active.privateStation&&!active.paused);
       await call('web_start',{url:'demo',engine},true);
     }
     const blank=demoFrame(await call('web_screenshot'));
     const page=await call('web_inspect');
     assert.equal(page.title,'QuietControl');
     assert.equal(page.items.length,2);
     assert(page.origin==='demo'&&page.total===2&&!page.scanLimited&&!page.truncated);
     assert(page.offset===0&&page.nextOffset===null&&!page.framesPresent);
     assert(page.text.includes('尚未提交'));
     if(previous){
       assert.notEqual(page.view,previous.view);
       await call('web_click',previous,true);
     }
     const input=page.items.find(i=>i.name==='备注');
     assert(input);
     const text='中文交互 '+n;
     const a={view:page.view,index:input.index,text};
     const typed=await call('web_type',a);
     assert(typed.dispatched&&typed.valueVerified&&typed.checkedAfterMs>=150);
     await call('web_type',a,true);
     const next=await call('web_inspect');
     const btn=next.items.find(i=>i.name==='确认');
     const click={view:next.view,index:btn.index};
     const sent=await call('web_click',click);
     assert(sent.dispatched&&!sent.confirmed);
     previous=click;
     await call('web_click',click,true);
     const read=await call('web_inspect');
     assert(read.text.includes('已确认 1 次 '+text),read.text);
     const png=await call('web_screenshot');
     verifyReceipt(blank,demoFrame(png),seen);
     if(n<runs){
       assert((await call('web_stop')).stopped);
       const idle=await call('web_status');
       assert(!idle.active&&idle.pid===null&&idle.privateStation);
       assert(!readdirSync(env.TEMP).some(k=>k.startsWith('QuietWeb-')));
       assert.throws(()=>process.kill(s.pid,0),{code:'ESRCH'});
       lastBrowser=undefined;
     }
     console.log('PASS isolated browser task',n,engine??'webview2','DOM, stale view, PNG',png.length);
   }
 }catch(error){console.error(error);throw error;}finally{
   p.stdin.end();
   const [rc]=await done;
   clearTimeout(watchdog);
   assert.equal(rc,0);
   if(lastBrowser)assert.throws(()=>process.kill(lastBrowser,0),{code:'ESRCH'});
   assert(!readdirSync(env.TEMP).some(n=>n.startsWith('QuietWeb-')),'browser profile left behind');
 }
};
await observe(probe,async(_,verify)=>{
 await run(verify,false);
 await run(verify,true);
 if(denial)await run(verify,false);
});
