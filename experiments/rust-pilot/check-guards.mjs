import {checkReadOnly} from './read-only-cases.mjs';
// Probe only the private Rust surface built below. Its Chromium-style class
// tests our routing, not the compatibility of any particular browser.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {basename,join,dirname} from 'node:path';
import {copyFileSync,mkdirSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {laboratory,until,released} from './private-run.mjs';
import {pngRow} from './png-row.mjs';

const {dir,approved,exercise,here}=laboratory('guards');
const stress=process.argv[3]==='--frames';
assert.equal(process.argv.length,stress?5:3);
const count=stress?Number(process.argv[4]):4;
assert(Number.isSafeInteger(count)&&count>=1&&count<=400);
const lab=dirname(dir),exe=join(approved,'QC-'+basename(dir)+'.exe');
const local=join(lab,'toolchain/bin/rustc.exe'),gnu=join(lab,'toolchain/lib/rustlib/x86_64-pc-windows-gnu/bin');
const useLocal=existsSync(local);
execFileSync(useLocal?local:'rustc.exe',
  ['--edition=2021','-C','opt-level=s',...(useLocal?['-C','linker-flavor=ld.lld','-C','linker=rust-lld.exe']:[]),
   join(here,'accept-surface.rs'),'-o',exe],{windowsHide:true,timeout:60000,cwd:dir,env:useLocal
     ?{...process.env,PATH:[join(lab,'llvm-tools'),gnu,dirname(local),process.env.PATH].join(';')}:process.env});
const peer=join(approved,'other',basename(exe));
mkdirSync(dirname(peer));
copyFileSync(exe,peer);
const mode=join(approved,'surface.mode'),events=join(approved,'events.txt');
const receipts=()=>existsSync(events)?readFileSync(events,'utf8').trim().split(/\r?\n/):[];
function verifyFrame(png,pid,sequence){
    const colors=pngRow(png,384,192,80);
    assert(colors(64,[24,101,199]) && colors(192,[248,250,252]) && colors(320,[217,77,55]));
    const marker=pngRow(png,384,192,160);
    for(let i=0;i<32;i++)assert(marker(i*12+6,Array(3).fill((pid>>>i)&1?240:16)),'wrong process marker '+pid+' bit '+i);
    if(sequence!==undefined){
        const current=pngRow(png,384,192,120);
        for(let i=0;i<16;i++)assert(current(i*24+12,Array(3).fill((sequence>>>i)&1?240:16)),
            'stale frame '+sequence+' bit '+i);
    }
}
await exercise('',async({call,launch,checked,state,stop,secondClient})=>{
    const open=async kind=>{
        writeFileSync(mode,kind);
        const task=await launch(exe);
        const window=await until(async()=>{
            const list=await call('list_windows');
            return list.length===1 && list[0].enabled && list[0].pid===task.pid &&
                list[0].title==='QC Guard '+task.pid && list[0].window;
        });
        const inspect=async()=>{
            await checked(exe);
            return call('inspect_window',{window,refreshKnown:false});
        };
        const capture=async()=>{
            await checked(exe);
            const bytes=await call('desktop_screenshot',{window});
            try{verifyFrame(bytes,task.pid);}catch(err){
                if(Buffer.isBuffer(bytes))writeFileSync(join(dir,'unexpected.png'),bytes);
                throw err;
            }
            return bytes;
        };
        return {task,window,inspect,capture};
    };
    {
        const f=await open('frames');
        const log=join(approved,'draw.log'),out=join(dir,'captures.json');
        const initial=await f.inspect();
        assert.equal(initial.interaction.next,'observeOnly');
        const rows=[];
        console.log('Frame probe',count,'PID',f.task.pid);
        for(let i=1;i<=count;i++){
            const ready=join(approved,'frame-'+i+'.ready');
            writeFileSync(join(approved,'frame-'+i+'.request'),'',{flag:'wx'});
            await until(()=>existsSync(ready)&&Number(readFileSync(ready,'utf8'))===f.task.pid);
            await checked(exe);
            const start=Date.now();
            const bytes=await call('desktop_screenshot',{window:f.window});
            const end=Date.now();
            const tail=existsSync(log)?readFileSync(log,'utf8').trim().split(/\r?\n/).slice(-3):[];
            let error;
            try{verifyFrame(bytes,f.task.pid,i);}catch(e){
                error=e.message.slice(0,100);
                if(Buffer.isBuffer(bytes)&&rows.filter(r=>r.error).length<2)
                    writeFileSync(join(dir,'unexpected-'+i+'.png'),bytes);
            }
            if(!error&&i===1)assert.throws(()=>verifyFrame(bytes,f.task.pid,0),/stale frame/);
            rows.push({i,start,end,elapsed:end-start,tail,error});
        }
        writeFileSync(out,JSON.stringify(rows,null,2));
        const failed=rows.filter(r=>r.error);
        console.log('Incomplete frames',failed.length,failed.slice(0,2));
        await stop();
        assert.equal(failed.length,0);
        if(stress)return;
    }
    const a=await open('readonly');
    const page=await a.inspect();
    assert.deepEqual(page.interaction,{familyHint:'chromium',next:'observeOnly'});
    const first=await a.capture();
    assert.throws(()=>verifyFrame(first,a.task.pid^16));
    await checkReadOnly({call,window:a.window,x:64,y:80,inspect:a.inspect,capture:a.capture,
        check:()=>checked(exe),reason:/Chromium/,noInput:()=>assert.deepEqual(receipts(),[])});
    for(const path of [exe,peer]){
        const denied=await call('desktop_start',{mode:'app',path,workspace:a.task.workspace},true);
        assert(denied.uncertain && denied.error.includes('同名'),JSON.stringify(denied));
        const active=await checked(exe);
        assert.equal(active.pid,a.task.pid);
        assert.equal(active.companions,undefined);
    }
    await stop();
    assert.deepEqual(receipts(),[]);
    console.log('PASS read-only after inspection, screenshot and plan; same-name conflict left task intact');
    const b=await open('delayed');
    const info=await b.inspect();
    assert.equal(info.interaction.next,'inspectImage');
    await b.capture();
    const reply=await call('desktop_click',{window:b.window,x:64,y:80},true);
    assert(reply.uncertain,JSON.stringify(reply));
    const detail=JSON.parse(reply.error);
    assert(detail.dispatched && !detail.verified && detail.hint.includes('勿重复'),reply.error);
    const paused=await state();
    assert(!paused.ready && paused.paused);
    await wait(1250);
    const saved=()=>assert.deepEqual(receipts(),[b.task.pid+' down',b.task.pid+' commit']);
    saved();
    await stop();
    saved();
    const c=await open('readonly');
    assert.notEqual(c.task.workspace,b.task.workspace);
    await c.inspect();
    await c.capture();
    await stop();
    saved();
    console.log('PASS one commit before delayed reply, pause without retry, release and fresh workspace');
    const held=await open('readonly');
    const target=join(approved,'Submit-'+basename(dir)+'.exe');
    copyFileSync(exe,target);
    const prior=receipts();
    let committed;
    await secondClient(async client=>{
        writeFileSync(mode,'launcher');
        const launcher=await client.launch(target);
        const marker=join(approved,'launcher-'+launcher.pid+'.ready');
        await until(()=>existsSync(marker)&&Number(readFileSync(marker,'utf8'))===launcher.pid);
        const limits=readFileSync(join(approved,'desktop-'+launcher.pid+'.txt'),'utf8').split(' ').map(Number);
        assert.equal(limits[0]&0x46,0x46,'desktop and clipboard restrictions missing');
        assert.equal(limits[1],5,'creating another desktop must be denied');
        console.log('PASS private launcher retained desktop and clipboard limits, CreateDesktop denied',limits);
        assert.deepEqual(await client.call('list_windows'),[]);
        writeFileSync(join(approved,'exit-'+launcher.pid+'.request'),'',{flag:'wx'});
        await released(launcher.pid);
        const gone=await client.state();
        assert(gone.paused&&!gone.ready&&!gone.isolated&&!gone.workspace&&gone.pid===launcher.pid);
        assert.equal(gone.exitCode,0);
        assert((await client.call('list_windows',{},true)).uncertain);
        assert((await client.call('inspect_window',{window:held.window},true)).uncertain);
        assert.deepEqual(receipts(),prior);
        await client.stop();
        await held.inspect();
        await held.capture();
        console.log('PASS exited launcher paused without following another running instance');
        writeFileSync(mode,'delayed');
        const s=await client.launch(target);
        committed=s.pid;
        const window=await until(async()=>{
            const list=await client.call('list_windows');
            return list.length===1 && list[0].enabled && list[0].pid===s.pid &&
                list[0].title==='QC Guard '+s.pid && list[0].window;
        });
        await client.checked(target);
        const page=await client.call('inspect_window',{window,refreshKnown:false});
        assert.equal(page.interaction.next,'inspectImage');
        verifyFrame(await client.call('desktop_screenshot',{window}),s.pid);
        await client.checked(target);
        await client.disconnectAfterClick({window,x:64,y:80},()=>receipts().at(-1)===s.pid+' commit');
    });
    const once=()=>assert.deepEqual(receipts(),prior.concat(committed+' down',committed+' commit'));
    once();
    await held.inspect();
    await held.capture();
    await stop();
    const rebuilt=await open('readonly');
    await rebuilt.inspect();
    await rebuilt.capture();
    await stop();
    once();
    console.log('PASS both pipes closed after durable receipt, no replay or cross-session effects');
});
