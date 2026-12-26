import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

export async function wpf(call,window,pid,n) {
  const file='picking-'+pid+'.txt';
  assert(!existsSync(file));
  const inspect=async(offset=0,ids)=>call('inspect_window',{window,offset,ids});
  const get=(page,id)=>page.items.find(i=>i.id===id);
  const unpack=({columns,rows})=>({
    items:rows.map(row=>Object.fromEntries(columns.map((col,i)=>[col,row[i]])))
  });
  const read=async(predicate,reason,ids)=>{
    const deadline=performance.now()+4000;
    let page;
    do {
      page=await inspect(0,ids);
      if(predicate(page)) return page;
      await delay(75);
    } while(performance.now()<deadline);
    throw Error(reason+' '+JSON.stringify(page.items.slice(0,7)));
  };
  const first=await read(p=>get(p,'filter')?.xy && p.nextOffset!=null,'Missing WPF controls');
  const ids=[101+(n*7)%12,114+(n*5)%12];
  const wanted=ids.map(i=>'货架 '+i);
  let page=first,pages=1;
  const catalog=new Map();
  let offset=0;
  for(;;) {
    for(const item of page.items) if(item.id?.startsWith('rack-')) catalog.set(item.name,offset);
    if(page.nextOffset==null) break;
    assert(page.nextOffset>offset && pages<6,'pagination stalled');
    pages++;
    offset=page.nextOffset;
    page=await inspect(offset);
  }
  assert.equal(catalog.size,125);
  assert(wanted.every(name=>catalog.has(name)));
  const at=(page,id)=>{
    const item=get(page,id);
    assert(item?.xy,'missing control position '+id);
    return {window,x:item.xy[0],y:item.xy[1]};
  };
  const batch=n%2===1;
  const step=(p,id,expectName)=>{
    const {x,y}=at(p,id);
    return {action:'click',x,y,expectName};
  };
  if(n===0) {
    // Filter out rack 1. Its old position now belongs to rack 3. A stale
    // coordinate click could even produce the expected label on the wrong row.
    const watch=['filter','summary','rack-1','rack-3','save'];
    const start=await inspect(0,watch);
    const {x,y}=at(start,'filter');
    const stale=await call('desktop_plan',{window,view:start.view,steps:[
      {action:'type',x,y,text:'货架 003'},step(start,'rack-1','已选 1'),step(start,'save','已保存 1')
    ]});
    assert(!stale.ok && stale.completed===1 && stale.attempted<=2,JSON.stringify(stale));
    const next=await read(p=>get(p,'rack-3')?.xy && !get(p,'rack-1')?.xy,'row did not move',watch);
    assert.deepEqual(get(next,'rack-3').xy,get(start,'rack-1').xy);
    assert.equal(get(next,'rack-3').state,'ToggleState_Off');
    assert.equal(get(next,'summary').name,'未选择');
    assert(!existsSync(file));
  }
  page=await inspect(0,['filter']);
  for(let i=0;i<ids.length;i++) {
    const id='rack-'+ids[i];
    const {x,y}=at(page,'filter');
    const write=await call('desktop_plan',{window,view:page.view,readback:true,resultsOnly:true,
      steps:[{action:'type',x,y,text:wanted[i]}]});
    assert(write.ok && write.completed===1,write.reason);
    assert.equal(get(unpack(write.page),'filter').state,wanted[i]);
    // WPF retains collapsed peers in the UIA tree. Request only known IDs.
    page=await read(p=>get(p,id)?.xy,'Missing result',batch?[id,'summary','save']:[id]);
    assert.equal(get(page,id).state,'ToggleState_Off');
    if(batch) {
      const steps=[step(page,id,'已选 '+(i+1))];
      if(i) steps.push(step(page,'save','已保存 2'));
      const result=await call('desktop_plan',{window,view:page.view,steps,readback:true,resultsOnly:true});
      assert(result.ok && result.completed===steps.length,result.reason);
      assert.equal(get(unpack(result.page),id).state,'ToggleState_On');
    } else await call('desktop_click',at(page,id));
    const label=batch && i?'已保存 2':'已选 '+(i+1);
    page=await read(p=>get(p,id)?.state==='ToggleState_On' && get(p,'summary')?.name===label,
      'WPF selection failed',[id,'summary',i?'save':'filter']);
  }
  if(!batch) {
    await call('desktop_click',at(page,'save'));
    await read(p=>get(p,'summary')?.name==='已保存 2','WPF save failed',['summary']);
  }
  assert.equal(readFileSync(file,'utf8'),wanted.join('\n'));
  return {pages,count:catalog.size,wanted,file,batch,staleCheck:n===0};
}
