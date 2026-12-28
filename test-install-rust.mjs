// Only use disposable client homes. Never run a real MCP registration in this test.
import {spawnSync} from 'node:child_process';
import {resolve, join} from 'node:path';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync, existsSync, readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const zip=resolve(process.argv[2]||'bin/QuietControl-Rust-win-x64-preview.zip');
mkdirSync('bin',{recursive:true});
const home=mkdtempSync(resolve('bin','Rust 新用户 '));
const local=join(home,'Local App');
const skills=join(home,'.agents','skills');
const live=join(local,'QuietControl','rust','current');
const env={...process.env,USERPROFILE:home,HOME:home,APPDATA:home,LOCALAPPDATA:local,
  CODEX_HOME:join(home,'.codex'),KETTU_MCP_SESSION:'fixture'};
const ps=join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
for(const k in env)if(k.toLowerCase()==='psmodulepath')delete env[k];
function run(args=[],error=null,archive=zip){
 const r=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',resolve('install.ps1'),
   ...args,...(archive?['-Archive',archive]:[])],{env,cwd:home,windowsHide:true,encoding:'utf8',timeout:60000});
 if(r.error)throw r.error;
 if(error){assert.notEqual(r.status,0);assert.match(r.stderr,error);return}
 assert.equal(r.status,0,r.stderr);
 return r.stdout.trim();
}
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
