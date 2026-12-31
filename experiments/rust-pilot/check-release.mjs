// Local release gate. No installed MCP, real user configuration, network or UAC.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {journal,classify} from './release-report.mjs';
import {parseArgs} from 'node:util';

const {values:opt}=parseArgs({options:{full:{type:'boolean'},cycles:{type:'string',default:'40'}}});
const cycles=Number(opt.cycles);
assert(Number.isInteger(cycles)&&cycles>=12&&cycles<=1000,'--cycles 12..1000');
assert(process.platform==='win32' && process.arch==='x64','Windows x64 required');
const here=dirname(fileURLToPath(import.meta.url)),root=resolve(here,'../..');
const lab=join(root,'bin','rust-lab');
mkdirSync(lab,{recursive:true});
assert.equal(realpathSync(lab),lab);
const bin=join(root,'bin'),name='QuietControl-Rust-win-x64-preview.4.zip';
const pin=readFileSync(join(root,'packaging/install-rust.ps1'),'utf8').match(/^\$offlinePin='([A-F0-9]{64})'/m)?.[1];
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex').toUpperCase();
const dir=mkdtempSync(join(lab,'accept-')), home=join(dir,'空白用户'),pkg=join(dir,'候选包 Preview 4');
const zip=join(dir,name),exe=join(pkg,'quiet-rust.exe'),probe=join(dir,'FocusProbe.exe');
const fixtures=[
        ['notepad-default','check-npp.mjs','npp-tools/npp.zip','default'],
        ['notepad-gdi','check-npp.mjs','npp-tools/npp.zip','gdi'],
        ['qt','check-qt.mjs','qt-tools/dist/qt-form/qt-form.exe'],
        ['canvas','check-canvas.mjs','qt-tools/dist/tk-canvas/tk-canvas.exe'],
        ['swing','check-swing.mjs','swing-tools/jdk-25.0.5.1+2/bin/jpackage.exe']
    ];
const expected=['setup','simulated missing runtime and damaged renderer','cold-start','sessions',
    'soak','consent','installer',...(opt.full?['infrastructure','observer','guards','readback','wpf',...fixtures.map(f=>f[0])]:[]),'integrity'];
const audit=journal(join(dir,'results.json'),{sha256:pin,cycles,full:!!opt.full},expected);
const report=audit.report;
console.log('Release audit',dir);
try{
    copyFileSync(join(bin,name),zip);
    report.archiveSha256=sha(zip);
    audit.save();
    assert.equal(report.archiveSha256,pin,'untrusted candidate archive');
    const env={...process.env};
    for(const key in env)if(key.toLowerCase()==='psmodulepath')delete env[key];
    const win=env.SystemRoot,system=join(win,'System32');
    const ps=join(system,'WindowsPowerShell/v1.0/powershell.exe');
    const clean={SystemRoot:win,WINDIR:win,PATH:system,HOME:home,USERPROFILE:home,TMP:home,TEMP:home,
        APPDATA:join(home,'Roaming'),LOCALAPPDATA:join(home,'Local'),SETUP:join(pkg,'Setup.ps1')};
    for(const k of ['OS','SystemDrive','COMSPEC','ProgramFiles','ProgramFiles(x86)','ProgramW6432',
        'CommonProgramFiles','CommonProgramFiles(x86)','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'])if(env[k])clean[k]=env[k];
    for(const folder of [home,clean.APPDATA,clean.LOCALAPPDATA,pkg])mkdirSync(folder);
    function run(file,args,extra={}){
        const r=spawnSync(file,args,{timeout:90000,windowsHide:true,cwd:dir,env,encoding:'utf8',...extra});
        if(r.error)throw r.error;
        return r;
    }
    function ok(r){
        assert.equal(r.status,0,(r.stderr||r.stdout||'command failed').slice(-1200));
        return r.stdout;
    }
    const powershell=(script,vars={})=>run(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
        '-Command',"$ErrorActionPreference='Stop';"+script],{env:{...clean,...vars}});
    function record(name,state,detail={}){
        audit.record(name,state,detail);
        console.log(state,name,detail.reason||'');
    }
    ok(run(join(system,'tar.exe'),['-xf',zip,'-C',pkg]));
    report.binaries=JSON.parse(readFileSync(join(pkg,'checksums.json'),'utf8'));
    for(const [key,file] of Object.entries({'quiet-desktop':'quiet-rust.exe','quiet-web':'quiet-web.exe',
        'quiet-view.exe':'quiet-view.exe','WebView2Loader.dll':'WebView2Loader.dll'})){
        assert.equal(sha(join(pkg,file)),report.binaries[key]);
    }
    const check=ok(powershell('& $env:SETUP -Client Check'));
    assert(check.includes('quiet-desktop  0.1.0-preview.4'),check);
    assert(check.includes('quiet-web  0.1.0-preview.3'),check);
    const listed=JSON.parse(ok(powershell('& $env:SETUP -Client Json'))).mcpServers;
    assert.equal(listed['quiet-desktop'].command,exe);
    assert.deepEqual(listed['quiet-desktop'].args,['--mcp-desktop','--interactive','--project']);
    report.webConfigured=!!listed['quiet-web'];
    const toml=ok(powershell('& $env:SETUP -Client Toml'));
    assert(toml.includes('[mcp_servers.quiet-desktop]'));
    assert.equal(toml.includes('[mcp_servers.quiet-web]'),report.webConfigured);
    if(report.webConfigured)assert.deepEqual(listed['quiet-web'],{command:join(pkg,'quiet-web.exe'),args:['--mcp-web']});
    record('setup','PASS');
    const simulated=JSON.parse(ok(powershell(
        "function Get-ItemPropertyValue { [CmdletBinding()]param([string]$LiteralPath,[string]$Name) "+
        "if($Name -ne 'pv' -or $LiteralPath -notlike '*EdgeUpdate*'){throw 'unexpected read'};"+
        "$global:reads++;return $null };$global:reads=0;& $env:SETUP -Client Json;if($global:reads -ne 2){throw 'runtime lookup'}"
    ))).mcpServers;
    assert.deepEqual(simulated,{'quiet-desktop':listed['quiet-desktop']});
    const bad=join(dir,'damaged');
    mkdirSync(bad);
    for(const f of ['Setup.ps1','checksums.json','quiet-view.exe'])copyFileSync(join(pkg,f),join(bad,f));
    appendFileSync(join(bad,'quiet-view.exe'),Buffer.from([0]));
    const reject=powershell('& $env:SETUP -Client Check',{SETUP:join(bad,'Setup.ps1')});
    assert.notEqual(reject.status,0);
    assert.match(reject.stderr,/quiet-view\.exe/);
    record('simulated missing runtime and damaged renderer','PASS');
    ok(run(join(win,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/codepage:65001',
        '/platform:x64','/target:exe','/reference:System.Web.Extensions.dll','/out:'+probe,join(root,'tests/FocusProbe.cs')]));
    function test(label,script,args,timeout=180000){
        try{
            const r=spawnSync(process.execPath,[...(label==='infrastructure'?['--test']:[]),resolve(here,script),...args],{cwd:root,timeout,env,encoding:'utf8',windowsHide:true});
            const output=(r.stdout||'')+'\n'+(r.stderr||'')+(r.error?'\n'+r.error.code:'');
            writeFileSync(join(dir,label+'.log'),output);
            const detail={exit:r.status};
            const path=output.match(/^Private (?:test|fixture) (.+)$/m)?.[1].trim();
            if(path&&dirname(path)===lab){
                detail.evidence=path;
                const resources=join(path,'idle-resources.json');
                if(existsSync(resources))detail.resources=JSON.parse(readFileSync(resources,'utf8')).summary;
            }
            const recordLine=output.match(/^focus (.+)$/m);
            if(recordLine)detail.focus=JSON.parse(recordLine[1]);
            const [state,reason]=classify(r,detail.focus,!['installer','infrastructure'].includes(label));
            if(reason)detail.reason=reason;
            if(state==='INCOMPLETE' && /FOCUS_(INCOMPLETE|UNAVAILABLE):/.test(output))
                detail.completedThrough='task, process tracking and cleanup';
            record(label,state,detail);
        }catch(e){
            record(label,'FAIL',{reason:e.code||e.message.slice(0,300)});
        }
    }
    test('cold-start','check-portable.mjs',[pkg,probe]);
    test('sessions','check-session.mjs',[exe]);
    test('soak','check-soak.mjs',[exe,String(cycles),'workflow'],60000+cycles*10000);
    test('consent','../../test-desktop-consent.mjs',[exe]);
    test('installer','../../test-install-rust.mjs',[zip],360000);
    if(opt.full){
        test('infrastructure','check-infrastructure.test.mjs',[]);
        test('observer','check-observer.mjs',[exe]);
        const rust=existsSync(join(lab,'toolchain/bin/rustc.exe'))||spawnSync('rustc.exe',['-V'],{timeout:8000,windowsHide:true,env}).status===0;
        if(rust)test('guards','check-guards.mjs',[exe]);
        else record('guards','INCOMPLETE',{reason:'Rust fixture compiler unavailable'});
        test('readback','check-readback.mjs',[exe]);
        test('wpf','check-buttons.mjs',[exe]);
        const inUse=ok(powershell("if(Get-Process -Name 'notepad++' -ErrorAction SilentlyContinue){'busy'}")).trim();
        for(const [label,script,required,...args] of fixtures){
            if(!existsSync(join(lab,required)))record(label,'INCOMPLETE',{reason:'missing '+required});
            else if(script==='check-npp.mjs'&&inUse)record(label,'INCOMPLETE',{reason:'Notepad++ in use'});
            else test(label,script,[exe,...args]);
        }
    }
    assert.equal(sha(zip),pin);
    assert.equal(sha(join(bin,name)),pin);
    for(const [key,file] of Object.entries({'quiet-desktop':'quiet-rust.exe','quiet-web':'quiet-web.exe',
        'quiet-view.exe':'quiet-view.exe','WebView2Loader.dll':'WebView2Loader.dll'}))
        assert.equal(sha(join(pkg,file)),report.binaries[key]);
    record('integrity','PASS');
    process.exitCode=audit.finish();
}catch(e){
    process.exitCode=audit.finish(e);
    console.error('Release audit aborted',e.message);
}
console.log('Release verdict',report.verdict);
