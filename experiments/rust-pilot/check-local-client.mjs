// Optional developer test. Run one installed CLI in a disposable Windows
// profile. No live client config, login or prompting a model. The optional
// --fixture mode simulates a grant only for the generated form in this profile.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {persist} from './release-report.mjs';
import {codexDiscovery,claudeDiscovery} from './cli-discovery.mjs';

const [client,source,option]=process.argv.slice(2);
const fixture=option==='--fixture'&&client==='Codex';
const discover=option==='--discover'||fixture;
assert(process.platform==='win32' && process.argv.length===(discover?5:4)&&['Codex','Claude'].includes(client),
    'check-local-client.mjs Codex|Claude <confirmed CLI exe or ps1 path> [--discover|--fixture (Codex only)]');
const command=resolve(source),here=dirname(fileURLToPath(import.meta.url)),root=resolve(here,'../..');
const lab=join(root,'bin/rust-lab');
assert.equal(realpathSync(lab),lab);
assert(!realpathSync(command).toLowerCase().startsWith(root.toLowerCase()+'\\'));
assert(new RegExp('^'+client+'\\.(exe|ps1)$','i').test(basename(command)));
const archive=join(root,'bin','QuietControl-Rust-win-x64-preview.4.zip');
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex').toUpperCase();
const pin=readFileSync(join(root,'packaging/install-rust.ps1'),'utf8').match(/^\$offlinePin='([A-F0-9]{64})'/m)?.[1];
assert.equal(sha(archive),pin);
const scratch=mkdtempSync(join(lab,'client-')),profile=join(scratch,'临时账户 '+client);
const work=join(profile,'workspace'),local=join(profile,'AppData/Local');
const config=join(profile,client==='Codex'?'.codex':'.claude');
const installed=join(local,'QuietControl/rust/current'),installer=join(root,'install.ps1');
const file=join(config,client==='Codex'?'config.toml':'.claude.json');
const windows=process.env.SystemRoot,system=join(windows,'System32');
const ps=join(system,'WindowsPowerShell/v1.0/powershell.exe');
const report={client,sha256:pin,state:'RUNNING',started:new Date().toISOString(),scope:'temporary profile'};
const save=()=>persist(join(scratch,'client.json'),report);
console.log('Private CLI check',scratch);
const env={
    USERPROFILE:profile,HOME:profile,HOMEDRIVE:profile.slice(0,2),HOMEPATH:profile.slice(2),
    APPDATA:join(profile,'AppData/Roaming'),LOCALAPPDATA:local,TEMP:join(local,'Temp'),TMP:join(local,'Temp'),
    XDG_CONFIG_HOME:join(profile,'config'),XDG_CACHE_HOME:join(profile,'cache'),
    CODEX_HOME:join(profile,'.codex'),CLAUDE_CONFIG_DIR:join(profile,'.claude'),
    PATH:[dirname(command),dirname(process.execPath),system,windows,dirname(ps)].join(';'),
    QC_FIXTURE_CLI:command,DISABLE_AUTOUPDATER:'1',DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1',NO_COLOR:'1',CI:'1',
    HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1'
};
for(const key of ['SystemRoot','SystemDrive','WINDIR','PATHEXT','COMSPEC','ProgramFiles','ProgramFiles(x86)',
    'ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','OS'])
    if(process.env[key])env[key]=process.env[key];
const powershell=(...args)=>{
    const r=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',...args],
        {env,cwd:work,windowsHide:true,encoding:'utf8',timeout:90000,maxBuffer:512*1024});
    if(r.error)throw r.error;
    assert.equal(r.status,0,(r.stderr||'CLI failed').slice(-650));
    return r.stdout.trim();
};
const cli=arg=>powershell('-Command',"[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"+
    "& $env:QC_FIXTURE_CLI "+arg+";exit $LASTEXITCODE");
const install=()=>powershell('-File',installer,'-Client',client,'-Archive',archive);
try{
    for(const dir of [config,env.APPDATA,env.TEMP,work,env.XDG_CONFIG_HOME,env.XDG_CACHE_HOME])
        mkdirSync(dir,{recursive:true});
    save();
    assert(!existsSync(file));
    const selected=powershell('-Command',"(Get-Command "+client.toLowerCase()+
        " -CommandType Application,ExternalScript -All|Where-Object {$_.Source -match '\\.(exe|ps1)$'}|Select-Object -First 1).Source");
    assert.equal(selected.toLowerCase(),command.toLowerCase());
    report.version=cli('--version').split(/\r?\n/).at(-1);
    console.log(client,report.version);
    assert.match(report.version,/\d+\.\d+/);
    assert.match(install(),/Verified local tools/);
    assert(existsSync(file),'client did not save into its temporary home');
    const setup=join(installed,'Setup.ps1');
    const wanted=JSON.parse(powershell('-File',setup,'-Client','Json')).mcpServers;
    const names=Object.keys(wanted);
    assert(names.includes('quiet-desktop'));
    function check(){
        const entries=client==='Codex'?JSON.parse(cli('mcp list --json')):
            JSON.parse(readFileSync(file,'utf8')).mcpServers;
        for(const name of names){
            assert(['quiet-desktop','quiet-web'].includes(name));
            let entry;
            if(client==='Codex'){
                const match=entries.filter(row=>row.name===name);
                assert.equal(match.length,1);
                assert.equal(match[0].enabled,true);
                entry=match[0].transport;
            }else{
                entry=entries[name];
                const info=cli('mcp get '+name);
                assert(info.includes(wanted[name].command),'CLI returned a different server');
            }
            assert.equal(entry.command,wanted[name].command);
            assert.deepEqual(entry.args,wanted[name].args);
            assert.equal(sha(join(config,'skills',name,'SKILL.md')),sha(join(installed,'skills',name,'SKILL.md')));
        }
        if(client==='Codex')assert.equal(entries.length,names.length);
        else assert.deepEqual(Object.keys(entries).sort(),[...names].sort());
    }
    check();
    const before=client==='Codex'?sha(file):JSON.parse(readFileSync(file,'utf8')).mcpServers;
    assert.match(install(),/Verified local tools/);
    check();
    const after=client==='Codex'?sha(file):JSON.parse(readFileSync(file,'utf8')).mcpServers;
    assert.deepEqual(after,before);
    assert.equal(sha(archive),pin);
    Object.assign(report,{names,registration:true,repeat:true,skillCopies:true});
    console.log('PASS local CLI saved, read back, preserved repeated registration and matched skill files');
    if(discover){
        const discoverClient=client==='Codex'?codexDiscovery:claudeDiscovery;
        const ctx={command,env,work,names,config,scratch,sha,installed};
        report.discovery=fixture?await (await import('./cli-fixture.mjs')).withPrivateForm(ctx,discoverClient):await discoverClient(ctx);
        assert.deepEqual(client==='Codex'?sha(file):JSON.parse(readFileSync(file,'utf8')).mcpServers,before);
        if(fixture&&!report.discovery.form.focusComplete){
            report.state='INCOMPLETE';
            process.exitCode=2;
            console.log('INCOMPLETE',report.discovery.form.reason);
        }
    }
}catch(e){report.state='FAILED';throw e;}
finally{
    save();
    assert.equal(realpathSync(scratch),scratch);
    assert.equal(dirname(scratch),lab);
    assert.equal(realpathSync(profile),profile);
    assert.equal(dirname(profile),scratch);
    rmSync(profile,{recursive:true,force:true,maxRetries:5});
    assert(!existsSync(profile));
    report.disposableHomeRemoved=true;
    if(report.state==='RUNNING')report.state='FINISHED';
    report.finished=new Date().toISOString();
    save();
}
