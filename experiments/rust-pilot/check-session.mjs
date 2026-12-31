// Destructive cases use only our private, hash-checked fixture and controller.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {basename,join} from 'node:path';
import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {laboratory,released,until} from './private-run.mjs';
import {verifyOwner} from './project-process.mjs';
import {createSampler} from './duel-sampler.mjs';

const {dir,approved,compile,exercise,here,digest,run}=laboratory('session');
const main=join(approved,'QC-'+basename(dir)+'.exe'), peer=join(approved,'Peer-'+basename(dir)+'.exe');
compile(main,'winexe',['/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'],join(here,'ProjectForm.cs'));
copyFileSync(main,peer);
const hash=digest(main);
const outside=join(dir,'Outside-'+basename(dir)+'.exe');
copyFileSync(main,outside);
await exercise('',async({call,launch,state,checked,stop,worker,server,settings,verifyStart,verifyAutomation,secondClient,disconnectOnReturn})=>{
    const denied=await call('desktop_start',{mode:'app',path:outside},true);
    assert(denied.uncertain && (await state()).mode==='idle');
    const first=await launch(main);
    // Include both controller processes when measuring the active working set.
    const sampler=createSampler(run,server,first.pid,main,'rust-project');
    try {
        const win=await until(async()=>(await call('list_windows')).find(w=>
            w.enabled && w.pid===first.pid && w.title==='ProjectForm '+first.pid));
        await checked(main);
        const page=await call('inspect_window',{window:win.window});
        assert(page.items.some(i=>i.id==='image'&&i.name===main));
        const active=await sampler.sample();
        assert(active.privateMiB>0 && active.commitMiB>0);
        writeFileSync(join(dir,'active-resources.json'),JSON.stringify(active,null,2));
        console.log('Controller and session sample',JSON.stringify(active));
    } finally {await sampler.close();}
    const add={mode:'app',workspace:first.workspace,path:peer};
    const second=await call('desktop_start',add);
    assert(second.ready && second.isolated && !second.paused && second.pid===first.pid);
    const peerPid=second.startedPid;
    assert.equal(await verifyStart(peer,peerPid,hash),worker());
    const pair=async(a,b)=>until(async()=>{
        const list=await call('list_windows');
        const own=pid=>list.find(w=>w.pid===pid && w.enabled && w.title==='ProjectForm '+pid);
        return list.length===2 && own(a)&&own(b) && [own(a).window,own(b).window];
    });
    const [window,other]=await pair(first.pid,peerPid);
    await checked(main);
    assert((await call('inspect_window',{window})).items.some(i=>i.id==='image'&&i.name===main));
    const read=async(w,path)=>{
        await checked(main);
        const view=await call('inspect_window',{window:w,refreshKnown:false});
        assert(view.items.some(i=>i.id==='image'&&i.name===path));
        const hits=view.items.filter(i=>i.id==='entry'&&i.xy);
        assert.equal(hits.length,1);
        return {view:view.view,field:hits[0]};
    };
    const before=await read(other,peer);
    const ui=await verifyAutomation(peer,peerPid);
    assert(!before.field.state);
    const [x,y]=before.field.xy;
    const text='独立副本 '+peerPid;
    const written=await call('desktop_type',{window:other,x,y,text});
    assert(written.dispatched);
    const current=await read(other,peer);
    assert.equal(current.field.state,text);
    const reply=await call('desktop_plan',{window:other,view:current.view,
        steps:[{action:'type',x,y,text:'确认 '+peerPid}],readback:true});
    assert(reply.ok&&reply.completed===1&&reply.attempted===1);
    assert.equal((await read(other,peer)).field.state,'确认 '+peerPid);
    assert(!(await read(window,main)).field.state,'write leaked into primary application');
    // Leave unsaved text in a running private application, then try to
    // reopen it from a completely separate, correctly authorized service.
    const nested=join(approved,'other build'),another=join(approved,'Board-'+basename(dir)+'.exe');
    mkdirSync(nested);
    const clone=join(nested,basename(peer).toUpperCase());
    for(const target of [clone,another])copyFileSync(main,target);
    await secondClient(async b=>{
        assert.notEqual(b.server,server);
        const fresh=await b.launch(another);
        assert.notEqual(fresh.workspace,first.workspace);
        assert.notEqual(b.worker(),worker());
        const win=await until(async()=>{
            const list=await b.call('list_windows');
            return list.length===1&&list[0].pid===fresh.pid&&list[0].enabled&&
                list[0].title==='ProjectForm '+fresh.pid&&list[0].window;
        });
        await b.checked(another);
        const page=await b.call('inspect_window',{window:win});
        assert(page.items.some(i=>i.id==='image'&&i.name===another));
        const fields=page.items.filter(i=>i.id==='entry'&&i.xy);
        assert.equal(fields.length,1);
        const [x,y]=fields[0].xy;
        const own='独立任务 '+fresh.pid;
        assert((await b.call('desktop_type',{window:win,x,y,text:own})).dispatched);
        for(const path of [peer,clone]){
            const refusal=await b.call('desktop_start',{mode:'app',path,workspace:fresh.workspace},true);
            assert(refusal.uncertain&&refusal.error.includes('同名'),JSON.stringify(refusal));
            assert.equal((await b.checked(another)).companions,undefined);
            assert((await b.call('inspect_window',{window:other},true)).uncertain);
            assert.equal((await read(other,peer)).field.state,'确认 '+peerPid);
        }
        const ownList=await b.call('list_windows');
        assert.equal(ownList.length,1);
        assert.equal(ownList[0].pid,fresh.pid);
        await b.checked(another);
        const verified=await b.call('inspect_window',{window:ownList[0].window,refreshKnown:false});
        assert(verified.items.some(i=>i.id==='image'&&i.name===another));
        assert(verified.items.some(i=>i.id==='entry'&&i.state===own));
        await b.stop();
        const idle=await b.call('desktop_start',{mode:'app',path:peer},true);
        assert(idle.uncertain&&idle.error.includes('同名'),JSON.stringify(idle));
        assert.equal((await b.state()).mode,'idle');
        assert.deepEqual(await b.call('list_windows'),[]);
    });
    assert.equal((await read(other,peer)).field.state,'确认 '+peerPid);
    assert(!(await read(window,main)).field.state);
    console.log('Verified two independent clients, unsaved data and same-name launch protection');
    const grant=readFileSync(settings,'utf8');
    try {
        writeFileSync(settings,'v3:projects\nP:'+join(dir,'another'));
        const paused=await state();
        assert(!paused.ready && !paused.isolated && paused.paused);
    } finally {writeFileSync(settings,grant);}
    assert((await state()).paused);
    assert((await call('inspect_window',{window},true)).uncertain);
    await stop();
    await Promise.all([peerPid,ui.pid].map(released));
    console.log('Verified shared workspace, grant revocation and release');

    const restart=await launch(main);
    const extra=await call('desktop_start',{...add,workspace:restart.workspace});
    const pid=extra.startedPid;
    assert(extra.ready&&extra.isolated&&!extra.paused&&extra.pid===restart.pid);
    await verifyStart(peer,pid,hash);
    const [,faultWindow]=await pair(restart.pid,pid);
    const faultView=await read(faultWindow,peer);
    const helper=await verifyAutomation(peer,pid);
    await verifyAutomation(peer,pid,{expected:helper.pid,fail:true});
    await released(helper.pid);
    const interrupted=await state();
    assert(interrupted.paused&&!interrupted.ready);
    assert((await call('inspect_window',{window:faultWindow},true)).uncertain);
    assert(faultView.view);
    await stop();
    await released(pid);
    console.log('Verified auxiliary read/write, plan, no cross-write and pause after UIA loss');
    const next=await launch(main);
    assert.notEqual(next.workspace,first.workspace);
    assert((await call('desktop_start',add,true)).uncertain);
    await checked(main);
    // Hold a process handle across validation and termination to avoid PID reuse.
    const failure=verifyOwner+
      "$ErrorActionPreference='Stop';$s=[int]$env:SERVER;$p=[int]$env:APP;"+
      '$proc=[Diagnostics.Process]::GetProcessById([int]$env:WORKER);$null=$proc.Handle;'+
      '$rows=Get-CimInstance Win32_Process -Filter ("ProcessId=$s OR ProcessId=$p");'+
      '$svc=$rows|Where-Object ProcessId -eq $s;$app=$rows|Where-Object ProcessId -eq $p;'+
      '$owner=Get-VerifiedOwner $svc $app $true;'+
      'if($svc.ParentProcessId -ne [int]$env:RUNNER -or $svc.ExecutablePath -ne $env:EXE -or '+
      '$app.ExecutablePath -ne $env:TARGET -or $owner.ProcessId -ne $proc.Id -or $proc.HasExited -or '+
      '$proc.MainModule.FileName -ne $env:EXE){throw "unverified session"};'+
      '$proc.Kill();if(!$proc.WaitForExit(4000)){throw "session did not exit"}';
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',failure],
        {env:{...process.env,SERVER:String(server),APP:String(next.pid),WORKER:String(worker()),RUNNER:String(process.pid),
          EXE:run,TARGET:main},windowsHide:true,timeout:12000});
    await released(next.pid);
    const lost=await call('desktop_status',{},true);
    assert(lost.uncertain && lost.error.includes('勿重发'));
    assert((await call('list_windows',{},true)).uncertain);
    await stop();
    console.log('Verified worker failure, job cleanup and explicit reset');

    await launch(main);
    assert((await call('inspect_window',{window},true)).uncertain);
    // The harness waits for both verified descendants after closing MCP stdin.
    disconnectOnReturn();
});
console.log('PASS session isolation, failure recovery and disconnect');
