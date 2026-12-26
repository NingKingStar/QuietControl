// Executed in a fresh bin subdirectory by verify-desktop.ps1 -Workflows.
// All inputs go through MCP. Files are checked separately by the test runner.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const rounds=Number(process.argv[2]);
assert(Number.isInteger(rounds) && rounds>=1 && rounds<=25);
const scenarios=['order','color','font'];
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
  // Input still requires a single visible window. For read-only confirmation,
  // an input-method flyout may coexist with the app's unique result window.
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
    return {expected,value,dpi,exact:false,rechecked:outcome.verified===false};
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
  const started=performance.now();
  const exe=fileURLToPath(new URL(live?'./QuietDesktop.exe':'./WorkflowHost.exe',import.meta.url));
  const child=spawn(exe,live?['--mcp-desktop','--interactive']:['--mcp-desktop'],{
    windowsHide:true,env:{...process.env,QUIET_TEST_CASE:kind}});
  const exited=once(child,'exit');
  const timeout=setTimeout(()=>child.kill(),30000);
  child.stderr.pipe(process.stderr);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const row={kind,round:n+1,pids:[child.pid],calls:0,textBytes:0};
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
    const text=r.content[0].text;
    row.calls++;
    row.textBytes+=Buffer.byteLength(text);
    if(r.isError && mode==='transition') {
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
    const window=await newWindow(call,status.pid);
    const ready=performance.now();
    const task=live?charmap:kind==='order'?order:dialog;
    row.result=await task(call,window,status.pid,n,kind);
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
