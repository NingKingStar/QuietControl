// Install from a minimal checkout into a different throwaway profile per case.
// No real client configuration, application launch or picker is needed.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFileSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,
  readdirSync,realpathSync,rmSync,statSync,utimesSync} from 'node:fs';
import {basename,dirname,join,parse,relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=realpathSync(fileURLToPath(new URL('.',import.meta.url)));
const bin=join(root,'bin');
mkdirSync(bin,{recursive:true});
assert.equal(realpathSync(bin),bin,'refusing a linked bin directory');
const temp=mkdtempSync(join(bin,'install 用户 [A&B] '));
const repo=join(temp,'checkout');
const source=join(repo,'skills','quiet-desktop');
const files=['SKILL.md','references/usage.md','scripts/QuietDesktop.exe','scripts/QuietDesktop.ps1'];
const system=process.env.SystemRoot;
const ps=join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');

function profile(name) {
  const home=join(temp,name);
  const cwd=join(home,'work');
  const appData=join(home,'roaming');
  const local=join(home,'local');
  const scratch=join(home,'tmp');
  for(const dir of [cwd,appData,local,scratch]) mkdirSync(dir,{recursive:true});
  const drive=parse(home).root.slice(0,2);
  const env={SystemRoot:system,WINDIR:system,OS:'Windows_NT',
    PATH:join(system,'System32')+';'+dirname(ps),PATHEXT:'.EXE;.PS1',
    HOME:home,USERPROFILE:home,HOMEDRIVE:drive,HOMEPATH:home.slice(drive.length),
    APPDATA:appData,LOCALAPPDATA:local,TEMP:scratch,TMP:scratch};
  function run(args=[],fail=false) {
    const r=spawnSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
      '-File',join(repo,'install.ps1'),...args],{cwd,env,windowsHide:true,encoding:'utf8',timeout:25000});
    if(r.error) throw r.error;
    assert(Number.isInteger(r.status) && (r.status!==0)===fail,
      JSON.stringify({name,args,fail,status:r.status,stdout:r.stdout,stderr:r.stderr}));
    assert.deepEqual(readdirSync(cwd),[],'installer wrote to the working project');
  }
  function verify(dir) {
    const found=readdirSync(home,{recursive:true}).filter(p=>files.some(f=>basename(f)===basename(p)));
    const expected=dir ? files.map(f=>relative(home,join(dir,f))) : [];
    assert.deepEqual(found.sort(),expected.sort(),name+' installed in unexpected locations');
    if(dir) for(const f of files)
      assert.deepEqual(readFileSync(join(dir,f)),readFileSync(join(source,f)),name+' '+f);
  }
  return {home,env,run,verify};
}

try {
  for(const file of ['install.ps1',...files.map(f=>'skills/quiet-desktop/'+f)]) {
    const target=join(repo,file);
    mkdirSync(dirname(target),{recursive:true});
    copyFileSync(join(root,file),target);
  }

  const plain=profile('generic');
  const dest=join(plain.home,'.agents','skills','quiet-desktop');
  plain.run();
  plain.verify(dest);
  const installed=files.map(f=>join(dest,f));
  for(const f of installed) utimesSync(f,1000000000,1000000000);
  const modified=()=>installed.map(f=>statSync(f).mtimeMs);
  const before=modified();
  plain.run();
  plain.verify(dest);
  assert.deepEqual(modified(),before,'unmodified installation was rewritten');
  plain.run(['-Client','Codex']);
  plain.verify(dest);
  assert.deepEqual(modified(),before,'shared user installation was rewritten');
  console.log('PASS default user skill, minimal checkout, unrelated cwd, idempotent reinstall');

  const codex=profile('codex');
  codex.env.CODEX_THREAD_ID='installer-test';
  codex.env.CODEX_HOME=join(codex.home,'custom codex');
  codex.run();
  codex.verify(join(codex.env.CODEX_HOME,'skills','quiet-desktop'));

  const defaultCodex=profile('default codex');
  defaultCodex.env.CODEX_THREAD_ID='installer-test';
  defaultCodex.run();
  defaultCodex.verify(join(defaultCodex.home,'.codex','skills','quiet-desktop'));

  const claude=profile('claude');
  claude.env.CLAUDECODE='1';
  claude.env.CLAUDE_CONFIG_DIR=join(claude.home,'custom claude');
  claude.run();
  claude.verify(join(claude.env.CLAUDE_CONFIG_DIR,'skills','quiet-desktop'));

  const manual=profile('explicit');
  manual.env.CODEX_THREAD_ID='installer-test';
  manual.env.CODEX_HOME=join(manual.home,'not selected');
  manual.run(['-Client','Claude']);
  manual.verify(join(manual.home,'.claude','skills','quiet-desktop'));

  const opencode=profile('opencode');
  opencode.env.XDG_CONFIG_HOME=join(opencode.home,'custom xdg');
  opencode.run(['-Client','OpenCode']);
  opencode.verify(join(opencode.env.XDG_CONFIG_HOME,'opencode','skills','quiet-desktop'));
  console.log('PASS Codex, Claude and OpenCode user paths, custom homes and explicit client override');

  appendFileSync(join(dest,'SKILL.md'),'\nLocal instructions\n');
  const snapshot=installed.map(f=>readFileSync(f));
  plain.run([],true);
  assert.deepEqual(installed.map(f=>readFileSync(f)),snapshot,'existing files were replaced');
  const broken=profile('corrupt');
  appendFileSync(join(source,'scripts','QuietDesktop.exe'),'corrupt');
  broken.run([],true);
  broken.verify();
  assert(!existsSync(join(broken.home,'.agents','skills','quiet-desktop')));
  console.log('PASS local edits preserved and mismatched runtime rejected before installation');
} finally {
  assert.equal(realpathSync(temp),temp);
  assert.equal(dirname(temp),bin);
  rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
