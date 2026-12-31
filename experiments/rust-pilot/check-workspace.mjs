import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,readFileSync,existsSync,writeFileSync,renameSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {laboratory,until,released} from './private-run.mjs';

const longIdle=process.argv[3]==='--long-idle';
assert.equal(process.argv.length,longIdle?4:3,'Usage: node check-workspace.mjs <quiet-rust.exe> [--long-idle]');
const {dir,approved,compile,exercise,here,digest}=laboratory('workspace');
const main=join(approved,'Board.exe'),sheet=join(approved,'Sheet.exe');
const outside=join(dir,'outside','Excluded.exe');
mkdirSync(join(dir,'outside'));
compile(main,'winexe',['/define:MULTI','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'],join(here,'ProjectForm.cs'));
copyFileSync(main,sheet);
copyFileSync(main,outside);
const peerDir=join(approved,'build with spaces');
mkdirSync(peerDir);
const peerExe=join(peerDir,'Partner-'+basename(dir)+'.exe');
compile(peerExe,'winexe',['/define:COMPANION','/reference:System.Windows.Forms.dll',
  '/reference:System.Drawing.dll'],join(here,'ProjectForm.cs'));

await exercise('--watch-test',async({call,launch,checked,verify,verifyStart,verifyAutomation,stop,state,server,settings,metrics})=>{
  const testLog=join(dir,'viewer-'+server+'.jsonl');
  // The watcher appends newline-delimited records asynchronously. Read only
  // completed rows, without sending a request that might drive the viewer.
  const records=()=>{
    const rows=readFileSync(testLog,'utf8').split('\n');
    rows.pop();
    return rows.map(line=>JSON.parse(line));
  };
  const s=await launch(main);
  assert.match(s.workspace,/^[a-f0-9]{16}$/);
  const pidFile=f=>join(approved,f+'.exe.pid');
  const childId=async f=>until(()=>existsSync(pidFile(f)) && Number(readFileSync(pidFile(f),'utf8')));
  const helper=await childId('Sheet'),excluded=await childId('Excluded');
  const peer=join(dir,'outside','shown.txt');
  await until(()=>existsSync(peer) && Number(readFileSync(peer,'utf8'))===excluded);
  verify([helper,excluded],{distinctStarts:true});
  assert.equal(new Set([helper,excluded,s.pid]).size,3);
  const list=async()=>call('list_windows');
  const windows=await until(async()=>{
    const rows=await list();
    assert(rows.every(w=>[s.pid,helper].includes(w.pid) && w.title==='ProjectForm '+w.pid));
    if(rows.length===2 && rows.every(w=>w.enabled))return rows;
  });
  console.log('private windows',windows.map(w=>w.pid),'excluded',excluded);
  const read=async(primary,w,exe)=>{
    await checked(primary);
    const p=await call('inspect_window',{window:w.window,refreshKnown:false});
    assert(p.items.some(i=>i.id==='image' && i.name===exe));
    return p;
  };
  const page=(w,exe)=>read(main,w,exe);
  for(const w of windows) await page(w,w.pid===helper?sheet:main);
  const nestedUia=await verifyAutomation(sheet,helper,{nested:true});
  const hasPhase=phase=>records().some(e=>e.phase===phase);
  await until(()=>hasPhase('minimized'));
  const primary=windows.find(w=>w.pid===s.pid);
  const editing=await page(primary,main);
  const [x,y]=editing.items.find(i=>i.id==='entry').xy;
  const text='最小化后仍可输入';
  const result=await call('desktop_type',{window:primary.window,x,y,text});
  assert(result.dispatched,JSON.stringify(result));
  const readback=await page(primary,main);
  assert(readback.items.some(i=>i.id==='entry' && i.state===text));
  assert(!hasPhase('restored'));
  writeFileSync(join(dir,'restore-'+server+'.signal'),'',{flag:'wx'});
  await until(()=>hasPhase('restored'));
  const quietStart=performance.now(),traffic=metrics();
  const periods=longIdle?20:1;
  let seen=records().length,changes=0;
  for(let i=0;i<periods;i++) {
    await wait(longIdle?6000:3400);
    const frames=records();
    const recent=frames.slice(seen);
    assert(recent.length && recent.every(e=>e.phase==='idle-live' && e.layers===2),
      'A private layer vanished in idle interval '+(i+1));
    const moving=recent.filter(e=>e.changed>1000).length;
    assert(moving>0,'No confirmed change in idle interval '+(i+1));
    changes+=moving;
    seen=frames.length;
  }
  assert.deepEqual(metrics(),traffic,'Unexpected control traffic while idle');
  console.log('No RPC while idle',JSON.stringify({periods,changes,ms:Math.round(performance.now()-quietStart)}));
  const before=records();
  console.log('viewer',before.filter(e=>e.phase!=='idle-live'));
  assert(before.some(e=>e.phase==='initial' && e.layers===0));
  assert(before.some(e=>e.phase==='live' && e.layers===2 && e.changed>1000));
  assert(before.some(e=>e.phase==='minimized') && before.some(e=>e.phase==='restored'));
  assert(before.some(e=>e.phase==='idle-live' && e.layers===2 && e.changed>1000));
  assert.deepEqual((await checked(main)).viewer,{open:true,windows:2});
  const saveToDisk=async(primary,w,exe)=>{
    const p=await read(primary,w,exe);
    const field=id=>{
      const a=p.items.filter(i=>i.id===id && i.xy);
      assert.equal(a.length,1);
      const [x,y]=a[0].xy;
      return {x,y};
    };
    const text='独立窗口 '+w.pid;
    const result=await call('desktop_plan',{window:w.window,view:p.view,steps:[
      {action:'type',text,...field('entry')},{action:'click',expectName:'Ready',...field('toggle')}]});
    assert(result.ok && result.completed===2,JSON.stringify(result));
    const p2=await read(primary,w,exe);
    const [x,y]=p2.items.find(i=>i.id==='save').xy;
    const save=await call('desktop_click',{window:w.window,x,y});
    assert(save.dispatched);
    const p3=await read(primary,w,exe);
    assert(p3.items.some(i=>i.id==='status' && i.name==='Saved'));
    assert.equal(readFileSync(join(dirname(exe),'confirmed-'+w.pid+'.txt'),'utf8'),text);
  };
  for(const w of windows)await saveToDisk(main,w,w.pid===helper?sheet:main);
  await stop();
  await Promise.all([helper,excluded,nestedUia.pid].map(released));
  const empty=records().at(-1);
  assert(empty.phase==='clear' && empty.changed===0);
  // Cover at least one background clock tick with no running app or
  // client traffic. Reuse the same viewer for a different task.
  await wait(16000);
  const gap=await state();
  assert.equal(gap.mode,'idle');
  assert.deepEqual(gap.viewer,{open:true,windows:0});
  const n=records().length;
  const next=await launch(sheet);
  const secondWindow=await until(async()=>{
    const rows=await list();
    return rows.length===1 && rows[0].enabled && rows[0].pid===next.pid &&
      rows[0].title==='ProjectForm '+next.pid && rows[0].window;
  });
  await checked(sheet);
  const fresh=await call('inspect_window',{window:secondWindow,refreshKnown:false});
  assert(fresh.items.some(i=>i.id==='image' && i.name===sheet));
  assert(fresh.items.some(i=>i.id==='status' && i.name==='Draft'));
  await until(()=>records().slice(n).some(e=>e.phase==='live' && e.layers===1 && e.changed>1000));
  assert.deepEqual((await checked(sheet)).viewer,{open:true,windows:1});

  assert.match(next.workspace,/^[a-f0-9]{16}$/);
  assert.notEqual(next.workspace,s.workspace);
  const grant=readFileSync(settings,'utf8');
  assert.equal(settings,join(dir,'profile','QuietControl','auto-launch.txt'));
  assert.equal(grant,'v3:projects\nP:'+approved);
  // The viewer checks this temporary profile even while RPCs are idle.
  // Publish an entire file between reads, just like the real policy writer.
  const replaceGrant=async value=>{
    const pending=settings+'.next';
    writeFileSync(pending,value,{flag:'wx'});
    await until(()=>{
      try {renameSync(pending,settings);return true;}
      catch(error){
        if(!['EBUSY','EPERM','EACCES'].includes(error.code))throw error;
        return false;
      }
    },2000);
    assert.equal(readFileSync(settings,'utf8'),value);
  };
  const add={mode:'app',path:peerExe,workspace:next.workspace};
  const reject=async(args,pattern)=>{
    const result=await call('desktop_start',args,true);
    assert(result.uncertain && pattern.test(result.error),JSON.stringify(result));
    assert.equal((await checked(sheet)).workspace,next.workspace);
  };
  await reject({mode:'app',path:peerExe},/已有隔离实例/);
  await reject({...add,workspace:s.workspace},/工作区已变化/);
  await reject({...add,mode:'existing',pid:next.pid},/不支持的参数/);
  await reject({...add,path:sheet},/同名/);
  await reject({...add,path:outside},/同一已授权项目/);
  try{
    // One profile may have grants for several projects. They must not merge.
    await replaceGrant(grant+'\nP:'+join(dir,'outside')+'\nP:'+peerDir);
    await reject({...add,path:outside},/同一已授权项目/);
    await reject(add,/同一已授权项目/);
  }finally{await replaceGrant(grant);}
  const single=await list();
  assert.equal(single.length,1);
  assert.equal(single[0].pid,next.pid);
  const beforeAdd=await read(sheet,single[0],sheet);
  assert(beforeAdd.items.some(i=>i.id==='status' && i.name==='Draft'));
  const startAt=records().length,hash=digest(peerExe);
  const second=await call('desktop_start',add);
  assert(second.ready && !second.paused && second.isolated && second.pid===next.pid &&
    second.path===sheet && second.workspace===next.workspace && second.startedPid!==next.pid);
  const extra=second.startedPid;
  await verifyStart(peerExe,extra,hash);
  assert.deepEqual(second.companions,[{pid:extra,path:peerExe}]);
  const after=await checked(sheet);
  assert.deepEqual(after.companions,second.companions);
  assert((await call('inspect_window',{window:single[0].window},true)).uncertain,'old observation survived launch');
  await reject(add,/同名/);
  const scene=await until(async()=>{
    const rows=await list();
    assert(rows.every(w=>w.pid===next.pid || w.pid===extra));
    const tools=rows.filter(w=>w.title==='QC Utility '+extra && !w.enabled && w.pid===extra);
    const apps=rows.filter(w=>w.title==='ProjectForm '+w.pid && w.enabled);
    return rows.length===3 && tools.length===1 && new Set(apps.map(w=>w.pid)).size===2 && apps;
  });
  const desk=readFileSync(join(approved,'sheet-desktop-'+next.pid+'.txt'),'utf8');
  assert.match(desk,/^QuietControl-[0-9a-f]{32}$/);
  assert.equal(readFileSync(join(peerDir,'own-desktop-'+extra+'.txt'),'utf8'),desk);
  await until(()=>records().slice(startAt).some(e=>e.phase==='live' && e.layers===2 && e.changed>1000));
  assert.deepEqual((await checked(sheet)).viewer,{open:true,windows:2});
  const priorTicks=records().length,quiet=metrics();
  await wait(3100);
  assert.deepEqual(metrics(),quiet);
  const ticks=records().slice(priorTicks);
  assert(ticks.length>=2 && ticks.every(e=>e.phase==='idle-live' && e.layers===2) && ticks.some(e=>e.changed>1000));
  for(const w of scene)await saveToDisk(sheet,w,w.pid===extra?peerExe:sheet);
  const peerUia=await verifyAutomation(peerExe,extra);
  assert.equal(readFileSync(settings,'utf8'),grant);
  console.log('Independent applications',next.pid,extra,'same desktop, two live clients, ignored empty utility, ticks',ticks.length);

  // The second program can exit normally without stopping the first one.
  const closing=records().length;
  writeFileSync(join(peerDir,'close-'+extra+'.signal'),'',{flag:'wx'});
  await released(extra);
  await released(peerUia.pid);
  await until(()=>records().slice(closing).some(e=>e.phase==='live' && e.layers===1 && e.changed>1000));
  const alone=await checked(sheet);
  assert.equal(alone.workspace,next.workspace);
  assert.equal(alone.companions,undefined);
  assert.deepEqual(alone.viewer,{open:true,windows:1});
  const remaining=await list();
  assert.equal(remaining.length,1);
  assert.equal(remaining[0].pid,next.pid);
  const saved=await read(sheet,remaining[0],sheet);
  assert(saved.items.some(i=>i.id==='status' && i.name==='Saved'));
  const restarting=records().length;
  const restarted=await call('desktop_start',add);
  const partner=restarted.startedPid;
  assert(restarted.ready && restarted.isolated && !restarted.paused && restarted.pid===next.pid);
  assert.deepEqual(restarted.companions,[{pid:partner,path:peerExe}]);
  await verifyStart(peerExe,partner,hash);
  await until(()=>records().slice(restarting).some(e=>e.phase==='live' && e.layers===2 && e.changed>1000));
  const reset=await until(async()=>(await list()).find(w=>w.pid===partner && w.enabled &&
    w.title==='ProjectForm '+partner));
  const blank=await read(sheet,reset,peerExe);
  const joinedUia=await verifyAutomation(peerExe,partner);
  assert(blank.items.some(i=>i.id==='status' && i.name==='Draft'));
  assert.equal(readFileSync(join(peerDir,'own-desktop-'+partner+'.txt'),'utf8'),desk);
  console.log('PASS companion exited, main retained data, fresh companion rejoined without a new grant');

  // Simulate a revocation in this fixture's profile. The viewer must clear
  // on its own, even when no RPC (including desktop_status) is in flight.
  const marker=records().length,prior=metrics();
  const revokedAt=performance.now();
  try {
    await replaceGrant('');
    await until(()=>records().slice(marker).some(e=>e.phase==='clear' && e.layers===0 && e.changed===0));
    assert.deepEqual(metrics(),prior,'Unexpected control traffic during idle revocation');
    console.log('Idle revocation cleared the private viewer in',Math.round(performance.now()-revokedAt),'ms');
  } finally {
    await replaceGrant(grant);
  }
  // Restoring the private policy must not reattach pixels or revive input.
  await wait(650);
  const revoked=await state();
  assert(revoked.paused && !revoked.ready && !revoked.isolated && revoked.pid===next.pid);
  assert.deepEqual(revoked.viewer,{open:true,windows:0});
  assert(records().slice(marker).every(e=>e.layers===0));
  assert.equal(revoked.workspace,undefined);
  await stop();
  await released(partner);
  await released(joinedUia.pid);
  assert((await call('desktop_start',add,true)).uncertain,'stale token started a new workspace');
  assert.equal((await state()).mode,'idle');
  try{
    await replaceGrant('v2:projects\n'+approved);
    const legacy=await launch(sheet);
    assert.equal(legacy.workspace,undefined);
    const denied=await call('desktop_start',add,true);
    assert(denied.uncertain && /不支持追加程序/.test(denied.error));
    assert.equal((await checked(sheet)).companions,undefined);
    await until(()=>records().some(e=>e.phase==='live' && e.layers===1) &&
      records().at(-1).layers===1);
    await stop();
  }finally{await replaceGrant(grant);}
  assert.deepEqual((await state()).viewer,{open:true,windows:0});
  const frames=records();
  assert(frames.at(-1).phase==='clear' && frames.at(-1).changed===0);
  assert(frames.every(e=>e.phase!=='invalid' && e.layers<=2));
});
console.log('PASS multi-process input and disk results, excluded peer, two live layers, idle, input during minimize, restore, 16-second empty desktop, independent app launch, stale and cross-project rejection, idle revocation and legacy grant isolation');
