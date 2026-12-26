import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';

// The suffix is supplied by the system accessibility provider. It can vary
// by locale and need not be contiguous after hiding rows.
const columns=['货号','品名','单价','盘点数量'];
function records(items) {
  return items.filter(i=>i.name?.startsWith('货号') && i.state!=null).map(key=>{
    const suffix=key.name.slice(2);
    return columns.map(label=>{
      const cells=items.filter(i=>i.name===label+suffix);
      assert.equal(cells.length,1,'missing or ambiguous cell '+label+suffix);
      return cells[0];
    });
  });
}
function values(items) { return records(items).map(row=>row.map(i=>i.state)); }
function totals(rows) {
  const count=rows.reduce((v,r)=>v+Number(r[3]),0);
  const cents=rows.reduce((v,r)=>v+Number(r[2].replace('.',''))*Number(r[3]),0);
  const amount=(cents/100).toFixed(2);
  return {count,amount,description:rows.length+' 项，'+count+' 件，'+amount+' 元'};
}

export async function grid(call,window,pid,n) {
  const file='stock-'+pid+'.csv';
  assert(!existsSync(file),'output already exists');
  let {view,items}=await call('inspect_window',{window});
  const control=id=>items.find(i=>i.id===id);
  function usePage(page) {
    assert(page && !page.nextOffset && !page.partial);
    view=page.view;
    items=page.rows.map(row=>Object.fromEntries(page.columns.map((c,i)=>[c,row[i]])));
  }
  function point(field) {
    assert(field?.xy,'missing actionable control');
    const [x,y]=field.xy;
    return {x,y};
  }
  async function filter(text,description) {
    const result=await call('desktop_plan',{window,view,readback:true,steps:[
      {action:'type',...point(control('filter')),text},
      {action:'click',...point(control('search')),expectName:'共 '+description}
    ]});
    assert(result.ok && result.completed===2,result.reason);
    usePage(result.page);
    assert.equal(control('filter').state,text);
    assert.equal(control('summary').name,'共 '+description);
  }
  const all=values(items);
  assert.equal(all.length,6);
  await filter('线缆','3 项，37 件，679.75 元');
  const subset=all.filter(row=>row[1].includes('线缆'));
  assert.deepEqual(subset.map(row=>row[0]),['A-12','A-16','A-21']);
  assert.deepEqual(values(items),subset);

  const sku=['A-16','A-21','A-12'][n%3],qty=String([19,0,123,31,202][n%5]);
  const row=subset.find(r=>r[0]===sku);
  const quantity=()=>records(items).find(r=>r[0].state===sku)[3];
  const cell=quantity();
  // EditOnEnter inserts a new native edit control before button-up. Never
  // retry that click. Verify the editor, original quantity and SKU first.
  const change=await call('desktop_click',{window,...point(cell)},'transition');
  assert(change.dispatched);
  if(change.verified===false) assert.equal(change.phase,'pressed');
  items=(await call('inspect_window',{window})).items;
  assert.deepEqual(quantity().xy,cell.xy);
  const editor=()=>items.find(i=>i.id && i.xy && i.xy[0]===cell.xy[0] && i.xy[1]===cell.xy[1]);
  assert.equal(editor()?.state,row[3]);
  const write=await call('desktop_type',{window,...point(editor()),text:qty,readback:true});
  assert(write.dispatched);
  usePage(write.page);
  assert.equal(editor()?.state,qty);
  const save=await call('desktop_click',{window,...point(control('export')),readback:true});
  assert(save.dispatched);
  usePage(save.page);
  row[3]=qty;
  const {count,amount,description}=totals(subset);
  assert.equal(control('summary').name,'已导出 '+description);
  const csv=[columns,...subset].map(r=>r.join(',')+'\r\n').join('');
  assert.equal(readFileSync(file,'utf8'),csv);
  await filter('',totals(all).description);
  assert.deepEqual(values(items),all,'unexpected modification to another row');
  return {sku,qty,count,amount,file,editorTransition:change.verified===false};
}
