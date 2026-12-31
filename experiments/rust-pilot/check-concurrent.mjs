// A02. A separate operator or explicitly requested computer-use client edits
// the new file. The controller only operates a private form in another folder.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomInt} from 'node:crypto';
import {basename,join} from 'node:path';
import {existsSync,lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {laboratory,until} from './private-run.mjs';
import {persist,coverage} from './release-report.mjs';
import {roundText,verifyProjectImage} from './form-image.mjs';

const manual=process.argv[3]==='--manual';
const computer=process.argv[3]==='--computer-use',external=manual||computer;
assert(process.argv.length===4&&(external||process.argv[3]==='--rehearse'),
    'check-concurrent.mjs <candidate exe> --manual|--computer-use|--rehearse');
// An independent client supplies all foreground input. Never launch an editor here.
const {dir,here,approved,run,compile,exercise,digest}=laboratory('concurrent');
const exe=join(approved,'Form-'+basename(dir)+'.exe');
const front=join(dir,'operator.txt');
const report={state:'RUNNING',mode:computer?'computer-use':manual?'manual':'rehearsal',engine:digest(run),
    startedAt:new Date().toISOString(),saves:[],readbacks:0};
const save=()=>persist(join(dir,'concurrent.json'),report);
const proof=s=>createHash('sha256').update(s).digest('hex');
const tokens=[0,1].map(()=>computer?String(randomInt(10000000,100000000)):randomBytes(4).toString('hex'));
const versions=['',tokens[0],tokens.join('\n')];
assert.notEqual(tokens[0],tokens[1]);
function operatorVersion(){
    if(!existsSync(front))return -1;
    const st=lstatSync(front);
    assert(st.isFile()&&st.nlink===1&&st.size<=64&&realpathSync(front)===front,'unexpected operator file');
    const body=readFileSync(front,'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/\n$/,'');
    return versions.indexOf(body); // never log arbitrary entered text
}
save();
try{
    compile(exe,'winexe',['/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'],join(here,'ProjectForm.cs'));
    writeFileSync(front,'',{flag:'wx'});
    if(computer){
        report.state='WAITING_FOR_EDITOR';
        save();
        console.log('Open only the new empty file with an approved independent editor.',front);
        console.log('After checking its process and document, create the empty operator.ready file here.');
        const ready=join(dir,'operator.ready');
        await until(()=>existsSync(ready),600000);
        const st=lstatSync(ready);
        assert(st.isFile()&&st.size===0&&st.nlink===1&&realpathSync(ready)===ready&&operatorVersion()===0);
        report.state='RUNNING';
        report.editorReadyAt=new Date().toISOString();
        save();
    }
    if(manual){
        console.log('请自行在单独的文本编辑器中打开本次创建的空文件，使用 UTF-8。');
        console.log(front);
        console.log('只输入下面两次提示的测试编号。无需打开任何其他文件。每次有 120 秒。');
    }
    await exercise('',async({call,checked,launch,stop,status,cycle})=>{
        const s=await launch(exe);
        const window=await until(async()=>{
            const list=await call('list_windows');
            return list.length===1&&list[0].pid===s.pid&&list[0].title==='ProjectForm '+s.pid&&list[0].enabled&&list[0].window;
        });
        const receipt=join(approved,'confirmed-'+s.pid+'.txt');
        assert(!existsSync(receipt));
        function field(p,id){
            const hits=p.items.filter(v=>v.id===id);
            assert.equal(hits.length,1);
            return hits[0];
        }
        async function inspect(){
            await checked(exe);
            const p=await call('inspect_window',{window,refreshKnown:false});
            assert(!p.nextOffset&&!p.scope&&!p.partial&&p.view);
            assert.equal(field(p,'image').name,exe);
            return p;
        }
        const point=(p,id)=>{
            const [x,y]=field(p,id).xy;
            assert(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&y>=0&&x<600&&y<240);
            return {x,y};
        };
        let p=await inspect();
        assert(!field(p,'entry').state);
        assert.equal(operatorVersion(),0);
        for(const stage of [1,2]){
            const initial=(await status()).samples;
            const start=performance.now(),before=report.readbacks;
            if(external)console.log(stage===1?'第一行输入并保存':'保留第一行，另起第二行输入并保存',tokens[stage-1]);
            do{
                assert(performance.now()-start<120000,'operator time limit reached');
                const n=report.readbacks+1;
                cycle(n);
                const text=roundText(n);
                await checked(exe);
                assert((await call('desktop_type',{window,...point(p,'entry'),text})).dispatched);
                p=await inspect();
                assert.equal(field(p,'entry').state,text);
                assert(!existsSync(receipt));
                report.readbacks++;
                if(!external&&report.readbacks===before+2){
                    assert.equal(operatorVersion(),stage-1);
                    writeFileSync(front,versions[stage],{flag:'w'});
                }
                if(operatorVersion()===stage&&report.readbacks>=before+2)break;
                await wait(external?650:100);
            }while(true);
            report.saves.push({stage,readbacks:report.readbacks-before,elapsedMs:Math.round(performance.now()-start),
                samples:(await status()).samples-initial,expectedHash:proof(versions[stage])});
            save();
        }
        const text=roundText(report.readbacks);
        await checked(exe);
        verifyProjectImage(await call('desktop_screenshot',{window}),report.readbacks,p.clientSize);
        for(const [button,expectName] of [['toggle','Ready'],['save','Saved']]){
            assert.equal(operatorVersion(),2);
            const page=await inspect();
            assert.equal(field(page,'entry').state,text);
            assert(!existsSync(receipt));
            const reply=await call('desktop_plan',{view:page.view,window,
                steps:[{action:'click',...point(page,button),expectName}]});
            assert(reply.ok&&reply.completed===1&&reply.attempted===1);
            assert.equal(field(await inspect(),'status').name,expectName);
        }
        await stop();
        assert.equal(operatorVersion(),2);
        assert.equal(readFileSync(receipt,'utf8'),text);
        assert.notEqual(proof(text),proof(versions[2]));
        report.receiptHash=proof(text);
        report.filesVerified=true;
        report.stopped=true;
        save();
    }).catch(error=>{
        if(!report.stopped||error.code!=='ERR_ASSERTION'||!error.message.startsWith('FOCUS_UNAVAILABLE:'))throw error;
    });
    assert.equal(digest(run),report.engine);
    const focus=JSON.parse(readFileSync(join(dir,'focus.json'),'utf8'));
    report.coverage=coverage(focus);
    report.state='FINISHED';
    assert.notEqual(report.coverage,'task affected the foreground');
    const incomplete=(report.coverage&&!(external&&report.coverage==='desktop changes require attribution'))||
        report.saves.some(s=>!Number.isInteger(s.samples)||s.samples<=0);
    report.result=incomplete?'INCOMPLETE':computer?'COMPUTER_REVIEW_REQUIRED':manual?'OPERATOR_REVIEW_REQUIRED':'REHEARSAL_ONLY';
    console.log(report.result,'两份文件、隔离窗口截图和独立保存回执均已核实。');
    if(incomplete){
        console.log('Incomplete focus evidence, review focus.json.');
        process.exitCode=2;
    }else if(external){
        console.log(computer?'核实独立编辑器的进程、读回和焦点记录。此项不含人工体验。':'请核对前台文件、实际使用感受和 focus.json，再在工作簿记录结论。');
        process.exitCode=2;
    }
}catch(e){
    report.state='ABORTED';
    throw e;
}finally{
    report.finishedAt=new Date().toISOString();
    save();
}
