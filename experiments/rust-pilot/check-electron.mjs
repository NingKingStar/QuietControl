// A minimal offline Electron fixture. It never searches for or launches an
// installed desktop client. Do not disable Chromium sandbox or job limits.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {basename,join,dirname} from 'node:path';
import {copyFileSync,mkdirSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {laboratory,until,released} from './private-run.mjs';
import {pngRow} from './png-row.mjs';
import {checkReadOnly} from './read-only-cases.mjs';

const {dir,profile,approved,here,exercise,digest}=laboratory('electron');
const software=process.argv[3]==='software';
assert(process.argv.length===3||software&&process.argv.length===4);
const zip=join(dirname(dir),'electron-tools','electron-v38.8.6-win32-x64.zip');
assert.equal(digest(zip),'366AE2B4AA9E6BC89B98C8B5831D46303E45CD49B2970C2B3921DE5F2FCFC2E1');
execFileSync(join(process.env.SystemRoot,'System32','tar.exe'),['-xf',zip,'-C',approved],
    {windowsHide:true,timeout:70000,cwd:dir});
const target=join(approved,'Sample-'+basename(dir)+'.exe');
copyFileSync(join(approved,'electron.exe'),target);
const app=join(approved,'resources','app');
mkdirSync(app);
writeFileSync(join(app,'package.json'),JSON.stringify({name:'quiet-fixture',version:'1.0.0',main:'main.cjs'}),{flag:'wx'});
copyFileSync(join(here,'electron-fixture.cjs'),join(app,'main.cjs'));
if(software)writeFileSync(join(approved,'software.mode'),'',{flag:'wx'});
writeFileSync(join(approved,'fixture.ready'),'',{flag:'wx'});
function noInput(){
    const events=join(approved,'events.txt');
    if(existsSync(events))assert.fail(readFileSync(events,'utf8').slice(0,180));
}
function file(name){return join(approved,name+'.ready');}
await exercise('',async({call,launch,checked,verify,stop,status})=>{
    const s=await launch(target);
    const ids=new Set([s.pid]);
    const check=()=>checked(target);
    let window;
    async function ready(phase){
        await until(()=>{noInput();return existsSync(file(phase))&&readFileSync(file(phase)).length>0;},16000);
        const data=JSON.parse(readFileSync(file(phase),'utf8'));
        assert.equal(data.pid,s.pid);
        assert.equal(data.name,'QC Electron '+s.pid);
        assert.equal(data.phase,phase);
        assert.equal(data.userData,join(profile,'electron-userData'));
        assert.deepEqual(data.box,[480,260]);
        assert(data.renderer>0&&data.renderer!==s.pid);
        assert(data.processList.some(p=>p.pid===s.pid&&p.type==='Browser'));
        assert(data.processList.some(p=>p.pid===data.renderer&&p.type==='Tab'));
        for(const {pid} of data.processList)if(!ids.has(pid)){
            verify([pid],{distinctStarts:true});ids.add(pid);
        }
        await status();
        await check();
        const current=await until(async()=>{
            const list=await call('list_windows');
            const matches=list.filter(w=>w.pid===s.pid && w.title===data.name && w.enabled);
            if(matches.length===1&&list.filter(w=>w.enabled).length===1)return matches[0].window;
        });
        window=current;
        console.log('Verified',phase,s.pid,'renderer',data.renderer,'tracked Electron processes',ids.size);
    }
    const inspect=async()=>{
        await check();
        const page=await call('inspect_window',{window,refreshKnown:false});
        assert.equal(page.interaction.familyHint,'chromium');
        assert.equal(page.interaction.next,'observeOnly',JSON.stringify(page.interaction));
        return page;
    };
    let flipped=false;
    const capture=async()=>{
        await check();
        const bytes=await call('desktop_screenshot',{window});
        assert(Buffer.isBuffer(bytes),'no Electron client image');
        const near=pngRow(bytes,480,260,120),blue=[24,101,199],red=[217,77,55];
        if(!near(80,flipped?red:blue)||!near(400,flipped?blue:red)){
            writeFileSync(join(dir,'unexpected.png'),bytes);
            assert.fail('incorrect Electron repaint');
        }
    };
    await ready('initial');
    await inspect();
    await capture();
    writeFileSync(join(approved,'flip.request'),'',{flag:'wx'});
    await ready('flipped');
    flipped=true;
    await inspect();
    await capture();
    await checkReadOnly({call,window,x:80,y:120,inspect,capture,check,reason:/Chromium/,noInput});
    writeFileSync(join(approved,'finish.request'),'',{flag:'wx'});
    await until(()=>existsSync(file('finish')));
    await wait(120);
    noInput();
    await stop();
    await Promise.all([...ids].map(released));
    noInput();
    console.log('PASS Electron 38.8.6',software?'software':'default','two repaints, zero input, process cleanup');
});
