// Isolated Codex integration for developers. Only the newly compiled form can
// be used. No desktop picker, consent dialog, user setting or arbitrary input.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {basename,dirname,join} from 'node:path';
import {existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {observe} from '../../tests/observe.mjs';
import {verifyOwner} from './project-process.mjs';
import {coverage} from './release-report.mjs';
import {until,released} from './private-run.mjs';
import {roundText,verifyProjectImage} from './form-image.mjs';

const here=dirname(fileURLToPath(import.meta.url));
export async function withPrivateForm(ctx,discover){
    const {scratch,env,sha,installed}=ctx;
    const lab=realpathSync(join(here,'../../bin/rust-lab'));
    assert.equal(dirname(realpathSync(scratch)),lab);
    assert.equal(realpathSync(scratch),scratch);
    assert.equal(dirname(realpathSync(env.USERPROFILE)),scratch);
    assert.equal(realpathSync(env.LOCALAPPDATA),join(env.USERPROFILE,'AppData','Local'));
    const root=join(scratch,'fixture'),probe=join(scratch,'FocusProbe.exe');
    const exe=join(root,'Form-'+basename(scratch)+'.exe');
    const settings=join(env.LOCALAPPDATA,'QuietControl','auto-launch.txt');
    const service=join(installed,'quiet-rust.exe');
    assert.equal(realpathSync(service),service);
    assert.equal(sha(service),JSON.parse(readFileSync(join(installed,'checksums.json'),'utf8'))['quiet-desktop']);
    mkdirSync(root);
    assert.equal(realpathSync(root),root);
    const compile=(target,type,references,input)=>execFileSync(join(env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
        ['/nologo','/codepage:65001','/platform:x64','/utf8output','/optimize+','/target:'+type,'/out:'+target,...references,join(here,input)],
        {windowsHide:true,cwd:scratch,timeout:20000});
    compile(exe,'winexe',['/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll'],'ProjectForm.cs');
    compile(probe,'exe',['/reference:System.Web.Extensions.dll'],'../../tests/FocusProbe.cs');
    const hash=sha(exe);
    const grant='v3:projects\nP:'+root;
    assert(!existsSync(settings));
    let evidence,workers;
    await observe(probe,async(status,verify)=>{
        async function exercise(rpc,threadId,clientPid){
            verify([clientPid],{distinctStarts:true});
            const call=async(tool,args={})=>{
                const res=await rpc('mcpServer/tool/call',{threadId,server:'quiet-desktop',tool,arguments:args});
                assert(!res.isError,tool+' failed');
                const part=res.content[0];
                if(part.type==='image'){
                    assert.equal(part.mimeType,'image/png');
                    return Buffer.from(part.data,'base64');
                }
                assert.equal(part.type,'text');
                return JSON.parse(part.text);
            };
            const idle=async()=>{
                const s=await call('desktop_status');
                assert(s.mode==='idle'&&s.pid===0&&!s.ready&&!s.isolated&&!s.paused);
                return s;
            };
            assert(!(await idle()).autoLaunch.enabled);
            assert.equal(realpathSync(dirname(settings)),dirname(settings));
            // This grant is fixture data inside a disposable test account.
            writeFileSync(settings,grant,{flag:'wx'});
            const allowed=await idle();
            assert.deepEqual(allowed.autoLaunch,{enabled:true,scope:'folder',folder:root,projects:[root]});
            assert.deepEqual(allowed.existingProjects,[root]);
            const s=await call('desktop_start',{path:exe,mode:'app'});
            assert(s.ready&&s.isolated&&!s.paused&&s.path===exe&&Number.isSafeInteger(s.pid)&&s.pid>0);
            const check=async()=>{
                const v=await call('desktop_status');
                assert(v.mode==='app'&&v.ready&&v.isolated&&!v.paused&&v.pid===s.pid&&v.path===exe&&v.workspace===s.workspace);
                assert.equal(realpathSync(exe),exe);
                assert.equal(sha(exe),hash);
            };
            await check();
            const ps=join(env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
            const script=verifyOwner+String.raw`
$ErrorActionPreference='Stop'
function Read-Parent([int]$number){
    $p=Get-CimInstance Win32_Process -Filter "ProcessId=$number"
    if(!$p -or !$p.ExecutablePath -or !$p.CreationDate){throw 'Missing test process'}
    return $p
}
$app=Read-Parent ([int]$env:QC_APP)
$worker=Read-Parent $app.ParentProcessId
$svc=Read-Parent $worker.ParentProcessId
if($svc.ExecutablePath -ne $env:QC_SERVICE -or $app.ExecutablePath -ne $env:QC_TARGET -or
    $svc.CommandLine -notmatch ' --mcp-desktop --interactive --project$'){throw 'Unexpected test service'}
$owner=Get-VerifiedOwner $svc $app $true
$leaf=$svc
for($i=0;$i -lt 4;$i++){
    $parent=Read-Parent $leaf.ParentProcessId
    if($parent.CreationDate -gt $leaf.CreationDate){throw 'Process lifetime changed'}
    $leaf=$parent
    if($leaf.ProcessId -eq [int]$env:QC_CLI){break}
}
if($leaf.ProcessId -ne [int]$env:QC_CLI -or $leaf.ParentProcessId -ne [int]$env:QC_RUNNER){throw 'Unexpected CLI owner'}
@($svc.ProcessId,$owner.ProcessId,$app.ProcessId)|ConvertTo-Json -Compress
`;
            workers=JSON.parse(execFileSync(ps,['-NoProfile','-NonInteractive','-Command',script],{
                windowsHide:true,timeout:15000,cwd:scratch,encoding:'utf8',env:{...env,
                    QC_APP:String(s.pid),QC_TARGET:exe,QC_SERVICE:service,QC_CLI:String(clientPid),QC_RUNNER:String(process.pid)}}));
            assert.equal(new Set(workers).size,3);
            assert.equal(workers[2],s.pid);
            verify(workers,{distinctStarts:true});
            await status();
            const window=await until(async()=>{
                const a=await call('list_windows');
                return a.length===1&&a[0].enabled&&a[0].pid===s.pid&&a[0].title==='ProjectForm '+s.pid&&a[0].window;
            });
            const item=(page,id)=>{
                const hits=page.items.filter(r=>r.id===id);
                assert.equal(hits.length,1);
                return hits[0];
            };
            async function inspect(){
                await check();
                const p=await call('inspect_window',{window,refreshKnown:false});
                assert(p.view&&!p.partial&&!p.nextOffset&&!p.scope);
                assert.equal(item(p,'image').name,exe);
                return p;
            }
            const point=(page,id)=>{
                const [x,y]=item(page,id).xy;
                assert(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&y>=0&&x<600&&y<240);
                return {x,y};
            };
            const path=join(root,'confirmed-'+s.pid+'.txt');
            const initial=await inspect();
            assert(!existsSync(path)&&!item(initial,'entry').state);
            const text=roundText(37);
            const typed=await call('desktop_type',{window,...point(initial,'entry'),text});
            assert(typed.dispatched);
            const written=await inspect();
            assert.equal(item(written,'entry').state,text);
            assert.equal(item(written,'status').name,'Draft');
            await check();
            verifyProjectImage(await call('desktop_screenshot',{window}),37,written.clientSize);
            for(const [button,expectName] of [['toggle','Ready'],['save','Saved']]){
                const page=await inspect();
                assert.equal(item(page,'entry').state,text);
                assert(!existsSync(path));
                const reply=await call('desktop_plan',{window,view:page.view,
                    steps:[{action:'click',...point(page,button),expectName}]});
                assert(reply.ok&&reply.completed===1&&reply.attempted===1);
                assert.equal(item(await inspect(),'status').name,expectName);
            }
            assert.equal(readFileSync(path,'utf8'),text);
            await check();
            assert((await call('desktop_stop')).stopped);
            await idle();
            await Promise.all(workers.slice(1).map(released));
            assert.equal(readFileSync(path,'utf8'),text);
            assert.equal(readFileSync(settings,'utf8'),grant);
            console.log('PASS private Codex fixture, independent PID check, typed readback, image, receipt and stop');
        }
        evidence=await discover({...ctx,exercise});
        assert(workers);
        await released(workers[0]);
    }).catch(error=>{
        if(!evidence||error.code!=='ERR_ASSERTION'||!error.message.startsWith('FOCUS_UNAVAILABLE:'))throw error;
    });
    const reason=coverage(JSON.parse(readFileSync(join(scratch,'focus.json'),'utf8')));
    assert.notEqual(reason,'task affected the foreground');
    return {...evidence,form:{privateGrant:true,receipt:true,image:true,exited:true,focusComplete:!reason,reason}};
}
