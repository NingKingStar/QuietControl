// Controlled offline WebView2 app. Restrict SDK inputs to the pinned package.
// Reads only metadata from this harness and the isolated host. No browser profile is reused.
import assert from 'node:assert/strict';
import {basename,join} from 'node:path';
import {copyFileSync,existsSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {laboratory,until} from './private-run.mjs';
const flags=new Set(process.argv.slice(4));
assert(process.argv.length===4+flags.size && [...flags].every(f=>
  ['--expect-blocked','--diagnose','--disable-gpu'].includes(f)),
  'Usage: node check-webview.mjs <controller> <SDK folder> [--expect-blocked] [--diagnose] [--disable-gpu]');
const expectBlocked=flags.has('--expect-blocked');
const {dir,approved,here,compile,exercise,digest}=laboratory('webfixture');
const sdk=realpathSync(process.argv[3]);
const refs=['/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'];
if(flags.has('--diagnose'))refs.push('/define:DIAGNOSE');
if(flags.has('--disable-gpu'))refs.push('/define:DISABLE_GPU');
for(const [name,sha] of Object.entries({
  'Microsoft.Web.WebView2.WinForms.dll':'8427511721A4CB7ADA8D0E4466A46EF34106A20F9DFDF51F3FF0B12D969EC494',
  'Microsoft.Web.WebView2.Core.dll':'E0D7CE1A7CD11F5BA3CA15986EEF8FEE405B40B72AA69D0FA98030BAA910B9E7',
  'WebView2Loader.dll':'AAB9CEDC175F7C4173A864E4D8B5708CCDE7A2BD5FD07EA7365E85944E6AAFF3'
})){
  const input=join(sdk,name),copy=join(approved,name);
  assert.equal(input,realpathSync(input));
  assert.equal(digest(input),sha);
  copyFileSync(input,copy);
  assert.equal(digest(copy),sha);
  if(name.startsWith('Microsoft.'))refs.push('/reference:'+copy);
}
const exe=join(approved,'QC-'+basename(dir)+'.exe');
compile(exe,'winexe',refs,join(here,'OfflineWeb.cs'));
const events=()=>readFileSync(join(approved,'events.txt'),'utf8').trim().split(/\r?\n/);
await exercise('',async({call,launch,checked,verify,stop})=>{
  const s=await launch(exe);
  const win=await until(async()=>{
    const rows=await call('list_windows');
    return rows.length===1 && rows[0].enabled && rows[0].pid===s.pid &&
      rows[0].title==='QC Offline '+s.pid && rows[0].window;
  });
  const before=await call('inspect_window',{window:win});
  assert(before.items.some(i=>i.name===exe && i.id==='image'));
  assert(before.items.some(i=>i.name==='Waiting' && i.id==='state'));
  assert.equal(events()[0],'host '+s.pid+' limits 223');
  await checked(exe);
  writeFileSync(join(approved,'start.signal'),'',{flag:'wx'});
  let data;
  for(let n=0;n<125;n++){
    await wait(100);
    data=events();
    if(data.some(l=>/^(failure|error)/.test(l)) ||
      (data.includes('ready') && data.some(l=>l.startsWith('navigation True '))))break;
  }
  await checked(exe);
  const rows=await call('list_windows');
  const own=rows.find(w=>w.pid===s.pid && w.title==='QC Offline '+s.pid && w.enabled);
  assert(own && rows.length===1);
  const page=await call('inspect_window',{window:own.window,refreshKnown:false});
  assert(page.items.some(i=>i.name===exe && i.id==='image'),'lost host identity');
  const state=page.items.find(i=>i.id==='state')?.name;
  assert(!existsSync(join(approved,'saved.txt')));
  data=events();
  const browser=data.find(l=>/^browser \d+$/.test(l));
  const pids=data.filter(l=>/^process \w+ \d+$/.test(l)).map(l=>Number(l.split(' ').at(-1)));
  if(browser)pids.push(Number(browser.slice(8)));
  if(pids.length)verify([...new Set(pids)],{distinctStarts:true});
  const failure=data.find(l=>/^(failure |error )/.test(l));
  const rendered=!failure && data.includes('ready') && state==='ready' &&
    data.some(l=>/^process Renderer \d+$/.test(l)) && data.some(l=>l.startsWith('navigation True '));
  const blocked=failure==='failure RenderProcessExited LaunchFailed 18' && !!browser &&
    !data.includes('ready') && state==='Failed';
  const outcome={rendered,host:s.pid,mode:'app',jobUI:223,state,flags:[...flags],
    fileNavigationRequested:data.includes('navigate file'),
    fileNavigationStarted:data.includes('starting file'),
    stage:rendered?'loaded':blocked?'renderer-blocked':failure?'failed':'unconfirmed',
    failure:failure||null,events:data};
  console.log('WebView2',JSON.stringify(outcome));
  await stop();
  writeFileSync(join(dir,'webview-result.json'),JSON.stringify(outcome,null,2)+'\n',{flag:'wx'});
  if(expectBlocked)assert(blocked,'expected only the recorded renderer failure');
  else if(!rendered)process.exitCode=2;
});
