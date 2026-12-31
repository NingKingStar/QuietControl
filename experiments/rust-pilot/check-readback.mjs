// Same private form, same input and visible controls. Keep complete discovery
// and the optional compact response in separate timing and coverage groups.
import assert from 'node:assert/strict';
import {basename,join} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
import {laboratory,until} from './private-run.mjs';
import {roundText,verifyProjectImage} from './form-image.mjs';
import {persist} from './release-report.mjs';
import {percentile} from './endurance-metrics.mjs';

const pairs=Number(process.argv[3]??12);
assert(process.argv.length<=4 && Number.isSafeInteger(pairs)&&pairs>=4&&pairs<=80);
const {here,dir,approved,compile,exercise,run,digest}=laboratory('readback');
const exe=join(approved,'Readback-'+basename(dir)+'.exe');
compile(exe,'winexe',['/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'],join(here,'ProjectForm.cs'));
function items(page){
    if(page.items)return page.items;
    assert.deepEqual(page.columns,['name','kind','state','id','xy']);
    return page.rows.map(row=>Object.fromEntries(page.columns.map((k,i)=>[k,row[i]])));
}
function field(page,id){
    const matches=items(page).filter(item=>item.id===id);
    assert.equal(matches.length,1,'expected a unique '+id);
    return matches[0];
}
function point(page,id){
    const [x,y]=field(page,id).xy;
    assert(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&x<600&&y>=0&&y<240);
    return {x,y};
}
const values={combined:[],separate:[]};
const result={engine:digest(run),pairs,verified:0,known:0,complete:0,layoutChanges:0};
const save=()=>persist(join(dir,'readback.json'),result);
save();
await exercise('',async({call,checked,launch,stop,cycle,metrics})=>{
    const s=await launch(exe);
    const window=await until(async()=>{
        const list=await call('list_windows');
        return list.length===1 && list[0].enabled && list[0].pid===s.pid &&
            list[0].title==='ProjectForm '+s.pid && list[0].window;
    });
    const file=join(approved,'confirmed-'+s.pid+'.txt');
    assert(!existsSync(file));
    async function full(phase){
        await checked(exe);
        const p=await call('inspect_window',{window,refreshKnown:false},false,phase);
        assert(!p.partial&&!p.nextOffset&&!p.scope&&p.view);
        assert.equal(field(p,'image').name,exe);
        return p;
    }
    let current=await full('initial'),round=0;
    assert(!field(current,'entry').state);
    for(let i=0;i<pairs;i++){
        for(const mode of i%2?['combined','separate']:['separate','combined']){
            const text=roundText(++round);
            cycle(round);
            const args={window,...point(current,'entry'),text,readback:mode==='combined'};
            await checked(exe);
            const start=performance.now(),before=metrics();
            const typed=await call('desktop_type',args,false,mode);
            assert(typed.dispatched);
            const checkedPage=mode==='combined'?typed.page:await full('separate-read');
            const ms=+(performance.now()-start).toFixed(2);
            const bytes=metrics().bytes-before.bytes;
            assert.equal(field(checkedPage,'entry').state,text);
            assert.equal(field(checkedPage,'image').name,exe);
            if(mode==='combined'){
                if(checkedPage.scope==='known'){
                    assert(checkedPage.partial);
                    result.known++;
                }else{
                    assert(!checkedPage.partial&&!checkedPage.scope);
                    result.complete++;
                }
            }else assert.equal(typed.page,null);
            values[mode].push({ms,bytes});
            // Complete out-of-band rediscovery is deliberately outside the timing.
            current=await full('verify-complete');
            assert.deepEqual(items(checkedPage),items(current));
            result.verified++;
        }
    }
    for(const [mode,samples] of Object.entries(values)){
        const ms=samples.map(r=>r.ms);
        result[mode]={n:samples.length,p50:percentile(ms,.5),p95:percentile(ms,.95),
            medianBytes:percentile(samples.map(r=>r.bytes),.5)};
    }
    assert.equal(result.known+result.complete,pairs);
    assert(result.known>0,'expected at least one known-control readback');
    assert.equal(result.verified,2*pairs);
    save();
    console.log('Verified equal responses',JSON.stringify(result));
    const stable=roundText(round);
    const oldView=current.view,oldPoint=point(current,'entry');
    for(const present of [true,false,true]){
        await checked(exe);
        const changed=await call('desktop_click',{window,...point(current,'toggle'),readback:true},false,'layout');
        assert(changed.dispatched&&!changed.page.partial&&!changed.page.scope);
        assert.equal(field(changed.page,'status').name,present?'Ready':'Draft');
        assert.equal(items(changed.page).some(i=>i.id==='save'),present);
        current=await full('verify-layout');
        assert.deepEqual(items(changed.page),items(current));
        assert.equal(field(current,'entry').state,stable);
        result.layoutChanges++;
    }
    await checked(exe);
    const rejection=await call('desktop_plan',{window,view:oldView,
        steps:[{action:'type',...oldPoint,text:'must not be written'}]},true,'stale-view');
    assert(rejection.uncertain);
    current=await full('after-stale');
    assert.equal(field(current,'entry').state,stable);
    assert(!existsSync(file));
    await checked(exe);
    verifyProjectImage(await call('desktop_screenshot',{window}),round,current.clientSize);
    current=await full('after-image');
    const submitted=await call('desktop_plan',{window,view:current.view,readback:true,
        steps:[{action:'click',...point(current,'save'),expectName:'Saved'}]},false,'save');
    assert(submitted.ok&&submitted.attempted===1&&submitted.completed===1);
    assert.equal(field(submitted.page,'status').name,'Saved');
    assert.equal(field(await full('saved'),'entry').state,stable);
    assert.equal(readFileSync(file,'utf8'),stable);
    await stop();
    assert.equal(readFileSync(file,'utf8'),stable);
    assert.equal(digest(run),result.engine);
    Object.assign(result,{staleRejected:true,receipt:true,stopped:true});
    save();
    console.log('PASS three layout changes, stale view rejected, one verified UTF-8 save');
},{timeoutSeconds:Math.max(300,pairs*20)});
