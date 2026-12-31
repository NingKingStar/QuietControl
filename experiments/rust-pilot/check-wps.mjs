// Only after the user has selected WPS and closed all WPS processes.
// Uses a signed local test copy, an isolated job and a fresh test profile.
// Never captures a window without the generated document's unique name.
import assert from 'node:assert/strict';
import {basename,join,dirname} from 'node:path';
import {existsSync,readFileSync,writeFileSync,copyFileSync,realpathSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {laboratory,until} from './private-run.mjs';
import {pixels} from './png-row.mjs';
import {coverage} from './release-report.mjs';

const modes=process.argv.slice(4);
assert(modes.length>0&&new Set(modes).size===modes.length&&modes.every(m=>['writer','sheet'].includes(m)));
const {dir,approved,exercise,here,digest}=laboratory('wpsprobe');
const base=join(process.env.LOCALAPPDATA,'Kingsoft','WPS Office','12.1.0.29690','office6');
const office=join(approved,'office6');
const exe=join(approved,'QC-'+basename(dir)+'.exe');
const launcher=realpathSync(process.argv[3]);
assert(launcher.startsWith(dirname(dir)+'\\')&&basename(launcher)==='wps-fixture.exe');
copyFileSync(launcher,exe);
const opts={windowsHide:true,timeout:30000,encoding:'utf8',env:{...process.env,QC_SRC:base,QC_DST:office}};
for(const k in opts.env)if(k.toLowerCase()==='psmodulepath')delete opts.env[k];
const ps=script=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';"+script],opts).trim();
const idle=()=>assert.equal(ps("(@(Get-Process -Name wps,et,wpp,wpsoffice,wpscloudsvr,wpscenter,wpspdf,wpslingxi,wpscloudlaunch -ErrorAction SilentlyContinue)).Count"),"0","existing WPS process, stop");
idle();
assert.equal(realpathSync(base),base);
const hashes={'wps.exe':'889010A92DDF70725910861C8EC41DFE9739ADB1000F612E4F967680A90F5B08',
'et.exe':'69D8408682B27450BA2D582B9653C284821850431D432B2B1F6C474B4003C423'};
for(const [leaf,hash] of Object.entries(hashes))assert.equal(digest(join(base,leaf)),hash);
ps(String.raw`
if(Get-ChildItem $env:QC_SRC -Force -Attributes ReparsePoint -Recurse){throw 'links'}
if(Get-ChildItem "$env:QC_SRC\startup","$env:QC_SRC\XLSTART" -Force -Recurse){throw 'startup content'}
foreach($name in 'wps.exe','et.exe'){
  $sig=Get-AuthenticodeSignature -LiteralPath (Join-Path $env:QC_SRC $name)
  if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike '*Kingsoft Office Software*'){throw 'signer'}
}
`);
try{execFileSync('robocopy.exe',[base,office,'/E','/XJ','/R:0','/W:0','/NFL','/NDL','/NJH','/NJS','/NP'],{...opts,timeout:100000});}
catch(e){if(e.status!==1)throw e;}
for(const [leaf,hash] of Object.entries(hashes))assert.equal(digest(join(office,leaf)),hash);
execFileSync('python',[join(here,'wps-samples.py'),approved],opts);
const tag='QC-'+basename(dir);
const known=[[24,101,199],[217,77,55],[28,153,96],[101,65,173]];
function sample(png,mode){
    const palette=mode==='writer'?[[0,0,255],[255,0,0],[0,255,0],[255,0,255]]:known;
    let left=Infinity,right=0;
    assert(Buffer.isBuffer(png),'no WPS PNG');
    const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
    assert(w*h<=4000000&&w>350&&h>250);
    const cols=new Uint32Array(w);
    const at=pixels(png,w,h);
    const marks=known.map(()=>0);
    for(let y=0;y<h;y+=4)for(let x=0;x<w;x+=4){
        const p=at(x,y);
        const which=palette.findIndex(c=>c.every((v,k)=>Math.abs(v-p[k])<5));
        if(which>=0){marks[which]++;if(y>h/3&&y<h*0.72){cols[x]++;left=Math.min(x,left);right=Math.max(x,right);}}
    }
    const band=Array.from({length:Math.floor(w/50)},(_,i)=>Math.max(...cols.subarray(i*50,i*50+50)));
    return {w,h,marks,left,right,band,at};
}
for(const mode of modes){
    const doc=join(approved,tag+(mode==='writer'?'.rtf':'.xlsx'));
    const sha=digest(doc);
    writeFileSync(join(approved,'sample.mode'),mode);
    idle();
    try{await exercise('',async({launch,checked,call,stop,verify,status})=>{
        const task=await launch(exe);
        const record=join(approved,mode+'.pid');
        await until(()=>existsSync(record)&&readFileSync(record,'ascii').trim());
        const child=Number(readFileSync(record,'ascii').split('\n')[0]);
        assert(Number.isSafeInteger(child)&&child>0);
        console.log(mode,'supervisor',task.pid,'child',child);
        const seen=new Set();
        const start=Date.now();
        let target;
        while(Date.now()-start<16000){
            await checked(exe);
            const windows=await call('list_windows');
            const summary=windows.map(w=>[w.pid,w.enabled,w.title.includes(tag),w.title.includes('WPS')]);
            const key=JSON.stringify(summary);
            if(!seen.has(key)){console.log('window flags',key);seen.add(key);}
            const matches=windows.filter(w=>w.enabled&&w.title.includes(tag));
            if(matches.length===1&&windows.filter(w=>w.enabled).length===1){
                target=matches[0];break;
            }
            await wait(220);
        }
        console.log('launch result',readFileSync(record,'ascii').trim());
        assert(target,'no unique enabled WPS document');
        const pid=target.pid;
        assert.equal(pid,child,'unexpected WPS process handoff');
        assert(Number.isSafeInteger(pid)&&pid>0&&pid!==task.pid);
        const file=ps('(Get-Process -Id '+pid+').Path');
        assert(file.startsWith(office+'\\')&&hashes[basename(file).toLowerCase()]===digest(file),'wrong WPS image');
        verify([pid],{distinctStarts:true});await status();
        const window=target.window;
        await checked(exe);
        const page=await call('inspect_window',{window,refreshKnown:false});
        assert(!page.relist&&page.view);
        console.log('inspect',page.interaction,page.items.length);
        await wait(2600);
        const img=await until(async()=>{
            await wait(550);
            await checked(exe);
            const png=await call('desktop_screenshot',{window});
            const frame=sample(png,mode);
            console.log('frame',frame.w,frame.h,frame.marks,frame.left,frame.right,frame.band.map(n=>n>20?'#':'.').join(''));
            return frame.marks.every(n=>n>50)&&frame;
        },3500);
        assert(img);
        const x=img.left+(mode==='sheet'?128:250),y=Math.floor(img.h/2);
        const area=[x-110,y-160,270,320];
        assert(x+160<img.right&&y>300&&img.band[Math.floor(x/50)]>20);
        // Separate from the Rust row sampler. Compare the full RGB strip
        // across the actual overlap, excluding the selection/caret at A1.
        const region=frame=>{
            const out=Buffer.alloc(270*320*3);
            let offset=0;
            for(let i=area[1];i<area[1]+320;i++)for(let j=area[0];j<area[0]+270;j++){
                const p=frame.at(j,i);
                out[offset++]=p[0];out[offset++]=p[1];out[offset++]=p[2];
            }
            return out;
        };
        const fresh=async()=>{
            await checked(exe);
            const frame=sample(await call('desktop_screenshot',{window}),mode);
            assert(frame.marks.every(n=>n>50));
            return region(frame);
        };
        const stable=async initial=>{
            let prior=initial;
            return until(async()=>{
                const next=await fresh();
                const same=prior.equals(next);
                prior=next;
                return same&&next;
            },3500);
        };
        let prior=await stable(region(img));
        const original=prior;
        for(const direction of ['down','up']){
            const response=await call('desktop_scroll',{window,x,y,direction,area},true);
            console.log('wheel',response);
            const after=await stable(await fresh());
            assert(response.verified&&response.dispatched&&response.proof==='pixels'&&response.direction===direction);
            const [a,b]=direction==='down'?[prior,after]:[after,prior];
            const skip=response.distancePx*270*3;
            assert(skip>0&&skip<=a.length/2&&!prior.equals(after));
            const overlap=a.subarray(skip);
            const changes=overlap.reduce((n,v,i)=>n+Number(v!==b[i]),0);
            console.log('RGB overlap changed bytes',changes,'of',overlap.length);
            // A grid border can be redrawn after a scroll. Compare full rows
            // at the independently reported displacement, not just 24 samples.
            const stride=270*3;
            const matches=[];
            for(let offset=0;offset<overlap.length;offset+=stride){
                if(overlap.subarray(offset,offset+stride).equals(b.subarray(offset,offset+stride)))matches.push(offset/stride);
            }
            assert(!a.equals(b));
            console.log('exact RGB rows',matches.length,'of',overlap.length/stride);
            assert(matches.length>=0.95*overlap.length/stride,'RGB overlap mismatch');
            prior=after;
        }
        assert(prior.equals(original),'did not return to the initial document area');
        await stop();
        console.log('PASS',mode,'verified application, document and rendered content');
    });
    }
    catch(e){console.error(mode,e.message);process.exitCode=1;}
    const report=join(dir,'focus.json');
    if(existsSync(report)){
        const reason=coverage(JSON.parse(readFileSync(report,'utf8')));
        if(reason)console.log('FOCUS_INCOMPLETE:',reason);
        copyFileSync(report,join(dir,mode+'-focus.json'));
    }
    assert.equal(digest(doc),sha);
    idle();
    if(process.exitCode)break;
}
