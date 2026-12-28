import assert from 'node:assert/strict';
import {cpSync,copyFileSync,readFileSync,existsSync,writeFileSync} from 'node:fs';
import {join,basename} from 'node:path';
import {laboratory,until} from './private-run.mjs';
import {pngRow} from './png-row.mjs';
const {dir,approved,exercise}=laboratory('qtform');
const pkg=join(dir,'..','qt-tools','dist','qt-form');
const exe=join(approved,'QC-'+basename(dir)+'.exe');
copyFileSync(join(pkg,'qt-form.exe'),exe);
cpSync(join(pkg,'_internal'),join(approved,'_internal'),{recursive:true});
const receipt=join(approved,'receipt.txt');
const rows=()=>existsSync(receipt)?readFileSync(receipt,'utf8').trim().split(/\r?\n/):[];
await exercise('',async({call,launch,checked,stop})=>{
    const s=await launch(exe);
    const window=await until(async()=>{
        const list=await call('list_windows');
        return list.length===1 && list[0].enabled && list[0].pid===s.pid &&
          list[0].title==='QC Qt '+s.pid && list[0].window;
    });
    async function inspect(){
        await checked(exe);
        const page=await call('inspect_window',{window,refreshKnown:false});
        assert(!JSON.stringify(page).includes('DO_NOT_EXPOSE'));
        return page.items;
    }
    const one=(page,name)=>{
        const choices=page.filter(i=>i.name===name && i.xy);
        assert.equal(choices.length,1,name);
        return choices[0];
    };
    const first=await inspect();
    assert(first.some(i=>i.name==='Fixture identity'));
    assert(!first.some(i=>i.name==='Secure'));
    assert.equal(one(first,'订单备注').id,one(first,'收件地址').id);
    const png=await call('desktop_screenshot',{window});
    assert(Buffer.isBuffer(png) && png.subarray(1,4).toString()==='PNG');
    const click=async item=>{
        await checked(exe);
        const [x,y]=item.xy;
        return call('desktop_click',{window,x,y},true);
    };
    async function reject(item){
        const reply=await click(item);
        assert(reply.uncertain,JSON.stringify(reply));
        const detail=JSON.parse(reply.error);
        assert.equal(detail.phase,'preflight');
        assert.equal(detail.dispatched,false);
        assert.deepEqual(rows(),[]);
    }
    await reject((await inspect()).find(i=>i.name==='重复项' && i.xy));
    await reject(one(await inspect(),'停用同名项'));
    const stale=one(await inspect(),'临时选项');
    writeFileSync(join(approved,'replace.signal'),'',{flag:'wx'});
    await until(()=>existsSync(join(approved,'replaced.signal')));
    await reject(stale);
    console.log('PASS Qt duplicate, disabled peer, replaced target, protected field and on-demand PNG');
    const expected=[];
    await checked(exe);
    const planPage=await call('inspect_window',{window,refreshKnown:false});
    assert.deepEqual(planPage.interaction,{familyHint:'qt',next:'controls'});
    const steps=[['订单备注','初稿'],['收件地址','待确认']].map(([name,text])=>{
        const [x,y]=one(planPage.items,name).xy;
        return {action:'type',text,x,y};
    });
    const plan=await call('desktop_plan',{window,view:planPage.view,steps,readback:true,resultsOnly:true});
    assert(plan.ok && plan.completed===2 && plan.attempted===2,JSON.stringify(plan));
    assert.equal(plan.page.partial,true);
    const fields=plan.page.rows.map(row=>Object.fromEntries(plan.page.columns.map((k,i)=>[k,row[i]])));
    assert.equal(fields.length,2);
    assert.equal(one(fields,'订单备注').state,'初稿');
    assert.equal(one(fields,'收件地址').state,'待确认');
    expected.push('edit:初稿','address:待确认');
    async function write(name,text,tag){
        const [x,y]=one(await inspect(),name).xy;
        const reply=await call('desktop_type',{window,x,y,text},true);
        assert(reply.dispatched,JSON.stringify(reply));
        assert.equal(one(await inspect(),name).state,text);
        expected.push(tag+text);
    }
    await write('订单备注','中文 Qt 订单 42','edit:');
    await write('收件地址','上海 A-18','address:');
    for(const [name,state,line] of [
        ['保留副本','ToggleState_On','copy:True'],
        ['标准配送','ToggleState_On','delivery'],
        ['南仓','selected','selected:南仓'],
    ]){
        const target=one(await inspect(),name);
        assert.notEqual(target.state,state);
        const reply=await click(target);
        assert(reply.dispatched,JSON.stringify(reply));
        await until(async()=>one(await inspect(),name).state===state);
        expected.push(line);
    }
    const submit=await click(one(await inspect(),'提交订单'));
    assert(submit.dispatched,JSON.stringify(submit));
    await until(()=>rows().some(s=>s.startsWith('sent:')));
    expected.push('sent:中文 Qt 订单 42|上海 A-18|True|True|南仓');
    const after=await until(async()=>{
        const page=await inspect();
        return !page.some(i=>i.name==='提交订单' && i.xy) && page;
    });
    // Qt scales this surface with the screen DPI. Verify both colored
    // regions and the gap at the actual client resolution before acting.
    async function surface(color){
        await checked(exe);
        const image=await call('desktop_screenshot',{window});
        assert(Buffer.isBuffer(image),'No Qt client image');
        const width=image.readUInt32BE(16),height=image.readUInt32BE(20);
        assert(width>=240 && height>=230 && width*height<=4000000);
        const y=Math.floor(height/2);
        const near=pngRow(image,width,height,y);
        const x=Math.round(width*128/480);
        assert(near(x,color) && near(Math.floor(width/2),[248,250,252]) && near(width-x,[217,77,55]));
        return {window,x,y};
    }
    const position=await surface([24,101,199]);
    assert(!after.some(i=>i.xy && i.xy[0]===position.x && i.xy[1]===position.y));
    await checked(exe);
    const result=await call('desktop_click',position,true);
    assert(result.dispatched,JSON.stringify(result));
    await until(()=>rows().length>expected.length);
    expected.push('left');
    await surface([28,153,96]);
    await stop();
    assert.deepEqual(rows(),expected);
    console.log('PASS Qt distinct inputs, checkbox, radio, selection without activation, one confirmed submission');
    console.log('PASS Qt custom surface: before/after pixels and one independent receipt');
});
