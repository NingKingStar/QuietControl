// Second argument is the PyInstaller output directory for qt-scroll.py.
import assert from 'node:assert/strict';
import {cpSync,copyFileSync,readFileSync,existsSync,realpathSync} from 'node:fs';
import {join,basename,dirname} from 'node:path';
import {laboratory,until} from './private-run.mjs';
import {pixels} from './png-row.mjs';

const {dir,approved,exercise}=laboratory('qtscroll');
const pkg=realpathSync(process.argv[3]);
assert(pkg.startsWith(dirname(dir)+'\\')&&basename(pkg)==='qt-scroll');
const exe=join(approved,'QC-'+basename(dir)+'.exe');
copyFileSync(join(pkg,'qt-scroll.exe'),exe);
cpSync(join(pkg,'_internal'),join(approved,'_internal'),{recursive:true});
const receipt=join(approved,'wheel.txt');
const rows=()=>existsSync(receipt)?readFileSync(receipt,'utf8').trim().split(/\r?\n/).map(Number):[];
await exercise('',async({call,launch,checked,stop})=>{
    const task=await launch(exe);
    const window=await until(async()=>{
        const list=await call('list_windows');
        return list.length===1&&list[0].enabled&&list[0].pid===task.pid&&
            list[0].title==='QC Scroll '+task.pid&&list[0].window;
    });
    await checked(exe);
    const page=await call('inspect_window',{window,refreshKnown:false});
    assert(page.view&&!page.relist&&page.interaction.familyHint==='qt');
    const area=[20,12,328,400];
    async function image(){
        await checked(exe);
        const png=await call('desktop_screenshot',{window});
        assert(Buffer.isBuffer(png),'no client pixels');
        const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
        assert(w>370&&h>420&&w*h<4000000);
        const at=pixels(png,w,h);
        const colors=Array.from({length:400},(_,i)=>at(330,i+12)[0]);
        assert(new Set(colors).size>=12,'no painted item rows');
        return colors;
    }
    const initial=await image();
    assert.deepEqual(rows(),[]);
    let prior=initial;
    for(const direction of ['down','up']){
        const r=await call('desktop_scroll',{window,x:180,y:190,direction,area});
        assert(r.dispatched&&r.verified&&r.proof==='pixels'&&r.direction===direction);
        const post=await image();
        const dy=r.distancePx;
        const [a,b]=direction==='down'?[prior,post]:[post,prior];
        assert.deepEqual(a.slice(dy),b.slice(0,-dy));
        assert.notDeepEqual(prior,post);
        prior=post;
        console.log('PASS Qt',direction,dy,'pixels',rows().at(-1));
    }
    assert.deepEqual(prior,initial);
    const values=rows();
    assert(values.some(n=>n>0)&&values.at(-1)===0);
    await stop();
});
