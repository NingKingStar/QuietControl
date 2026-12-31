import {checkReadOnly} from './read-only-cases.mjs';
import assert from 'node:assert/strict';
import {cpSync,copyFileSync,readFileSync,existsSync} from 'node:fs';
import {join,basename} from 'node:path';
import {laboratory,until} from './private-run.mjs';
import {pngRow} from './png-row.mjs';

const {dir,approved,exercise}=laboratory('tkcanvas');
const pkg=join(dir,'..','qt-tools','dist','tk-canvas');
const exe=join(approved,'QC-'+basename(dir)+'.exe');
copyFileSync(join(pkg,'tk-canvas.exe'),exe);
cpSync(join(pkg,'_internal'),join(approved,'_internal'),{recursive:true});
const receipt=join(approved,'receipt.txt');
await exercise('',async({call,launch,checked,stop})=>{
    const s=await launch(exe);
    const window=await until(async()=>{
        const list=await call('list_windows');
        return list.length===1 && list[0].enabled && list[0].pid===s.pid &&
          list[0].title==='QC Canvas '+s.pid && list[0].window;
    });
    await checked(exe);
    const page=await call('inspect_window',{window,refreshKnown:false});
    assert(!page.items.some(i=>i.xy),'Expected a surface with no UIA actions');
    assert.deepEqual(page.interaction,{familyHint:'tk',next:'observeOnly'});
    async function image(left){
        await checked(exe);
        const png=await call('desktop_screenshot',{window});
        assert(Buffer.isBuffer(png),'No client image');
        const near=pngRow(png,480,300,150);
        assert(near(128,left) && near(240,[248,250,252]) && near(352,[217,77,55]),
            'Unexpected canvas layout or color');
    }
    const check=()=>checked(exe);
    await checkReadOnly({call,window,x:128,y:150,reason:/Tk/,check,
        capture:()=>image([24,101,199]),noInput:()=>assert(!existsSync(receipt)),
        inspect:async()=>{await check();return call('inspect_window',{window,refreshKnown:false});}});
    await image([24,101,199]);
    await stop();
    assert(!existsSync(receipt));
    console.log('PASS Tk Canvas: verified PNG, click, drag, type and plan refused before dispatch');
});
