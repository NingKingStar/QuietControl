// Executed in a fresh bin subdirectory by verify-desktop.ps1 -Workflows.
// All inputs go through MCP. Files are checked separately by the test runner.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync,existsSync,mkdtempSync,readFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const rounds=Number(process.argv[2]);
assert(Number.isInteger(rounds) && rounds>=1 && rounds<=25);
const only=['grid','wpf','note','modal','files','twins'].find(k=>process.argv.includes('--'+k+'-only'));
const scenarios=only?[only]:['order','color','font'];
if(process.argv.includes('--extended')) scenarios.push('grid','wpf','note','modal','files','twins');
if(process.argv.includes('--guards')) scenarios.push('guards');
if(process.argv.includes('--charmap')) scenarios.push('charmap');

async function until(read,accept) {
  const deadline=performance.now()+6000;
  let pause=40,last;
  do {
    last=await read();
    if(accept(last)) return last;
    await delay(pause);
    pause=Math.min(400,pause*2);
  } while(performance.now()<deadline);
  throw Error('timed out waiting for expected state, last read '+JSON.stringify(last));
}
function point(field) {
  assert(field?.xy,'missing actionable field');
  return {x:field.xy[0],y:field.xy[1]};
}
function byId(items,id) {
  const matches=items.filter(i=>i.id===id);
  assert.equal(matches.length,1,'expected one control for '+id);
  return matches[0];
}
async function inspect(call,window) {
  const page=await call('inspect_window',{window});
  const items=[...page.items];
  let offset=page.nextOffset;
  while(offset!=null) {
    const next=await call('inspect_window',{window,offset});
    assert(next.nextOffset==null || next.nextOffset>offset);
    items.push(...next.items);
    offset=next.nextOffset;
  }
  return items;
}
async function newWindow(call,pid,title) {
  // Most workflows start with one window. Never guess from a duplicate title.
  const find=async()=>{
    const rows=await call('list_windows');
    const matched=title?rows.filter(r=>r.title===title):rows;
    return {rows,matched};
  };
  const {matched}=await until(find,({matched:m})=>m.length===1 && m[0].enabled && m[0].pid===pid);
  return matched[0].window;
}
async function batch(call,window,page,steps) {
  const r=await call('desktop_plan',{window,view:page.view,steps,readback:true,resultsOnly:true});
  assert.deepEqual([r.ok,r.completed,r.attempted],[true,steps.length,steps.length],r.reason);
  const {columns,rows}=r.page;
  return rows.map(row=>Object.fromEntries(columns.map((c,i)=>[c,row[i]])));
}
async function order(call,window,pid,n) {
  const file='order-'+pid+'.csv';
  const item=['零件,甲','A4 "双面"','USB-C 配件','旅行杯 500 mL','标签 🏷'][n%5];
  const qty=String(n+2),cents=[1250,1,2999,100,105][n%5];
  const price=(cents/100).toFixed(2),total=(Number(qty)*cents/100).toFixed(2);
  const page=()=>call('inspect_window',{window});
  const initial=await page();
  const at=id=>point(byId(initial.items,id));
  const type=(id,text)=>({action:'type',...at(id),text});
  const click=(id,expectName)=>({action:'click',...at(id),expectName});
  const fields=rows=>['item','qty','price'].map(id=>byId(rows,id).state);
  assert.deepEqual(fields(initial.items),['','','']);
  assert(!existsSync(file));
  const invalid=await batch(call,window,initial,[type('item',item),type('qty','0'),type('price',price),click('save','输入无效')]);
  assert.equal(byId(invalid,'result').name,'输入无效');
  assert(!existsSync(file));
  const corrected=await batch(call,window,await page(),[type('qty',qty),click('save','已保存 '+total)]);
  assert.equal(byId(corrected,'result').name,'已保存 '+total);
  const expected='"'+item.replaceAll('"','""')+'",'+[qty,price,total].join(',')+'\r\n';
  assert.equal(readFileSync(file,'utf8'),expected);
  await batch(call,window,await page(),[click('clear','已清空')]);
  const blank=await page();
  assert.deepEqual(fields(blank.items),['','','']);
  await batch(call,window,blank,[click('reload','已载入 '+total)]);
  const result=await page();
  assert.deepEqual(fields(result.items),[item,qty,price]);
  assert.equal(byId(result.items,'result').name,'已载入 '+total);
  return {total,file};
}
async function twins(call,windows,pid,n) {
  const docs={};
  const inspectOne=window=>call('inspect_window',{window});
  const shot=window=>call('desktop_screenshot',{window},'png');
  for(const w of windows) {
    const page=await inspectOne(w.window);
    const id=byId(page.items,'item').state;
    assert(['单据 A','单据 B'].includes(id));
    docs[id.slice(-1)]={window:w.window,items:page.items};
  }
  assert.deepEqual(Object.keys(docs).sort(),['A','B']);
  const [a,b]=n%2?[docs.B,docs.A]:[docs.A,docs.B];
  const at=(doc,id)=>point(byId(doc.items,id));
  assert.deepEqual(at(a,'clear'),at(b,'clear'));
  assert.notEqual(a.window,b.window);
  const first=await shot(a.window);
  const other={window:b.window,...at(b,'clear')};
  const reject=async (name,args)=>assert.match(await call(name,args,'blocked'),/inspect_window/);
  await reject('desktop_click',other);
  await reject('desktop_type',{window:b.window,...at(b,'qty'),text:'999'});
  await reject('desktop_drag',{...other,endX:other.x+1,endY:other.y});
  const viewA=await inspectOne(a.window);
  await reject('desktop_plan',{window:b.window,view:viewA.view,
    steps:[{action:'type',...at(b,'qty'),text:'999'}]});
  const read=async doc=>(await inspectOne(doc.window)).items;
  const saved=[];
  for(const doc of [a,b]) {
    const tag=doc===docs.A?'A':'B';
    const file='order-'+tag+'-'+pid+'.csv';
    const original=await read(doc);
    assert.equal(byId(original,'item').state,'单据 '+tag);
    assert.equal(byId(original,'qty').state,tag==='A'?'7':'3');
    assert(!existsSync(file));
    const before=await shot(doc.window);
    assert.equal(before.readUInt32BE(16),440);
    assert.equal(before.readUInt32BE(20),314);
    // These three chips are canvas pixels, without automation IDs.
    const index=(n+saved.length)%3;
    const qty=[5,10,20][index], total=(qty*12.5).toFixed(2);
    assert((await call('desktop_click',{window:doc.window,x:144+112*index,y:169})).dispatched);
    const after=await shot(doc.window);
    assert(!before.equals(after),'unchanged preview');
    const page=await inspectOne(doc.window);
    assert.equal(byId(page.items,'qty').state,String(qty));
    const result=await batch(call,doc.window,page,[{action:'click',...at(doc,'save'),expectName:'已保存 '+total}]);
    assert.equal(byId(result,'result').name,'已保存 '+total);
    assert.equal(readFileSync(file,'utf8'),'"单据 '+tag+'",'+qty+',12.50,'+total+'\r\n');
    saved.push({tag,qty,total});
  }
  for(const {tag,qty} of saved) assert.equal(byId(await read(docs[tag]),'qty').state,String(qty));
  const fresh=await call('list_windows');
  const next=fresh.find(w=>w.title===windows[0].title);
  await reject('desktop_click',{window:next.window,...at(a,'clear')});
  return {saved,rejected:5,firstPngBytes:first.length};
}
async function dialog(call,window,pid,n,kind) {
  let expected,ok;
  if(kind==='color') {
    const rgb=[[32,128,200],[0,0,0],[255,255,255],[255,0,15],[17,204,68]][n%5];
    expected='#'+rgb.map(c=>c.toString(16).padStart(2,'0')).join('').toUpperCase();
    const ids=['706','707','708'];
    // A visible color dialog can still be creating native child windows.
    // Confirm two consistent reads before dispatching anything.
    const first=await call('inspect_window',{window});
    await delay(120);
    const page=await call('inspect_window',{window});
    const fields=ids.map(id=>byId(page.items,id));
    assert.deepEqual(fields,ids.map(id=>byId(first.items,id)));
    assert.deepEqual(fields.map(i=>i.state),['11','22','33']);
    const values=await batch(call,window,page,fields.map((field,i)=>({
      action:'type',...point(field),text:String(rgb[i])})));
    assert.deepEqual(ids.map(id=>byId(values,id).state),rgb.map(String));
    ok=point(byId(await inspect(call,window),'1'));
  } else {
    // Name/style/size all share ID 1001; size is the rightmost edit.
    const sizeField=items=>{
      const edits=items.filter(i=>i.id==='1001' && i.xy && i.state!=null);
      assert.equal(edits.length,3);
      return edits.sort((a,b)=>b.xy[0]-a.xy[0])[0];
    };
    const size=sizeField(await inspect(call,window));
    const text=String([18,24,11,30,36][n%5]);
    expected=text+' pt';
    await call('desktop_type',{window,...point(size),text});
    const updated=await inspect(call,window);
    assert.equal(sizeField(updated).state,text);
    ok=point(byId(updated,'1'));
  }
  const outcome=await call('desktop_click',{window,...ok,readback:n%2===0},'transition');
  // Never replay OK. Verify the value returned by the OS in a different window.
  const receipt=await newWindow(call,pid,'Dialog result');
  const fields=await inspect(call,receipt);
  const value=byId(fields,'result').name;
  if(kind==='font' && value!==expected) {
    // Preserve the exact mismatch even when it matches whole-pixel rounding.
    const dpi=Number(byId(fields,'dpi').name);
    assert(dpi>0);
    const pixels=Math.round(parseFloat(expected)*dpi/72);
    assert.equal(value,Number((pixels*72/dpi).toFixed(2))+' pt');
    return {expected,value,dpi,pixels,exact:false,rechecked:outcome.verified===false};
  }
  assert.equal(value,expected);
  return {value,rechecked:outcome.verified===false};
}
async function charmap(call,window,pid,n) {
  const value=['报价 ¥129.80','工单 QZ-057','负责人 李四','订单 #309','库存 12 × 25'][n%5];
  const page=()=>call('inspect_window',{window});
  const initial=await page();
  const edit=rows=>byId(rows,'104');
  const state=rows=>edit(rows).state.replace(/\r$/,'');
  assert.equal(state(initial.items),'');
  await delay(120);
  assert.deepEqual(edit((await page()).items),edit(initial.items));
  const xy=point(edit(initial.items));
  await call('desktop_type',{window,...xy,text:'草稿 '+n});
  const draft=await page();
  assert.equal(state(draft.items),'草稿 '+n);
  const final=await batch(call,window,draft,[{action:'type',...xy,text:value}]);
  assert.equal(state(final),value);
  assert.equal(state((await page()).items),value);
  return {value};
}
async function memo(call,window,pid,n,kind) {
  const file='memo-'+pid+'.txt';
  assert(!existsSync(file));
  const page=()=>inspect(call,window);
  const field=async id=>byId(await page(),id);
  const click=async(id,mode)=>call('desktop_click',{window,...point(await field(id))},mode);
  const text=kind==='note'?['项目记录 '+n,'','状态：待核对 ✅','下一步：周三确认'].join('\n'):'计划草稿 '+n;
  const expected=text.replace(/\n/g,'\r\n');
  const body=()=>field('body');
  if(kind==='note') {
    await call('desktop_type',{window,...point(await field('title')),text},'blocked');
    assert.equal((await field('title')).state,'');
    await call('desktop_type',{window,...point(await body()),text:'unsafe\tcontrol'},'blocked');
  }
  const p=await call('inspect_window',{window});
  const xy=point(byId(p.items,'body'));
  const buttonKind=byId(p.items,'save').kind;
  if(n%2===0) await call('desktop_type',{window,...xy,text});
  else await batch(call,window,p,[{action:'type',...xy,text}]);
  assert.equal((await body()).state,expected);
  async function dialogStep(id,caption,button) {
    const old=window;
    const started=await click(id,'transition');
    assert(started.dispatched);
    const dialog=await newWindow(call,pid,caption);
    await call('desktop_click',{window:old,...xy},'blocked');
    const controls=await inspect(call,dialog);
    // Some shell versions expose Open as a split button. A list item can
    // also have ID 1. Require a unique button and never log dialog contents.
    const roles=new Set([buttonKind]);
    if(kind==='files' && id==='open' && button==='1') {
      roles.add('拆分按钮');
      roles.add('split button');
    }
    const target=controls.filter(i=>i.id===button && roles.has(i.kind));
    assert.equal(target.length,1,'missing or ambiguous dialog button '+button);
    assert((await call('desktop_click',{window:dialog,...point(target[0])},'transition')).dispatched);
    window=await newWindow(call,pid,'Quiet memo');
  }
  if(kind==='modal') {
    await dialogStep('confirm','Quiet confirm','7'); // No
    assert.equal((await field('state')).name,'已取消');
    assert.equal((await body()).state,expected);
    await dialogStep('confirm','Quiet confirm','6'); // Yes
    assert.equal((await field('state')).name,'已确认');
    assert.equal((await body()).state,'');
    return {cancelPreserved:true,confirmed:true};
  }
  if(kind==='files') await dialogStep('save','Quiet save','1');
  else await click('save');
  assert.equal((await field('state')).name,'已保存');
  assert.equal(readFileSync(file,'utf8'),expected);
  await click('clear');
  assert.equal((await body()).state,'');
  if(kind==='files') await dialogStep('open','Quiet open','1');
  else await click('open');
  assert.equal((await field('state')).name,'已打开');
  assert.equal((await body()).state,expected);
  return {file,lines:text.split('\n').length,bytes:Buffer.byteLength(expected),reopened:true};
}
async function guards(call,window) {
  const frame=await call('desktop_screenshot',{window});
  assert.equal(frame.imageAvailable,false);
  assert.equal(frame.source,'controls');
  const {columns,rows}=frame.page;
  const items=rows.map(row=>Object.fromEntries(columns.map((key,i)=>[key,row[i]])));
  const count=point(byId(items,'count'));
  const arm=point(byId(items,'arm'));
  assert((await call('desktop_click',{window,...arm})).dispatched);
  // Wait for the delayed dialog without refreshing list_windows.
  await until(()=>inspect(call,window),items=>byId(items,'arm').name==='Opened');
  const note=await call('desktop_click',{window,...count},'blocked');
  assert.match(note,/list_windows/);
  assert.equal(byId(await inspect(call,window),'count').name,'Untouched');
  const popup=(await call('list_windows')).find(w=>w.title==='');
  assert(popup,'untitled window missing');
  assert.equal(byId(await inspect(call,popup.window),'warning').name,'Unexpected');
  return {fallback:frame.source,blocked:true,untitled:true};
}
function sample(pids) {
  assert(pids.every(p=>Number.isSafeInteger(p)&&p>0));
  const ps='$ErrorActionPreference="Stop"; Get-Process -Id '+pids.join(',')+
    ' | ForEach-Object { @{pid=$_.Id; cpuMs=$_.TotalProcessorTime.TotalMilliseconds; workingMiB=[math]::Round($_.WorkingSet64/1MB,1)} | ConvertTo-Json -Compress }';
  return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{
    windowsHide:true,encoding:'utf8',timeout:8000}).trim().split(/\r?\n/).map(v=>JSON.parse(v));
}
function gone(pid) {
  try { process.kill(pid,0); return false; }
  catch(e) { if(e.code==='ESRCH') return true; throw e; }
}

async function run(kind,n) {
  const live=kind==='charmap';
  // Windows can reuse the same PID in consecutive scenarios. The embedded
  // test app writes beside its own image, so give file-producing tasks a
  // fresh directory. Keep all prior outputs and the no-overwrite assertions.
  let exe=fileURLToPath(new URL(live?'./QuietDesktop.exe':'./WorkflowHost.exe',import.meta.url));
  const original=process.cwd();
  const writes=['order','twins','grid','wpf','note','modal','files'].includes(kind);
  const output=writes?mkdtempSync(join(original,kind+'-'+(n+1)+'-')):original;
  if(writes) {
    const copy=join(output,basename(exe));
    copyFileSync(exe,copy);
    exe=copy;
  }
  const started=performance.now();
  const child=spawn(exe,live?['--mcp-desktop','--interactive']:['--mcp-desktop'],{
    windowsHide:true,env:{...process.env,QUIET_TEST_CASE:kind}});
  const exited=once(child,'exit');
  const timeout=setTimeout(()=>child.kill(),30000);
  child.stderr.pipe(process.stderr);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const row={kind,round:n+1,pids:[child.pid],calls:0,textBytes:0};
  if(writes) row.output=basename(output);
  let id=0;
  const send=msg=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
  async function rpc(method,params={}) {
    send({id:++id,method,params});
    const line=await lines.next();
    assert(!line.done,'unexpected MCP exit');
    const reply=JSON.parse(line.value);
    assert.equal(reply.id,id);
    assert(!reply.error);
    return reply.result;
  }
  async function call(name,args={},mode) {
    const r=await rpc('tools/call',{name,arguments:args});
    if(mode==='png') {
      assert(!r.isError && r.content[0].mimeType==='image/png','preview unavailable');
      const png=Buffer.from(r.content[0].data,'base64');
      assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
      row.calls++;
      row.pngBytes=(row.pngBytes??0)+png.length;
      return png;
    }
    const text=r.content[0].text;
    assert.equal(typeof text,'string',name+' should return text');
    row.calls++;
    row.textBytes+=Buffer.byteLength(text);
    if(mode==='blocked') {
      assert.equal(r.isError,true,'stale input accepted');
      return text;
    }
    if(r.isError && mode==='transition') {
      assert(text.startsWith('{'),name+' '+text);
      const change=JSON.parse(text);
      assert(change.dispatched && change.verified===false && change.readbackError && change.hint.includes('勿重复'));
      return change;
    }
    assert.equal(r.isError,false,name+' '+text);
    return JSON.parse(text);
  }
  try {
    const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'workflow-test',version:'1'}});
    assert.equal(init.serverInfo.name,'quiet-desktop');
    row.version=init.serverInfo.version;
    send({method:'notifications/initialized'});
    await rpc('tools/list');
    const status=live?await call('desktop_start',{mode:'charmap'}):await call('desktop_status');
    assert(status.ready && status.isolated && status.pid>0,status.status);
    row.pids.push(status.pid);
    const window=kind==='twins'?await until(()=>call('list_windows'),
      rows=>rows.length===2 && rows.every(r=>r.enabled && r.pid===status.pid && r.title==='订单录入测试')):
      await newWindow(call,status.pid);
    const ready=performance.now();
    const task=live?charmap:kind==='order'?order:kind==='twins'?twins:kind==='guards'?guards:
      kind==='grid'?(await import('./grid.mjs')).grid:
      kind==='wpf'?(await import('./wpf.mjs')).wpf:
      ['note','modal','files'].includes(kind)?memo:dialog;
    if(writes) process.chdir(output);
    try { row.result=await task(call,window,status.pid,n,kind); }
    finally { if(writes) process.chdir(original); }
    row.exact=row.result.exact!==false;
    const end=performance.now();
    row.actionMs=Math.round(end-ready);
    row.coldMs=Math.round(end-started);
    if(n===0) row.resources=sample(row.pids);
    if(live) {
      assert((await call('desktop_stop')).stopped);
      assert.equal((await call('desktop_status')).pid,0);
    }
  } catch(e) {
    row.error=e.message;
    console.error(e.stack);
  } finally {
    child.stdin.end();
    const [code]=await exited;
    clearTimeout(timeout);
    if(code!==0) row.error='MCP exited with code '+code;
    if(row.pids.length>1) {
      try { await until(()=>gone(row.pids[1]),Boolean); }
      catch { row.error='test process remained after disconnect'; }
    }
    console.log(JSON.stringify(row));
    if(row.error) process.exitCode=1;
  }
}
for(let n=0;n<rounds;n++) for(const kind of scenarios) await run(kind,n);
