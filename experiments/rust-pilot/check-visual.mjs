// Run with a freshly built project service and Rust visual-fixture.exe.
import assert from 'node:assert/strict';
import {copyFileSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
import {join,basename} from 'node:path';
import {laboratory,until} from './private-run.mjs';
import {pixels} from './png-row.mjs';
import {coverage} from './release-report.mjs';

const {dir,approved,exercise}=laboratory('visual');
const exe=join(approved,'QC-'+basename(dir)+'.exe');
copyFileSync(process.argv[3],exe);
await exercise('',async({call,launch,checked,stop})=>{
    const task=await launch(exe);
    const window=await until(async()=>{
        const list=await call('list_windows');
        return list.length===1&&list[0].enabled&&list[0].pid===task.pid&&
            list[0].title==='QC Visual '+task.pid&&list[0].window;
    });
    const inspect=async()=>{
        await checked(exe);
        const page=await call('inspect_window',{window,refreshKnown:false});
        assert(!page.relist&&page.view);
        assert(page.items.some(i=>String(i.state).includes('Row 000')),'missing native edit '+JSON.stringify(page).slice(0,360));
    };
    const image=async(stage,list=false,shade=0)=>{
        await checked(exe);
        const png=await call('desktop_screenshot',{window});
        assert(Buffer.isBuffer(png),'no PNG');
        const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
        assert(w>520&&h>350&&w*h<4000000);
        const at=pixels(png,w,h);
        const rgb=(x,y)=>[...at(x,y).subarray(0,3)];
        assert.deepEqual(rgb(65,55),stage===0?[32,64,224]:[32,176,64]);
        assert.deepEqual(rgb(220,55),[240,144,32]);
        assert.deepEqual(rgb(375,55),stage===2?[32,176,64]:[192,32,32]);
        assert.deepEqual(rgb(130,361),[shade,48,144]);
        assert.deepEqual(rgb(130,421),[shade+165,48,144]);
        const ink=[];
        for(let y=125;y<330;y+=2)for(let x=list?325:25;x<(list?497:275);x+=2)ink.push(at(x,y)[0]);
        assert(ink.some(i=>i<60)&&ink.some(i=>i>220),'native edit not visible');
        return Buffer.from(ink);
    };
    const scroll=(args={},fail=false)=>call('desktop_scroll',{window,x:95,y:185,direction:'down',...args},fail);
    const reject=async args=>{
        const r=await scroll(args,true);
        assert(r.uncertain);
        const err=JSON.parse(r.error);
        assert.equal(err.dispatched,false);
        assert.equal(err.phase,'preflight');
    };
    await inspect();
    await reject({});
    await image(0);
    assert((await call('desktop_click',{window,x:65,y:55})).dispatched);
    await image(1);
    assert((await call('desktop_drag',{window,x:220,y:55,endX:375,endY:55})).dispatched);
    await image(2);
    console.log('PASS click and drag confirmed by client pixels');
    for(const args of [{direction:'left'},{x:65,y:55},{y:30000},{delta:999}]){
        await reject(args);
        await image(2);
    }
    for(const [kind,x] of [['edit',95],['list',360]]){
        const list=kind==='list';
        const top=await scroll({x,direction:'up'});
        assert(top.verified&&top.atEdge&&!top.dispatched&&top.before===top.after);
        const original=await image(2,list);
        const down=await scroll({x});
        assert(down.dispatched&&down.verified&&down.after>down.before);
        const stale=await scroll({x},true);
        assert(stale.uncertain&&stale.error.includes('desktop_screenshot'));
        assert(!original.equals(await image(2,list)),'pixels did not scroll');
        const up=await scroll({x,direction:'up'});
        assert(up.dispatched&&up.verified&&up.after===down.before&&up.atEdge);
        assert(original.equals(await image(2,list)),'top pixels did not return');
        console.log('PASS',kind,'scroll, bounds, proof and stale image',down.before,down.after,up.after);
    }
    const custom={x:130,y:391,area:[20,360,460,64]};
    await reject({...custom,area:[20,360,460,63]});
    await image(2);
    await reject({...custom,x:95,y:185,area:[50,160,120,90]});
    await image(2);
    await reject({x:65,y:55,area:[25,25,100,64]});
    await image(2);
    for(const [direction,shade] of [['down',33],['up',0]]){
        const r=await scroll({...custom,direction});
        assert.deepEqual(r,{direction,distancePx:12,dispatched:true,verified:true,proof:'pixels'});
        await image(2,false,shade);
    }
    const edge=await scroll({...custom,direction:'up'},true);
    assert(edge.uncertain);
    const stopped=JSON.parse(edge.error);
    assert(stopped.dispatched&&!stopped.verified&&stopped.phase==='readback');
    console.log('PASS custom area, directional pixels, no mistaken success on unchanged image');
    const prior=await image(2);
    writeFileSync(join(approved,'scroll.signal'),'',{flag:'wx'});
    await until(()=>existsSync(join(approved,'scrolled.ack')),2000);
    const changed=await scroll({},true);
    assert(changed.uncertain);
    const rejection=JSON.parse(changed.error);
    assert(!rejection.dispatched&&rejection.phase==='preflight');
    assert.match(rejection.readbackError,/与截图不一致/);
    assert(!prior.equals(await image(2)));
    console.log('PASS independent edit change expired the screenshot before delivery');
    await stop();
});
const reason=coverage(JSON.parse(readFileSync(join(dir,'focus.json'),'utf8')));
if(reason)console.log('FOCUS_INCOMPLETE:',reason);
if(process.argv.includes('--strict-focus'))assert(!reason,reason);
