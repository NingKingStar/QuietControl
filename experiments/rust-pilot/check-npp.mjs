// Local, plugin-free copy of the signed x64 Notepad++ portable release.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join,basename} from 'node:path';
import {writeFileSync,readFileSync} from 'node:fs';
import {laboratory,until} from './private-run.mjs';
import {pixels,pngRow} from './png-row.mjs';
const mode=process.argv[3]||'gdi';
assert(['default','gdi','scroll'].includes(mode));
const {dir,approved,exercise,digest}=laboratory('notepadplus');
const zip=join(dir,'..','npp-tools','npp.zip');
assert.equal(digest(zip),'CBCEFA34677E10FE6DD19802F7D6B3B9860CD6DE62AFEAAE7680E09C51B47779');
execFileSync(join(process.env.SystemRoot,'System32/tar.exe'),['-xf',zip,'notepad++.exe','langs.model.xml','stylers.model.xml','doLocalConf.xml','disableNppAutoUpdate.xml'],
  {cwd:approved,windowsHide:true,timeout:15000});
const exe=join(approved,'notepad++.exe');
const env={...process.env};
for(const k in env)if(k.toLowerCase()==='psmodulepath')delete env[k];
const opts={cwd:dir,windowsHide:true,timeout:20000,env};
execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
  "$ErrorActionPreference='Stop';if ((Get-AuthenticodeSignature -LiteralPath '.\\project\\notepad++.exe').Status -ne 'Valid') {throw 'publisher'}"],opts);
const unique=basename(dir);
const renderer=mode!=='default'?'<GUIConfig name="MISC" writeTechnologyEngine="0"/>':'';
writeFileSync(join(approved,'config.xml'),'<NotepadPlus><GUIConfigs>'+renderer+'<GUIConfig name="multiInst" setting="2"/><GUIConfig name="RememberLastSession">yes</GUIConfig><GUIConfig name="AppPosition" x="30" y="30" width="860" height="580" isMaximized="no"/></GUIConfigs></NotepadPlus>',{flag:'wx'});
const xml=s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;');
const docs=['alpha','beta'].map(k=>join(approved,unique+'-'+k+'.txt'));
const bodies=['QuietControl fixture: '+ 'MMMMMMMMMMMMMMMMMMMMMMMMMMMMMM','B'];
if(mode==='scroll')bodies[0]+='\r\n'+Array.from({length:160},(_,i)=>'Row '+i+'  '+'W'.repeat(7+(i*11)%42)).join('\r\n');
for(const [i,f] of docs.entries())writeFileSync(f,bodies[i]+'\r\n',{flag:'wx'});
writeFileSync(join(approved,'session.xml'),'<NotepadPlus><Session activeView="0"><mainView activeIndex="0">'+docs.map(f=>'<File filename="'+xml(f)+'" lang="Normal Text" encoding="-1"/>').join('')+'</mainView><subView activeIndex="0"/></Session></NotepadPlus>',{flag:'wx'});
await exercise('',async({call,launch,checked,stop})=>{
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "if (Get-Process -Name 'notepad++' -ErrorAction SilentlyContinue) {throw 'Notepad++ in use'}"],opts);
    const s=await launch(exe);
    const find=async index=>until(async()=>{
        const list=await call('list_windows');
        return list.length===1 && list[0].enabled && list[0].pid===s.pid &&
          list[0].title.includes(basename(docs[index])) && list[0].title.endsWith('Notepad++') && list[0].window;
    });
    let window=await find(0);
    const inspect=async()=>{
        await checked(exe);
        return call('inspect_window',{window,refreshKnown:false});
    };
    const evidence=[];
    for(const index of [0,1,0]){
        const page=await inspect();
        assert.equal(page.interaction.next,'controls');
        const tabs=page.items.filter(i=>i.name===basename(docs[index])&&i.state==='selected');
        assert.equal(tabs.length,1);
        const image=await call('desktop_screenshot',{window});
        if(Buffer.isBuffer(image)){
            const w=image.readUInt32BE(16),h=image.readUInt32BE(20);
            assert(w>350 && h>250 && w*h<=4000000);
            // The first line follows the selected tab. A long line must put
            // dark pixels in the middle third; the single-letter line must not.
            let ink=0;
            const start=tabs[0].xy[1];
            for(let y=Math.floor(start*1.51);y<Math.min(h,start*2.1);y+=2){
                const near=pngRow(image,w,h,y);
                for(let x=Math.floor(w/3);x<2*w/3;x++)if(near(x,[0,0,0]))ink++;
            }
            assert.equal(ink>0,index===0,'Editor pixels do not match the document');
            if(mode==='scroll' && !evidence.length){
                const patch=img=>{
                    const pixel=pixels(img,w,h);
                    const buf=[];
                    for(let y=Math.floor(h*0.35);y<Math.floor(h*0.80);y+=2)
                        for(let x=Math.floor(w*0.18);x<Math.floor(w*0.46);x+=2)buf.push(pixel(x,y)[0]);
                    assert(buf.some(n=>n<80)&&buf.some(n=>n>210),'empty document patch');
                    return Buffer.from(buf);
                };
                const original=patch(image);
                let down;
                for(const direction of ['down','up']){
                    await checked(exe);
                    const result=await call('desktop_scroll',{window,x:Math.floor(w*0.38),y:Math.floor(h/2),direction});
                    assert(result.dispatched&&result.verified);
                    if(direction==='down'){
                        assert(result.after>result.before);down=result;
                    }else assert(result.after===down.before&&result.before===down.after);
                    const latest=await until(async()=>{
                        await checked(exe);
                        const p=await call('desktop_screenshot',{window});
                        assert(Buffer.isBuffer(p),'missing post-scroll image');
                        return patch(p).equals(original)===(direction==='up')&&p;
                    },1500);
                    assert(latest);
                    console.log('PASS Scintilla',direction,result.before,result.after);
                }
            }
            evidence.push('PNG');
        }else{
            assert.equal(mode,'default','Software-rendered text must be visible');
            assert.equal(image.imageAvailable,false);
            assert.equal(image.source,'controls');
            assert.match(image.reason,/Scintilla/);
            evidence.push('controls');
        }
        if(evidence.length===3)break;
        const other=1-index;
        const targets=(await inspect()).items.filter(i=>i.name===basename(docs[other])&&i.state==='unselected');
        assert.equal(targets.length,1);
        const [x,y]=targets[0].xy;
        const r=await call('desktop_click',{window,x,y},true);
        assert(r.dispatched,JSON.stringify(r));
        window=await find(other);
    }
    await stop();
    for(const [i,f] of docs.entries())assert.equal(readFileSync(f,'utf8'),bodies[i]+'\r\n');
    console.log('PASS Notepad++',mode,evidence.join('/'),'tab state and document titles A/B/A');
});
