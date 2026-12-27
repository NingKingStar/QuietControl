import assert from 'node:assert/strict';
import {join,basename} from 'node:path';
import {readFileSync,existsSync,writeFileSync} from 'node:fs';
import {laboratory,until} from './private-run.mjs';

const {dir,approved,here,compile,exercise}=laboratory('virtual');
const exe=join(approved,'QC-'+basename(dir)+'.exe');
const receipt=join(approved,'actions.txt');
const wpf=join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/WPF');
const refs=['WindowsBase','PresentationCore','PresentationFramework','UIAutomationTypes']
  .map(name=>'/reference:'+join(wpf,name+'.dll'));
compile(exe,'winexe',['/reference:System.Xaml.dll',...refs],join(here,'VirtualButtons.cs'));
await exercise('',async({call,launch,checked,stop})=>{
  const start=await launch(exe);
  const window=await until(async()=>{
    const rows=await call('list_windows');
    return rows.length===1 && rows[0].pid===start.pid && rows[0].enabled &&
      rows[0].title==='Virtual controls '+start.pid && rows[0].window;
  });
  const page=async()=>{
    await checked(exe);
    const p=await call('inspect_window',{window,refreshKnown:false});
    assert(p.items.some(i=>i.id==='image' && i.name===exe));
    return p.items;
  };
  const controls=(p,name)=>p.filter(i=>i.name===name && i.id==='' && i.xy);
  async function click(button){
    const [x,y]=button.xy;
    await checked(exe);
    return call('desktop_click',{window,x,y},true);
  }
  const rejected=async button=>{
    const response=await click(button);
    assert(response.uncertain,JSON.stringify(response));
    const fail=JSON.parse(response.error);
    assert.equal(fail.phase,'preflight');
    assert.equal(fail.dispatched,false);
    assert.equal(fail.verified,false);
    assert(!existsSync(receipt));
    assert((await page()).some(i=>i.id==='status' && i.name==='Ready'));
  };
  const first=await page();
  const duplicate=controls(first,'Duplicate');
  assert.equal(duplicate.length,2,JSON.stringify(first));
  await rejected(duplicate[0]);
  const old=controls(await page(),'Replaced');
  assert.equal(old.length,1);
  writeFileSync(join(approved,'replace.signal'),'',{flag:'wx'});
  const marker=join(approved,'replaced.signal');
  await until(()=>existsSync(marker) && readFileSync(marker,'utf8')==='ok');
  // Deliberate stale-page negative case on a disposable, isolated fixture.
  await rejected(old[0]);
  const unique=controls(await page(),'Unique');
  assert.equal(unique.length,1);
  const response=await click(unique[0]);
  assert(response.dispatched && !response.uncertain,JSON.stringify(response));
  await until(async()=>(await page()).some(i=>i.id==='status' && i.name==='Pressed Unique'));
  await stop();
  assert.equal(readFileSync(receipt,'utf8'),'Unique\r\n');
});
console.log('PASS unnamed automation IDs, duplicate and replaced controls rejected before dispatch, unique button exactly once');
