// Only use disposable client homes. Never run a real MCP registration in this test.
import {spawnSync} from 'node:child_process';
import {resolve, join, dirname} from 'node:path';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync, existsSync, readdirSync,
 realpathSync, rmSync} from 'node:fs';
import assert from 'node:assert/strict';
import {testRecovery} from './test-rust-recovery.mjs';
const zip=resolve(process.argv[2]||'bin/QuietControl-Rust-win-x64-preview.6.zip');
const bin=resolve('bin');
mkdirSync(bin,{recursive:true});
assert.equal(realpathSync(bin),bin,'refusing a linked bin directory');
const home=mkdtempSync(join(bin,'Rust 新用户 '));
const local=join(home,'Local App');
const skills=join(home,'.agents','skills');
const live=join(local,'QuietControl','rust','current');
const env={...process.env,USERPROFILE:home,HOME:home,APPDATA:home,LOCALAPPDATA:local,
  CODEX_HOME:join(home,'.codex'),KETTU_MCP_SESSION:'fixture'};
const ps=join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
for(const k in env)if(k.toLowerCase()==='psmodulepath')delete env[k];
function run(args=[],error=null,archive=zip,profile=env,script=resolve('install.ps1')){
 const r=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,
   ...args,...(archive?['-Archive',archive]:[])],{env:profile,cwd:profile.USERPROFILE,windowsHide:true,encoding:'utf8',timeout:60000});
 if(r.error)throw r.error;
 if(error===73){assert.equal(r.status,73,r.stderr);return}
 if(error){assert.notEqual(r.status,0);assert.match(r.stderr,error);return}
 assert.equal(r.status,0,r.stderr);
 return r.stdout.trim();
}
try {
const old=join(skills,'quiet-desktop');
cpSync('skills/quiet-desktop',old,{recursive:true});
const prefs=join(local,'QuietControl','preferences.txt');
mkdirSync(join(local,'QuietControl'),{recursive:true});
writeFileSync(prefs,'unchanged');
run([],/SHA256 mismatch/,prefs);
assert(!existsSync(live));
const first=JSON.parse(run());
assert.equal(first.mcpServers['quiet-desktop'].command,join(live,'quiet-rust.exe'));
for(const name of Object.keys(first.mcpServers)){
 const rel=join(name,'SKILL.md');
 assert.deepEqual(readFileSync(join(skills,rel)),readFileSync(join(live,'skills',rel)));
}
assert(readdirSync(join(home,'.agents')).some(n=>n.startsWith('.qc-backup-')));
assert.deepEqual(JSON.parse(run([],null,null)),first);
assert.equal(readFileSync(prefs,'utf8'),'unchanged');
assert(!existsSync(env.CODEX_HOME));
console.log('PASS pin, legacy migration, shared skills, offline repeat and preferences');
const file=join(old,'SKILL.md');
writeFileSync(file,'custom');
run([],/customized installation/);
assert.equal(readFileSync(file,'utf8'),'custom');
assert(JSON.parse(run(['-Mode','MCP','-Client','VSCode'])).servers['quiet-desktop'].type==='stdio');
console.log('PASS customized skill protected, MCP-only export');
const cli=join(home,'cli');
mkdirSync(cli);
writeFileSync(join(cli,'codex.ps1'),"if($args[1] -ne 'list'){throw 'unexpected write'}; '[{\"name\":\"quiet-desktop\",\"enabled\":false}]';exit 0");
env.PATH=cli;
delete env.Path;
run(['-Client','Codex'],/Disabled entry preserved/);
assert(!existsSync(env.CODEX_HOME));
console.log('PASS disabled server protected');

function profileFor(client){
 const user=join(home,client);
 mkdirSync(user);
 return {...env,USERPROFILE:user,HOME:user,APPDATA:user,LOCALAPPDATA:join(user,'Local App'),
   CODEX_HOME:join(user,'.codex'),CLAUDE_CONFIG_DIR:join(user,'.claude')};
}
// A Windows PowerShell client can inherit PowerShell 7's module directory.
// An incompatible manifest alone reproduces the lookup problem without
// depending on a separate installation of PowerShell 7 or running its code.
{
 const profile=profileFor('shell-parent');
 const modules=join(profile.USERPROFILE,'Modules');
 const name='Microsoft.PowerShell.Utility';
 mkdirSync(join(modules,name),{recursive:true});
 writeFileSync(join(modules,name,name+'.psd1'),
   "@{ModuleVersion='7.0.0';PowerShellVersion='7.0';FunctionsToExport=@('Get-FileHash')}");
 profile.PSModulePath=modules+';'+join(dirname(ps),'Modules');
 const entries=JSON.parse(run(['-Client','Kettu'],null,zip,profile)).mcpServers;
 const current=join(profile.LOCALAPPDATA,'QuietControl','rust','current');
 assert.equal(entries['quiet-desktop'].command,join(current,'quiet-rust.exe'));
 const standalone=JSON.parse(run(['-Client','Json'],null,null,profile,join(current,'Setup.ps1')));
 assert.deepEqual(standalone.mcpServers,entries);
 console.log('PASS Windows PowerShell with an incompatible parent module directory');
}
testRecovery({home,profileFor,zip,run,ps,bin});
const names=['quiet-desktop','quiet-web'];
for(const [client,dir] of [['VSCode','.copilot'],['Cursor','.cursor']]){
 const profile=profileFor(client);
 const args=['-Client',client,'-Mode','Skill'];
 assert.match(run(args,null,zip,profile),/Skill files verified/);
 for(const name of names){
  const rel=join('skills',name,'SKILL.md');
  assert.deepEqual(readFileSync(join(profile.USERPROFILE,dir,rel)),readFileSync(join(live,rel)));
 }
 assert(!existsSync(join(profile.LOCALAPPDATA,'QuietControl','rust','current')));
 assert(!existsSync(join(profile.USERPROFILE,'.agents')));
 assert(!existsSync(join(profile.USERPROFILE,dir,'mcp.json')));
 console.log('PASS verified Skill-only installation',client);
}

// The isolated PATH has no real clients. Simulate a CLI which fails after
// accepting one entry, optionally reporting success or failing after a write.
const fakeClient=String.raw`
$cfg=Get-Content -LiteralPath $env:QC_CONFIG -Raw -Encoding UTF8|ConvertFrom-Json
if($args[0] -ne 'mcp'){throw 'unexpected command'}
if($args[1] -eq 'list'){
    $rows=@(foreach($property in $cfg.mcpServers.PSObject.Properties){
        @{name=$property.Name;enabled=$true;transport=$property.Value}
    })
    ConvertTo-Json -InputObject $rows -Depth 8 -Compress
    exit 0
}
if($args[1] -ne 'add'){throw 'unexpected MCP action'}
$sep=[Array]::IndexOf($args,'--')
$name=$args[$sep-1]
[IO.File]::AppendAllText($env:QC_LOG,$name+';')
if($cfg.mcpServers.$name){throw 'duplicate registration'}
if($name -eq 'quiet-web'){
    if($env:QC_FAULT -eq 'before'){exit 1}
    if($env:QC_FAULT -eq 'silent'){exit 0}
}
$entry=@{type='stdio';command=$args[$sep+1];args=@($args[($sep+2)..($args.Count-1)])}
$cfg.mcpServers|Add-Member -NotePropertyName $name -NotePropertyValue $entry
[IO.File]::WriteAllText($env:QC_CONFIG,($cfg|ConvertTo-Json -Depth 8))
if($name -eq 'quiet-web' -and $env:QC_FAULT -eq 'after'){exit 1}
exit 0
`;
if(!first.mcpServers['quiet-web'])console.log('SKIP two-server registration requires WebView2');
else for(const client of ['Codex','Claude']){
 const profile=profileFor(client);
 const cliDir=join(profile.USERPROFILE,'cli');
 mkdirSync(cliDir);
 profile.PATH=cliDir;
 writeFileSync(join(cliDir,client.toLowerCase()+'.ps1'),fakeClient);
 mkdirSync(profile.CLAUDE_CONFIG_DIR);
 profile.QC_CONFIG=join(profile.CLAUDE_CONFIG_DIR,'.claude.json');
 profile.QC_LOG=join(profile.USERPROFILE,'calls.log');
 const unrelated={command:'unchanged.exe',args:['keep']};
 writeFileSync(profile.QC_CONFIG,JSON.stringify({mcpServers:{unrelated}}));
 const read=()=>JSON.parse(readFileSync(profile.QC_CONFIG,'utf8')).mcpServers;
 const log=()=>readFileSync(profile.QC_LOG,'utf8');
 const invoke=error=>run(['-Client',client],error,zip,profile);
 profile.QC_FAULT='before';
 invoke(/Registration incomplete for quiet-web/);
 const retained=read()['quiet-desktop'];
 assert(retained&&!read()['quiet-web']);
 assert.equal(log(),'quiet-desktop;quiet-web;');
 profile.QC_FAULT=client==='Claude'?'after':'silent';
 invoke(/Registration incomplete for quiet-web/);
 assert.equal(!!read()['quiet-web'],client==='Claude');
 profile.QC_FAULT='';
 invoke();
 assert.deepEqual(read()['quiet-desktop'],retained);
 assert.deepEqual(read().unrelated,unrelated);
 assert.deepEqual(read()['quiet-web'].args,['--mcp-web']);
 const writes=log();
 assert.equal(writes,'quiet-desktop;'+'quiet-web;'.repeat(client==='Claude'?2:3));
 invoke();
 assert.equal(log(),writes);
 const modified=read();
 modified['quiet-web'].command='custom.exe';
 writeFileSync(profile.QC_CONFIG,JSON.stringify({mcpServers:modified}));
 invoke(/Different MCP entry preserved/);
 assert.equal(log(),writes);
 assert.deepEqual(read(),modified);
 if(client==='Claude'){
  writeFileSync(profile.QC_CONFIG,JSON.stringify({mcpServers:{unrelated},disabledMcpServers:['quiet-web']}));
  invoke(/Disabled entry preserved/);
  assert.equal(log(),writes);
 }
 console.log('PASS partial registration, verified retry, repeat and conflict protection',client);
}
} finally {
 assert.equal(realpathSync(home),home);
 assert.equal(dirname(home),bin);
 rmSync(home,{recursive:true,force:true,maxRetries:3});
}
