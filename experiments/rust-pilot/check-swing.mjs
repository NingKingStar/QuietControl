import {checkReadOnly} from './read-only-cases.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, basename, resolve} from 'node:path';
import {laboratory, until} from './private-run.mjs';
import {pngRow} from './png-row.mjs';

const {here, dir, profile, approved, exercise}=laboratory('swing');
const tools=join(dir,'..','swing-tools');
const jdk=resolve(process.argv[3]||join(tools,'jdk-25.0.5.1+2'));
const name='QC-'+basename(dir);
const exe=join(approved,name,name+'.exe');
const app=join(approved,name);

function build(tool,...args) {
    const env={...process.env,JAVA_HOME:jdk,TEMP:profile,TMP:profile,USERPROFILE:profile,
        APPDATA:profile,LOCALAPPDATA:profile};
    for(const key of Object.keys(env)) {
        if(/^(_?JAVA_OPTIONS|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|CLASSPATH)$/i.test(key)) delete env[key];
    }
    execFileSync(join(jdk,'bin',tool+'.exe'),['-J-Duser.home='+profile,...args],
        {windowsHide:true,cwd:dir,env,timeout:90000,stdio:'inherit'});
}
mkdirSync(join(dir,'input'));
build('javac','-d','classes',join(here,'SwingForm.java'));
build('jar','--create','--file','input/SwingForm.jar','-C','classes','.');
build('jpackage','--type','app-image','--name',name,'--dest',approved,
    '--input','input','--main-jar','SwingForm.jar','--main-class','SwingForm',
    '--java-options','--enable-native-access=ALL-UNNAMED',
    '--java-options','-Duser.home=$APPDIR','--add-modules','java.desktop');
// Keep Swing in the original verified process and job. The default
// Windows jpackage launcher restarts itself inside a separate nested job.
const cfg=join(approved,name,'app',name+'.cfg');
const original=readFileSync(cfg,'utf8');
assert(original.includes('[Application]'));
writeFileSync(cfg,original.replace('[Application]','[Application]\nwin.norestart=true'));

function noInput(){
    for(const marker of ['gesture.txt','receipt.txt']){
        assert(!existsSync(join(app,marker)),marker+' unexpectedly written');
    }
}

async function checkWindow({call,launch,checked,stop},expectedClass){
    const s=await launch(exe);
    const ready=join(app,s.pid+'.ready');
    const window=await until(async()=>{
        const list=await call('list_windows');
        return list.length===1 && list[0].enabled && list[0].pid===s.pid &&
            list[0].title==='QC Swing '+s.pid && existsSync(ready) && list[0].window;
    });
    assert.equal(readFileSync(ready,'utf8'),expectedClass);
    await checked(exe);
    const page=await call('inspect_window',{window,refreshKnown:false});
    assert(!page.items.some(i=>i.xy),'Unexpected actionable UIA controls');
    assert.deepEqual(page.interaction,{familyHint:'awt',next:'observeOnly'});
    async function surface(){
        await checked(exe);
        const png=await call('desktop_screenshot',{window});
        assert(Buffer.isBuffer(png),'No Swing client image');
        const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
        assert(width>=240 && height>=150 && width*height<=4000000);
        const x=Math.round(width/4), y=Math.round(height/3);
        const near=pngRow(png,width,height,y);
        assert(near(x,[24,101,199]) && near(Math.round(width/2),[248,250,252]) && near(width-x,[217,77,55]),
            'Unexpected Swing layout or color');
        return {window,x,y};
    }
    const position=await surface();
    const check=()=>checked(exe);
    await checkReadOnly({call,...position,reason:/AWT/,check,noInput,
        capture:async()=>assert.deepEqual(await surface(),position),
        inspect:async()=>{await check();return call('inspect_window',{window,refreshKnown:false});}});
    await surface();
    await stop();
    noInput();
    console.log('PASS',expectedClass,'verified client PNG, refused input and plans without component or button events');
}

await exercise('',async context=>{
    await checkWindow(context,'SunAwtFrame');
    writeFileSync(join(app,'test-dialog'),'',{flag:'wx'});
    await checkWindow(context,'SunAwtDialog');
});
